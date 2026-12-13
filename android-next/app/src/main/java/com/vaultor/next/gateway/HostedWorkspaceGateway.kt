package com.vaultor.next.gateway

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.io.File
import java.net.URL
import java.net.URLEncoder
import java.security.KeyStore
import java.security.MessageDigest
import java.security.cert.CertificateFactory
import javax.net.ssl.HostnameVerifier
import javax.net.ssl.HttpsURLConnection
import javax.net.ssl.SSLContext
import javax.net.ssl.TrustManagerFactory
import javax.net.ssl.X509TrustManager
import java.security.cert.X509Certificate

data class PairedHostProfile(
    val hostId: String,
    val label: String,
    val baseUrl: String,
    val caPem: String,
    val fingerprint: String,
    val token: String,
)

data class PendingPairing(
    val id: String,
    val code: String,
    val baseUrl: String,
    val hostId: String,
    val caPem: String,
    val fingerprint: String,
)

/**
 * Persisted paired host storage (app-private 0600 JSON; Keystore wrapping scheduled for A4).
 */
class HostProfileStore(private val context: Context) {
    private val file: File
        get() = File(context.noBackupFilesDir, "paired-hosts-v1.json")

    fun list(): List<PairedHostProfile> {
        if (!file.exists()) return emptyList()
        val arr = runCatching { JSONArray(file.readText()) }.getOrNull() ?: return emptyList()
        return List(arr.length()) { i ->
            val o = arr.getJSONObject(i)
            PairedHostProfile(
                hostId = o.getString("hostId"),
                label = o.optString("label", o.getString("baseUrl")),
                baseUrl = o.getString("baseUrl"),
                caPem = o.getString("caPem"),
                fingerprint = o.getString("fingerprint"),
                token = o.getString("token"),
            )
        }
    }

    fun upsert(profile: PairedHostProfile) {
        val next = list().filterNot { it.hostId == profile.hostId } + profile
        val arr = JSONArray()
        next.forEach { p ->
            arr.put(
                JSONObject()
                    .put("hostId", p.hostId)
                    .put("label", p.label)
                    .put("baseUrl", p.baseUrl)
                    .put("caPem", p.caPem)
                    .put("fingerprint", p.fingerprint)
                    .put("token", p.token),
            )
        }
        file.writeText(arr.toString())
    }

    fun remove(hostId: String) {
        val remaining = list().filterNot { it.hostId == hostId }
        val arr = JSONArray()
        remaining.forEach { p ->
            arr.put(
                JSONObject()
                    .put("hostId", p.hostId)
                    .put("label", p.label)
                    .put("baseUrl", p.baseUrl)
                    .put("caPem", p.caPem)
                    .put("fingerprint", p.fingerprint)
                    .put("token", p.token),
            )
        }
        file.writeText(arr.toString())
    }
}

/**
 * Authenticated pinned-TLS client against `/api/next/v2` multi-workspace hosts (AN-BE-002 + AN-BE-003).
 */
class HostedWorkspaceGateway : WorkspaceGateway {
    private var profile: PairedHostProfile? = null
    override var activeWorkspace: WorkspaceDescriptor? = null
        private set

    fun probeHost(baseUrl: String): JSONObject {
        val clean = baseUrl.trimEnd('/')
        var observedDer: ByteArray? = null
        val captureTm = arrayOf<javax.net.ssl.TrustManager>(object : X509TrustManager {
            override fun checkClientTrusted(chain: Array<X509Certificate>, authType: String) {}
            override fun checkServerTrusted(chain: Array<X509Certificate>, authType: String) {
                if (chain.isNotEmpty()) {
                    observedDer = chain.last().encoded
                }
            }
            override fun getAcceptedIssuers(): Array<X509Certificate> = emptyArray()
        })
        val ssl = SSLContext.getInstance("TLS").apply { init(null, captureTm, null) }
        val conn = (URL("$clean/api/access/host").openConnection() as HttpsURLConnection).apply {
            sslSocketFactory = ssl.socketFactory
            hostnameVerifier = HostnameVerifier { _, _ -> true }
            connectTimeout = 5000
            readTimeout = 5000
        }
        val code = conn.responseCode
        val raw = (if (code in 200..299) conn.inputStream else conn.errorStream).bufferedReader().use { it.readText() }
        conn.disconnect()
        check(code == 200) { "Host probe failed ($code)" }
        val desc = JSONObject(raw)
        val fp = desc.getString("fingerprint")
        val der = observedDer ?: error("Host TLS chain missing")
        val computed = MessageDigest.getInstance("SHA-256").digest(der).joinToString("") { "%02x".format(it) }
        check(computed.equals(fp, ignoreCase = true)) { "TLS CA fingerprint mismatch ($computed != $fp)" }
        val b64 = android.util.Base64.encodeToString(der, android.util.Base64.NO_WRAP).chunked(64).joinToString("\n")
        val pem = "-----BEGIN CERTIFICATE-----\n$b64\n-----END CERTIFICATE-----\n"
        desc.put("caPem", pem).put("baseUrl", clean)
        return desc
    }

