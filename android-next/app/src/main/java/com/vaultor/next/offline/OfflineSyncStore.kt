package com.vaultor.next.offline

import android.content.Context
import com.vaultor.next.security.KeystoreSealedStore
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.util.UUID

data class CachedRemoteNote(
    val hostId: String,
    val workspaceId: String,
    val noteId: String,
    val title: String,
    val content: JSONObject,
    val revision: Long,
    val cachedAtMs: Long,
)

data class PendingSyncOp(
    val operationId: String,
    val hostId: String,
    val workspaceId: String,
    val noteId: String,
    val baseRevision: Long,
    val title: String,
    val content: JSONObject,
    val updatedAtMs: Long,
    val status: String = STATUS_PENDING,
    val conflictRevision: Long? = null,
    val conflictTitle: String? = null,
    val conflictContent: JSONObject? = null,
    val errorMessage: String? = null,
) {
    companion object {
        const val STATUS_PENDING = "pending"
        const val STATUS_CONFLICT_REVISION = "conflict_revision"
        const val STATUS_CONFLICT_DRAFT = "conflict_protected_draft"
    }
}

/**
 * Keystore AES-256-GCM sealed store for offline hosted reading snapshots and protected pending writes.
 * Isolates records per hostId+workspaceId and wipes cached material cleanly when authorization is revoked.
 */
class OfflineSyncStore(context: Context) {
    private val sealed = KeystoreSealedStore(
        targetFile = File(context.noBackupFilesDir, "offline-sync-v1.enc"),
        keyAlias = "vaultor_next_offline_v1",
    )

    private fun readRoot(): JSONObject {
        val raw = runCatching { sealed.readText() }.getOrNull() ?: return JSONObject()
        return runCatching { JSONObject(raw) }.getOrDefault(JSONObject())
    }

    private fun writeRoot(root: JSONObject) {
        val caches = root.optJSONObject("caches")
        val ops = root.optJSONArray("ops")
        if ((caches == null || caches.length() == 0) && (ops == null || ops.length() == 0)) {
            sealed.clear()
        } else {
            sealed.writeText(root.toString())
        }
    }

    private fun cacheKey(hostId: String, workspaceId: String, noteId: String) = "$hostId|$workspaceId|$noteId"

    @Synchronized
    fun putCachedNote(note: CachedRemoteNote) {
        val root = readRoot()
        val caches = root.optJSONObject("caches") ?: JSONObject().also { root.put("caches", it) }
        caches.put(
            cacheKey(note.hostId, note.workspaceId, note.noteId),
            JSONObject()
                .put("hostId", note.hostId)
                .put("workspaceId", note.workspaceId)
                .put("noteId", note.noteId)
                .put("title", note.title)
                .put("content", note.content)
                .put("revision", note.revision)
                .put("cachedAtMs", note.cachedAtMs),
        )
        writeRoot(root)
    }

    @Synchronized
    fun getCachedNote(hostId: String, workspaceId: String, noteId: String): CachedRemoteNote? {
        val obj = readRoot().optJSONObject("caches")?.optJSONObject(cacheKey(hostId, workspaceId, noteId)) ?: return null
        return CachedRemoteNote(
            hostId = obj.getString("hostId"),
            workspaceId = obj.getString("workspaceId"),
            noteId = obj.getString("noteId"),
            title = obj.getString("title"),
            content = obj.getJSONObject("content"),
            revision = obj.getLong("revision"),
            cachedAtMs = obj.optLong("cachedAtMs", 0L),
        )
    }

