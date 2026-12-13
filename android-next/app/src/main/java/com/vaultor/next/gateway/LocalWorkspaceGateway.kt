package com.vaultor.next.gateway

import com.vaultor.next.nativebridge.VaultorRust
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

/** Direct in-process Rust/SQLite gateway for device-owned Vaultor Next workspaces. */
class LocalWorkspaceGateway(private val baseDir: File) : WorkspaceGateway {
    private var handle: Long = 0L
    override var activeWorkspace: WorkspaceDescriptor? = null
        private set

    fun listLocalWorkspaces(): List<WorkspaceDescriptor> {
        val dirs = baseDir.listFiles { f -> f.isDirectory }?.map { it.name }?.sorted() ?: emptyList()
        val names = if (dirs.isEmpty()) listOf("Personal") else dirs
        return names.map { name ->
            WorkspaceDescriptor(
                id = "local:$name",
                name = name,
                isHosted = false,
                localFolder = name,
            )
        }
    }

    fun createLocalWorkspace(name: String): WorkspaceDescriptor {
        val clean = name.trim().replace(Regex("[\\\\/:*?\"<>|]"), "-").ifBlank { "Workspace" }
        val desc = WorkspaceDescriptor(
            id = "local:$clean",
            name = clean,
            isHosted = false,
            localFolder = clean,
        )
        openWorkspace(desc)
        return activeWorkspace ?: desc
    }

    @Synchronized
    override fun openWorkspace(descriptor: WorkspaceDescriptor) {
        close()
        val folder = File(baseDir, descriptor.localFolder.ifBlank { descriptor.name }).apply { mkdirs() }
        val opened = VaultorRust.unwrapOk(VaultorRust.nativeOpenWorkspace(folder.absolutePath))
            .getJSONObject("ok")
        handle = opened.getLong("handle")
        val path = opened.getJSONObject("snapshot").getString("path")
        activeWorkspace = descriptor.copy(localFolder = folder.name, id = "local:${folder.name}", hostUrl = path)
    }

    @Synchronized
    override fun close() {
        if (handle != 0L) {
            runCatching { VaultorRust.nativeCloseWorkspace(handle) }
            handle = 0L
        }
        activeWorkspace = null
    }

    private fun exec(req: JSONObject): JSONObject {
        check(handle != 0L) { "Local workspace is not open" }
        return VaultorRust.unwrapOk(VaultorRust.nativeWorkspaceRequest(handle, req.toString()))
    }

    override fun listNotes(filter: ResourceFilter): List<NoteSummary> {
        val out = mutableListOf<NoteSummary>()
        var cursor: Any = JSONObject.NULL
        val useList = filter.query.isBlank() &&
            filter.view == LibraryView.All &&
            filter.tagId == null
        val order = if (filter.query.isNotBlank()) "match" else "updated"
        while (out.size < 2000) {
            val req = if (useList) {
                JSONObject()
                    .put("kind", "list")
                    .put("collection", filter.collectionId ?: JSONObject.NULL)
                    .put("cursor", cursor)
                    .put("limit", 100)
            } else {
                JSONObject()
                    .put("kind", "search")
                    .put(
                        "options",
                        JSONObject()
                            .put("query", filter.query)
                            .put("content", true)
                            .put("collection", filter.collectionId ?: JSONObject.NULL)
                            .put("order", order)
                            .put("view", filter.view.wire)
                            .put("tag", filter.tagId ?: JSONObject.NULL)
                            .put("kind", JSONObject.NULL)
                            .put("tags", JSONArray())
                            .put("anyTag", false),
                    )
                    .put("cursor", cursor)
                    .put("limit", 100)
            }
            val res = exec(req).getJSONObject("ok")
            val items = res.optJSONArray("items") ?: JSONArray()
            for (i in 0 until items.length()) {
                val row = items.getJSONObject(i)
                out.add(
                    NoteSummary(
                        id = row.getString("id"),
                        title = row.getString("title"),
                        updatedAt = row.optString("updatedAt", ""),
                        revision = row.optLong("revision", 1L),
                        kind = row.optString("kind", "note"),
                        snippet = if (row.isNull("searchSnippet")) null else row.optString("searchSnippet"),
                    )
                )
            }
            if (res.isNull("next") || !res.has("next") || items.length() == 0) break
            cursor = res.get("next")
        }
        return out
    }