    fun startPairing(baseUrl: String, label: String): PendingPairing {
        val probe = probeHost(baseUrl)
        val tempProfile = PairedHostProfile(
            hostId = probe.getString("hostId"),
            label = label,
            baseUrl = probe.getString("baseUrl"),
            caPem = probe.getString("caPem"),
            fingerprint = probe.getString("fingerprint"),
            token = "",
        )
        val res = httpJson(tempProfile, "POST", "/api/pairings", JSONObject().put("label", label).toString(), authenticated = false)
        check(res.first in 200..299) { "Pairing start failed (${res.first}): ${res.second}" }
        val body = JSONObject(res.second)
        return PendingPairing(
            id = body.getString("id"),
            code = body.getString("code"),
            baseUrl = tempProfile.baseUrl,
            hostId = tempProfile.hostId,
            caPem = tempProfile.caPem,
            fingerprint = tempProfile.fingerprint,
        )
    }

    fun pollPairing(pending: PendingPairing, label: String): PairedHostProfile? {
        val temp = PairedHostProfile(pending.hostId, label, pending.baseUrl, pending.caPem, pending.fingerprint, "")
        val res = httpJson(temp, "GET", "/api/pairings/${pending.id}", null, authenticated = false)
        if (res.first !in 200..299) return null
        val body = JSONObject(res.second)
        return when (body.optString("status")) {
            "approved" -> temp.copy(token = body.getString("token"))
            "rejected", "expired" -> error("Pairing ${body.optString("status")}")
            else -> null
        }
    }

    fun listHostWorkspaces(p: PairedHostProfile): List<WorkspaceDescriptor> {
        val res = httpJson(p, "GET", "/api/next/v2/workspaces", null)
        check(res.first == 200) { "Failed to list hosted workspaces (${res.first})" }
        val arr = JSONArray(res.second)
        return List(arr.length()) { i ->
            val w = arr.getJSONObject(i)
            val perms = w.optJSONObject("permissions")
            WorkspaceDescriptor(
                id = "hosted:${p.hostId}:${w.getString("id")}",
                name = w.optString("name", "Shared Workspace"),
                isHosted = true,
                hostId = p.hostId,
                hostUrl = p.baseUrl,
                hostFingerprint = p.fingerprint,
                canWrite = perms?.optBoolean("write", false) == true,
                canManage = perms?.optBoolean("manage", false) == true,
            )
        }
    }

    fun attachProfile(p: PairedHostProfile) {
        profile = p
    }

    override fun openWorkspace(descriptor: WorkspaceDescriptor) {
        check(descriptor.isHosted) { "HostedWorkspaceGateway requires hosted descriptor" }
        activeWorkspace = descriptor
    }

    override fun close() {
        activeWorkspace = null
    }

    private fun wsId(): String {
        val desc = activeWorkspace ?: error("No active hosted workspace")
        return desc.id.substringAfterLast(':')
    }

    private fun currentProfile(): PairedHostProfile =
        profile ?: error("No active host profile")