    @Synchronized
    fun listPending(workspaceId: String? = null): List<PendingSyncOp> {
        val arr = readRoot().optJSONArray("ops") ?: return emptyList()
        return List(arr.length()) { i ->
            val o = arr.getJSONObject(i)
            PendingSyncOp(
                operationId = o.getString("operationId"),
                hostId = o.getString("hostId"),
                workspaceId = o.getString("workspaceId"),
                noteId = o.getString("noteId"),
                baseRevision = o.getLong("baseRevision"),
                title = o.getString("title"),
                content = o.getJSONObject("content"),
                updatedAtMs = o.optLong("updatedAtMs", 0L),
                status = o.optString("status", PendingSyncOp.STATUS_PENDING),
                conflictRevision = if (o.has("conflictRevision") && !o.isNull("conflictRevision")) o.getLong("conflictRevision") else null,
                conflictTitle = if (o.has("conflictTitle") && !o.isNull("conflictTitle")) o.optString("conflictTitle") else null,
                conflictContent = o.optJSONObject("conflictContent"),
                errorMessage = if (o.has("errorMessage") && !o.isNull("errorMessage")) o.optString("errorMessage") else null,
            )
        }.filter { workspaceId == null || it.workspaceId == workspaceId }
    }

    @Synchronized
    fun queueEdit(op: PendingSyncOp) {
        val all = listPending().filterNot {
            it.hostId == op.hostId && it.workspaceId == op.workspaceId && it.noteId == op.noteId
        } + op
        persistOps(all)
    }

    @Synchronized
    fun markConflict(
        operationId: String,
        status: String,
        conflictRevision: Long?,
        conflictTitle: String?,
        conflictContent: JSONObject?,
        message: String?,
    ) {
        val updated = listPending().map {
            if (it.operationId == operationId) {
                it.copy(
                    status = status,
                    conflictRevision = conflictRevision,
                    conflictTitle = conflictTitle,
                    conflictContent = conflictContent,
                    errorMessage = message,
                )
            } else {
                it
            }
        }
        persistOps(updated)
    }

    @Synchronized
    fun prepareOverwriteRetry(operationId: String, targetRevision: Long): PendingSyncOp? {
        val current = listPending().firstOrNull { it.operationId == operationId } ?: return null
        val refreshed = current.copy(
            operationId = UUID.randomUUID().toString(),
            baseRevision = targetRevision,
            status = PendingSyncOp.STATUS_PENDING,
            conflictRevision = null,
            conflictTitle = null,
            conflictContent = null,
            errorMessage = null,
            updatedAtMs = System.currentTimeMillis(),
        )
        queueEdit(refreshed)
        return refreshed
    }

    @Synchronized
    fun removeOp(operationId: String) {
        persistOps(listPending().filterNot { it.operationId == operationId })
    }

    @Synchronized
    fun purgeHost(hostId: String) {
        val root = readRoot()
        val caches = root.optJSONObject("caches")
        if (caches != null) {
            val keys = caches.keys().asSequence().filter { it.startsWith("$hostId|") }.toList()
            keys.forEach { caches.remove(it) }
        }
        val ops = listPending().filterNot { it.hostId == hostId }
        root.put("ops", encodeOps(ops))
        writeRoot(root)
    }

    private fun persistOps(ops: List<PendingSyncOp>) {
        val root = readRoot()
        root.put("ops", encodeOps(ops))
        writeRoot(root)
    }

    private fun encodeOps(ops: List<PendingSyncOp>): JSONArray {
        val arr = JSONArray()
        ops.forEach { op ->
            arr.put(
                JSONObject()
                    .put("operationId", op.operationId)
                    .put("hostId", op.hostId)
                    .put("workspaceId", op.workspaceId)
                    .put("noteId", op.noteId)
                    .put("baseRevision", op.baseRevision)
                    .put("title", op.title)
                    .put("content", op.content)
                    .put("updatedAtMs", op.updatedAtMs)
                    .put("status", op.status)
                    .put("conflictRevision", op.conflictRevision ?: JSONObject.NULL)
                    .put("conflictTitle", op.conflictTitle ?: JSONObject.NULL)
                    .put("conflictContent", op.conflictContent ?: JSONObject.NULL)
                    .put("errorMessage", op.errorMessage ?: JSONObject.NULL),
            )
        }
        return arr
    }
}