    override fun listCollections(): List<CollectionSummary> {
        val snapshot = exec(JSONObject().put("kind", "snapshot")).getJSONObject("ok")
        val cols = snapshot.optJSONArray("collections") ?: JSONArray()
        return List(cols.length()) { i ->
            val c = cols.getJSONObject(i)
            CollectionSummary(
                id = c.getString("id"),
                name = c.getString("name"),
                parentId = if (c.isNull("parentId")) null else c.optString("parentId"),
                count = c.optInt("count", 0),
                pinned = c.optBoolean("pinned", false),
            )
        }
    }

    override fun listTags(): List<TagSummary> {
        val res = exec(
            JSONObject()
                .put("kind", "organization")
                .put("request", JSONObject().put("op", "tags").put("query", "").put("after", JSONObject.NULL)),
        ).getJSONObject("ok")
        val items = res.optJSONArray("items") ?: JSONArray()
        return List(items.length()) { i ->
            val t = items.getJSONObject(i)
            TagSummary(
                id = t.getString("id"),
                name = t.getString("name"),
                color = t.optString("color", "#2563eb"),
                count = t.optInt("count", 0),
            )
        }
    }

    override fun listDrafts(): List<DraftSummary> {
        val arr = exec(JSONObject().put("kind", "drafts")).getJSONArray("ok")
        return List(arr.length()) { i ->
            val d = arr.getJSONObject(i)
            DraftSummary(
                id = d.getString("id"),
                baseRevision = d.getLong("baseRevision"),
                token = d.getString("token"),
                sequence = d.getLong("sequence"),
                title = d.getString("title"),
                updatedAt = d.optString("updatedAt", ""),
            )
        }
    }

    override fun createNote(title: String, collectionId: String?): OpenNoteState {
        val created = exec(
            JSONObject()
                .put("kind", "createNote")
                .put("title", title.ifBlank { "Untitled note" })
                .put("collection", collectionId ?: JSONObject.NULL),
        ).getJSONObject("ok")
        return readNote(created.getString("id"))
    }

    override fun readNote(id: String): OpenNoteState {
        val note = exec(JSONObject().put("kind", "read").put("id", id)).getJSONObject("ok")
        val pres = runCatching {
            exec(
                JSONObject()
                    .put("kind", "media")
                    .put("workspace", JSONObject.NULL)
                    .put("request", JSONObject().put("op", "presentation").put("ids", JSONArray().put(id))),
            ).getJSONArray("ok").optJSONObject(0)
        }.getOrNull()
        val pinned = pres?.optBoolean("pinned", false) == true
        val tagsArr = pres?.optJSONArray("tags") ?: JSONArray()
        val tagIds = List(tagsArr.length()) { i -> tagsArr.getJSONObject(i).getString("id") }
        val colsArr = note.optJSONArray("collections") ?: JSONArray()
        val cols = List(colsArr.length()) { i -> colsArr.getString(i) }

        runCatching {
            exec(
                JSONObject()
                    .put("kind", "organization")
                    .put(
                        "request",
                        JSONObject()
                            .put("op", "recent")
                            .put("id", id)
                            .put("title", note.getString("title"))
                            .put("source", JSONObject.NULL)
                            .put("path", JSONObject.NULL),
                    ),
            )
        }

        return OpenNoteState(
            id = note.getString("id"),
            title = note.getString("title"),
            content = note.getJSONObject("content"),
            revision = note.getLong("revision"),
            collections = cols,
            pinned = pinned,
            tagIds = tagIds,
            saveStatus = "Saved on this device",
            editable = note.optString("kind", "note") == "note",
        )
    }