    private fun httpJson(
        p: PairedHostProfile,
        method: String,
        path: String,
        body: String?,
        authenticated: Boolean = true,
    ): Pair<Int, String> {
        val cf = CertificateFactory.getInstance("X.509")
        val cert = cf.generateCertificate(ByteArrayInputStream(p.caPem.toByteArray()))
        val ks = KeyStore.getInstance(KeyStore.getDefaultType()).apply {
            load(null, null)
            setCertificateEntry("host-ca", cert)
        }
        val tmf = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm()).apply { init(ks) }
        val ssl = SSLContext.getInstance("TLS").apply { init(null, tmf.trustManagers, null) }
        val conn = (URL("${p.baseUrl}$path").openConnection() as HttpsURLConnection).apply {
            requestMethod = method
            sslSocketFactory = ssl.socketFactory
            hostnameVerifier = HostnameVerifier { _, session ->
                val chain = runCatching { session.peerCertificates }.getOrNull() ?: return@HostnameVerifier false
                val ca = chain.lastOrNull() ?: return@HostnameVerifier false
                val fp = MessageDigest.getInstance("SHA-256").digest(ca.encoded).joinToString("") { "%02x".format(it) }
                fp.equals(p.fingerprint, ignoreCase = true)
            }
            connectTimeout = 6000
            readTimeout = 10000
            if (authenticated && p.token.isNotBlank()) {
                setRequestProperty("Authorization", "Bearer ${p.token}")
            }
            if (body != null) {
                doOutput = true
                setRequestProperty("Content-Type", "application/json")
                outputStream.use { it.write(body.toByteArray()) }
            }
        }
        val code = conn.responseCode
        val text = runCatching {
            (if (code in 200..299) conn.inputStream else conn.errorStream).bufferedReader().use { it.readText() }
        }.getOrDefault("")
        conn.disconnect()
        return code to text
    }

    override fun listNotes(filter: ResourceFilter): List<NoteSummary> {
        val p = currentProfile()
        val ws = wsId()
        val params = buildList {
            if (filter.query.isNotBlank()) add("query=${URLEncoder.encode(filter.query, "UTF-8")}")
            if (filter.collectionId != null) add("collection=${URLEncoder.encode(filter.collectionId, "UTF-8")}")
            add("limit=100")
        }.joinToString("&")
        val route = when (filter.view) {
            LibraryView.Trash -> "/api/next/v1/workspaces/$ws/resources?$params"
            else -> "/api/next/v1/workspaces/$ws/resources?$params"
        }
        val res = httpJson(p, "GET", route, null)
        check(res.first == 200) { "Failed to list hosted notes (${res.first})" }
        val items = JSONObject(res.second).optJSONArray("items") ?: JSONArray()
        return List(items.length()) { i ->
            val r = items.getJSONObject(i)
            NoteSummary(
                id = r.getString("id"),
                title = r.getString("title"),
                updatedAt = r.optString("updatedAt", ""),
                revision = r.optLong("revision", 1L),
                kind = r.optString("kind", "note"),
            )
        }
    }

    override fun listCollections(): List<CollectionSummary> {
        val res = httpJson(currentProfile(), "GET", "/api/next/v2/workspaces/${wsId()}/collections", null)
        if (res.first != 200) return emptyList()
        val items = JSONObject(res.second).optJSONArray("items") ?: return emptyList()
        return List(items.length()) { i ->
            val c = items.getJSONObject(i)
            CollectionSummary(
                id = c.getString("id"),
                name = c.getString("name"),
                parentId = if (c.isNull("parentId")) null else c.optString("parentId"),
                pinned = c.optBoolean("pinned", false),
            )
        }
    }

    override fun listTags(): List<TagSummary> {
        val res = httpJson(currentProfile(), "GET", "/api/next/v2/workspaces/${wsId()}/tags", null)
        if (res.first != 200) return emptyList()
        val items = JSONObject(res.second).optJSONArray("items") ?: return emptyList()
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

    override fun listDrafts(): List<DraftSummary> = emptyList()

    override fun createNote(title: String, collectionId: String?): OpenNoteState {
        val opId = java.util.UUID.randomUUID().toString()
        val body = JSONObject()
            .put("operationId", opId)
            .put("title", title.ifBlank { "Untitled note" })
            .put("collection", collectionId ?: JSONObject.NULL)
            .toString()
        val res = httpJson(currentProfile(), "POST", "/api/next/v2/workspaces/${wsId()}/notes", body)
        check(res.first == 200) { "Hosted create failed (${res.first}): ${res.second}" }
        val o = JSONObject(res.second)
        return OpenNoteState(
            id = o.getString("id"),
            title = o.getString("title"),
            content = o.getJSONObject("content"),
            revision = o.getLong("revision"),
            saveStatus = "Hosted",
            editable = activeWorkspace?.canWrite == true,
        )
    }

    override fun readNote(id: String): OpenNoteState {
        val res = httpJson(currentProfile(), "GET", "/api/next/v2/workspaces/${wsId()}/notes/$id", null)
        check(res.first == 200) { "Hosted read failed (${res.first})" }
        val o = JSONObject(res.second)
        val colsArr = o.optJSONArray("collections") ?: JSONArray()
        return OpenNoteState(
            id = o.getString("id"),
            title = o.getString("title"),
            content = o.getJSONObject("content"),
            revision = o.getLong("revision"),
            collections = List(colsArr.length()) { colsArr.getString(it) },
            saveStatus = "Hosted · rev ${o.getLong("revision")}",
            editable = activeWorkspace?.canWrite == true,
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
        val body = JSONObject()
            .put("operationId", operationId)
            .put("revision", baseRevision)
            .put("title", title.ifBlank { "Untitled note" })
            .put("content", content)
            .toString()
        val (code, raw) = httpJson(currentProfile(), "PUT", "/api/next/v2/workspaces/${wsId()}/notes/$id", body)
        if (code == 200) {
            val o = JSONObject(raw)
            return SaveOutcome.Saved(
                revision = o.getLong("revision"),
                title = o.getString("title"),
                replayed = o.optBoolean("replayed", false),
            )
        }
        val err = runCatching { JSONObject(raw) }.getOrNull()
        return when (err?.optString("error")) {
            "protected_draft" -> SaveOutcome.ProtectedDraftConflict(
                currentRevision = err.optLong("currentRevision", baseRevision),
                message = err.optString("message", "Local draft retained on host"),
            )
            "revision_conflict" -> {
                val cur = err.optJSONObject("current")
                SaveOutcome.RevisionConflict(
                    currentRevision = err.optLong("currentRevision", baseRevision),
                    currentTitle = cur?.optString("title"),
                    currentContent = cur?.optJSONObject("content"),
                )
            }
            else -> SaveOutcome.Error(err?.optString("message") ?: "Hosted save failed ($code)")
        }
    }

    override fun createCollection(name: String, parentId: String?): CollectionSummary {
        val colId = java.util.UUID.randomUUID().toString()
        val body = JSONObject()
            .put("operation", "create")
            .put("name", name.trim())
            .put("parentId", parentId ?: JSONObject.NULL)
            .toString()
        val res = httpJson(currentProfile(), "PUT", "/api/next/v2/workspaces/${wsId()}/collections/$colId", body)
        check(res.first == 200) { "Collection create failed (${res.first}): ${res.second}" }
        val o = JSONObject(res.second)
        return CollectionSummary(id = o.getString("id"), name = o.optString("name", name.trim()))
    }

    override fun createTag(name: String, color: String): TagSummary {
        val body = JSONObject()
            .put("operation", "create")
            .put("name", name.trim())
            .put("color", color)
            .toString()
        val res = httpJson(currentProfile(), "PUT", "/api/next/v2/workspaces/${wsId()}/tags", body)
        check(res.first == 200) { "Tag create failed (${res.first}): ${res.second}" }
        val o = JSONObject(res.second)
        return TagSummary(id = o.getString("id"), name = o.optString("name", name.trim()), color = color)
    }

    private fun sendOrganize(id: String, payload: JSONObject) {
        payload.put("operationId", java.util.UUID.randomUUID().toString())
        val res = httpJson(currentProfile(), "PUT", "/api/next/v2/workspaces/${wsId()}/resources/$id/organization", payload.toString())
        check(res.first == 200) { "Organization change failed (${res.first}): ${res.second}" }
    }

    override fun setPinned(id: String, revision: Long, value: Boolean) =
        sendOrganize(id, JSONObject().put("operation", "pin").put("revision", revision).put("value", value))

    override fun setMembership(id: String, revision: Long, collectionId: String, member: Boolean) =
        sendOrganize(id, JSONObject().put("operation", "membership").put("revision", revision).put("collection", collectionId).put("value", member))

    override fun setTag(id: String, revision: Long, tagId: String, assigned: Boolean) =
        sendOrganize(id, JSONObject().put("operation", "tag").put("revision", revision).put("tag", tagId).put("value", assigned))

    override fun setTrashed(id: String, revision: Long, trashed: Boolean) =
        sendOrganize(id, JSONObject().put("operation", "trash").put("revision", revision).put("value", trashed))

    override fun renameNote(id: String, revision: Long, newTitle: String) =
        sendOrganize(id, JSONObject().put("operation", "rename").put("revision", revision).put("title", newTitle.trim()))

    override fun discardDraft(id: String, token: String, sequence: Long) {}
}