    override fun saveNote(
        id: String,
        baseRevision: Long,
        token: String,
        sequence: Long,
        operationId: String,
        title: String,
        content: JSONObject,
    ): SaveOutcome {
        return try {
            val cleanTitle = title.ifBlank { "Untitled note" }
            exec(
                JSONObject()
                    .put("kind", "draft")
                    .put("id", id)
                    .put("baseRevision", baseRevision)
                    .put("token", token)
                    .put("sequence", sequence)
                    .put("title", cleanTitle)
                    .put("content", content),
            )
            val committed = exec(
                JSONObject()
                    .put("kind", "commitDraft")
                    .put("id", id)
                    .put("revision", baseRevision)
                    .put("proof", JSONObject().put("token", token).put("sequence", sequence)),
            ).getJSONObject("ok")
            SaveOutcome.Saved(revision = committed.getLong("revision"), title = cleanTitle)
        } catch (ex: Exception) {
            val msg = ex.message ?: "Save failed"
            if (msg.contains("conflict", ignoreCase = true)) {
                val latest = runCatching { readNote(id) }.getOrNull()
                SaveOutcome.RevisionConflict(
                    currentRevision = latest?.revision ?: baseRevision,
                    currentTitle = latest?.title,
                    currentContent = latest?.content,
                )
            } else {
                SaveOutcome.Error(msg)
            }
        }
    }

    override fun createCollection(name: String, parentId: String?): CollectionSummary {
        val res = exec(
            JSONObject()
                .put("kind", "createCollection")
                .put("name", name.trim())
                .put("parentId", parentId ?: JSONObject.NULL),
        ).getJSONObject("ok")
        return CollectionSummary(
            id = res.getString("id"),
            name = res.getString("name"),
            parentId = if (res.isNull("parentId")) null else res.optString("parentId"),
        )
    }

    override fun createTag(name: String, color: String): TagSummary {
        val res = exec(
            JSONObject()
                .put("kind", "organization")
                .put(
                    "request",
                    JSONObject()
                        .put("op", "tag")
                        .put("id", JSONObject.NULL)
                        .put("name", name.trim())
                        .put("color", color),
                ),
        ).getJSONObject("ok")
        return TagSummary(
            id = res.getString("id"),
            name = res.optString("name", name.trim()),
            color = res.optString("color", color),
        )
    }

    override fun setPinned(id: String, revision: Long, value: Boolean) {
        exec(
            JSONObject()
                .put("kind", "organization")
                .put("request", JSONObject().put("op", "pin").put("ids", JSONArray().put(id)).put("value", value)),
        )
    }

    override fun setMembership(id: String, revision: Long, collectionId: String, member: Boolean) {
        exec(
            JSONObject()
                .put("kind", "membership")
                .put("id", id)
                .put("add", if (member) collectionId else JSONObject.NULL)
                .put("remove", if (!member) collectionId else JSONObject.NULL),
        )
    }

    override fun setTag(id: String, revision: Long, tagId: String, assigned: Boolean) {
        exec(
            JSONObject()
                .put("kind", "organization")
                .put(
                    "request",
                    JSONObject()
                        .put("op", "tagging")
                        .put("ids", JSONArray().put(id))
                        .put("tag", tagId)
                        .put("add", assigned),
                ),
        )
    }

    override fun setTrashed(id: String, revision: Long, trashed: Boolean) {
        exec(
            JSONObject()
                .put("kind", "organization")
                .put(
                    "request",
                    JSONObject()
                        .put("op", "trash")
                        .put("ids", JSONArray().put(id))
                        .put("restore", !trashed),
                ),
        )
    }

    override fun renameNote(id: String, revision: Long, newTitle: String) {
        exec(
            JSONObject()
                .put("kind", "media")
                .put("workspace", JSONObject.NULL)
                .put(
                    "request",
                    JSONObject()
                        .put("op", "rename")
                        .put("id", id)
                        .put("title", newTitle.trim())
                        .put("revision", revision),
                ),
        )
    }

    override fun discardDraft(id: String, token: String, sequence: Long) {
        exec(
            JSONObject()
                .put("kind", "discardDraft")
                .put("id", id)
                .put("token", token)
                .put("sequence", sequence),
        )
    }
}
