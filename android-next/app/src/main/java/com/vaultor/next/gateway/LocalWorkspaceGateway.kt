package com.vaultor.next.gateway

import com.vaultor.next.nativebridge.VaultorRust
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import com.vaultor.next.storage.publishArchiveWorkspace

/** Direct in-process Rust/SQLite gateway for device-owned Vaultor Next workspaces. */
class LocalWorkspaceGateway(private val baseDir: File) : WorkspaceGateway {
    private var handle: Long = 0L
    private var workspaceUuid: String? = null
    override var activeWorkspace: WorkspaceDescriptor? = null
        private set

    fun <T> withIndependentSession(block: (LocalWorkspaceGateway) -> T): T {
        val session = LocalWorkspaceGateway(baseDir)
        return try { block(session) } finally { session.close() }
    }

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

    private fun cleanFolderName(name: String) = name.trim().replace(Regex("[\\\\/:*?\"<>|]"), "-").ifBlank { "Workspace" }

    fun createLocalWorkspace(name: String): WorkspaceDescriptor {
        val clean = cleanFolderName(name)
        val desc = WorkspaceDescriptor(
            id = "local:$clean",
            name = clean,
            isHosted = false,
            localFolder = clean,
        )
        openWorkspace(desc)
        return activeWorkspace ?: desc
    }

    fun restoreNewWorkspace(sourceName: String, populate: (LocalWorkspaceGateway) -> Unit): WorkspaceDescriptor {
        val name = publishArchiveWorkspace(baseDir, cleanFolderName(sourceName)) { staging ->
            val session = LocalWorkspaceGateway(staging)
            try {
                session.createLocalWorkspace("data")
                populate(session)
            } finally {
                session.close()
            }
        }
        return WorkspaceDescriptor("local:$name", name, false, localFolder = name)
    }

    @Synchronized
    internal fun nativeWorkspaceIdentity(descriptorId: String): String? =
        workspaceUuid.takeIf { activeWorkspace?.id == descriptorId }

    @Synchronized
    internal fun nativeWorkspaceLease(descriptorId: String): Long? =
        handle.takeIf { it != 0L && activeWorkspace?.id == descriptorId }

    @Synchronized
    override fun openWorkspace(descriptor: WorkspaceDescriptor) {
        close()
        val folder = File(baseDir, descriptor.localFolder.ifBlank { descriptor.name }).apply { mkdirs() }
        val opened = VaultorRust.unwrapOk(VaultorRust.nativeOpenWorkspace(folder.absolutePath))
            .getJSONObject("ok")
        handle = opened.getLong("handle")
        workspaceUuid = opened.getString("workspaceId")
        val path = opened.getJSONObject("snapshot").getString("path")
        activeWorkspace = descriptor.copy(localFolder = folder.name, id = "local:${folder.name}", hostUrl = path)
    }

    @Synchronized
    override fun close() {
        if (handle != 0L) {
            runCatching { VaultorRust.nativeCloseWorkspace(handle) }
            handle = 0L
        }
        workspaceUuid = null
        activeWorkspace = null
    }

    private fun exec(req: JSONObject): JSONObject {
        check(handle != 0L) { "Local workspace is not open" }
        return VaultorRust.unwrapOk(VaultorRust.nativeWorkspaceRequest(handle, req.toString()))
    }

    override fun listNotes(filter: ResourceFilter): List<NoteSummary> = listNotes(filter, 2000)

    internal fun listBackupNotes(): List<NoteSummary> = listNotes(ResourceFilter(), Int.MAX_VALUE)

    private fun listNotes(filter: ResourceFilter, maximum: Int): List<NoteSummary> {
        val out = mutableListOf<NoteSummary>()
        var cursor: Any = JSONObject.NULL
        val useList = filter.query.isBlank() &&
            filter.view == LibraryView.All &&
            filter.tagId == null
        val order = if (filter.query.isNotBlank()) "match" else "updated"
        while (out.size < maximum) {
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
                        snippet = SearchSnippet.fromRow(row),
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

    override fun importImage(filename: String, bytes: ByteArray): MediaAttachment? {
        check(handle != 0L) { "Local workspace is not open" }
        val ok = VaultorRust.unwrapOk(VaultorRust.nativeImportManagedMedia(handle, filename, bytes))
            .getJSONObject("ok")
        return MediaAttachment(
            resourceId = ok.getString("id"),
            name = ok.getString("name"),
            bytes = ok.getLong("bytes"),
            mime = ok.optString("mime", "image/png"),
        )
    }

    override fun readMedia(resourceId: String): Pair<ByteArray, String>? {
        if (handle == 0L) return null
        val bytes = VaultorRust.nativeReadManagedMedia(handle, resourceId) ?: return null
        val mime = when {
            bytes.size >= 8 && bytes[0] == 0x89.toByte() && bytes[1] == 0x50.toByte() -> "image/png"
            bytes.size >= 3 && bytes[0] == 0xFF.toByte() && bytes[1] == 0xD8.toByte() -> "image/jpeg"
            bytes.size >= 6 && bytes[0] == 'G'.code.toByte() && bytes[1] == 'I'.code.toByte() -> "image/gif"
            bytes.size >= 12 && bytes[0] == 'R'.code.toByte() && bytes[8] == 'W'.code.toByte() -> "image/webp"
            else -> "application/octet-stream"
        }
        return bytes to mime
    }

    override fun updateCollection(id: String, name: String, parentId: String?) {
        exec(
            JSONObject()
                .put("kind", "updateCollection")
                .put("id", id)
                .put("name", name.trim())
                .put("parentId", parentId ?: JSONObject.NULL),
        )
    }

    override fun deleteCollection(id: String, trashNotes: Boolean) {
        val plan = exec(
            JSONObject()
                .put("kind", "organization")
                .put("request", JSONObject().put("op", "collectionPlan").put("id", id)),
        ).getJSONObject("ok").toString()
        exec(
            JSONObject()
                .put("kind", "organization")
                .put(
                    "request",
                    JSONObject()
                        .put("op", "deleteCollection")
                        .put("id", id)
                        .put("plan", plan)
                        .put("trash", trashNotes),
                ),
        )
    }

    override fun purgeNote(id: String) {
        check(handle != 0L) { "Local workspace is not open" }
        VaultorRust.unwrapOk(VaultorRust.nativePurgeTrashedResource(handle, id))
    }

    override fun queryHighlights(
        query: String,
        colors: List<String>,
        resourceId: String?,
    ): HighlightListResult {
        val snap = exec(JSONObject().put("kind", "snapshot")).getJSONObject("ok")
        val aliasesObj = snap.optJSONObject("settings")?.optJSONObject("highlightAliases") ?: JSONObject()
        val aliases = mutableMapOf<String, String>()
        aliasesObj.keys().forEach { k -> aliases[k] = aliasesObj.optString(k) }

        val listRes = exec(
            JSONObject()
                .put("kind", "highlights")
                .put(
                    "request",
                    JSONObject()
                        .put("op", "list")
                        .put("query", query)
                        .put("colors", JSONArray(colors))
                        .put("resource_id", resourceId ?: JSONObject.NULL)
                        .put("limit", 100),
                ),
        ).getJSONObject("ok")

        val itemsArr = listRes.optJSONArray("items") ?: JSONArray()
        val hits = List(itemsArr.length()) { i ->
            val o = itemsArr.getJSONObject(i)
            HighlightHit(
                highlightId = o.getString("highlightId"),
                occurrenceIdx = o.optInt("occurrenceIdx", 0),
                color = o.optString("color", "yellow"),
                excerpt = o.optString("excerpt", ""),
                resourceId = o.getString("resourceId"),
                resourceTitle = o.optString("resourceTitle", "Note"),
                blockPath = o.optString("blockPath", "0"),
                revision = o.optLong("committedRevision", 1L),
            )
        }

        val facetsRes = exec(
            JSONObject()
                .put("kind", "highlights")
                .put(
                    "request",
                    JSONObject()
                        .put("op", "facets")
                        .put("resource_id", resourceId ?: JSONObject.NULL),
                ),
        ).getJSONObject("ok")
        val facetsArr = facetsRes.optJSONArray("colors") ?: facetsRes.optJSONArray("facets") ?: JSONArray()
        val facets = List(facetsArr.length()) { i ->
            val f = facetsArr.getJSONObject(i)
            val color = f.getString("color")
            HighlightFacet(
                color = color,
                count = f.optInt("count", 0),
                alias = aliases[color],
            )
        }
        return HighlightListResult(hits, facets, aliases)
    }

    override fun setHighlightAlias(color: String, alias: String?) {
        val snap = exec(JSONObject().put("kind", "snapshot")).getJSONObject("ok")
        val existing = snap.optJSONObject("settings")?.optJSONObject("highlightAliases") ?: JSONObject()
        val next = JSONObject(existing.toString())
        val trimmed = alias?.trim().orEmpty()
        if (trimmed.isEmpty()) next.remove(color) else next.put(color, trimmed)
        exec(JSONObject().put("kind", "setting").put("key", "highlightAliases").put("value", next))
    }

    override fun recolorHighlight(resourceId: String, expectedRevision: Long, highlightId: String, color: String) {
        exec(
            JSONObject()
                .put("kind", "highlights")
                .put(
                    "request",
                    JSONObject()
                        .put("op", "recolor")
                        .put("resource_id", resourceId)
                        .put("expected_revision", expectedRevision)
                        .put("highlight_id", highlightId)
                        .put("color", color),
                ),
        )
    }

    override fun removeHighlight(resourceId: String, expectedRevision: Long, highlightId: String) {
        exec(
            JSONObject()
                .put("kind", "highlights")
                .put(
                    "request",
                    JSONObject()
                        .put("op", "remove")
                        .put("resource_id", resourceId)
                        .put("expected_revision", expectedRevision)
                        .put("highlight_id", highlightId),
                ),
        )
    }

    override fun loadWritingData(resourceId: String?): WritingDataSnapshot {
        val snap = exec(JSONObject().put("kind", "snapshot")).getJSONObject("ok")
        val cfg = snap.optJSONObject("settings")?.optJSONObject("writingConfig")
        var mode = cfg?.optString("mode", "essential") ?: "essential"
        var dialect = cfg?.optString("dialect", "american") ?: "american"
        val disabled = cfg?.optJSONArray("disabledRules")?.let { arr -> List(arr.length()) { arr.getString(it) } } ?: emptyList()

        val rid = resourceId ?: ""
        val words = mutableListOf<String>()
        val ignored = mutableListOf<String>()
        if (rid.isNotBlank()) {
            runCatching {
                val noteCfg = exec(
                    JSONObject()
                        .put("kind", "writingData")
                        .put("request", JSONObject().put("op", "getNoteConfig").put("resource_id", rid)),
                ).getJSONObject("ok")
                noteCfg.optString("mode").takeIf { it.isNotBlank() && it != "null" }?.let { mode = it }
                noteCfg.optString("dialect").takeIf { it.isNotBlank() && it != "null" }?.let { dialect = it }
            }
            runCatching {
                val checkSnap = exec(
                    JSONObject()
                        .put("kind", "writingData")
                        .put("request", JSONObject().put("op", "snapshotForCheck").put("resource_id", rid)),
                ).getJSONObject("ok")
                checkSnap.optJSONArray("words")?.let { arr -> for (i in 0 until arr.length()) words.add(arr.getString(i)) }
                checkSnap.optJSONArray("ignored")?.let { arr -> for (i in 0 until arr.length()) ignored.add(arr.getString(i)) }
            }
        } else {
            runCatching {
                val dictArr = exec(
                    JSONObject()
                        .put("kind", "writingData")
                        .put("request", JSONObject().put("op", "dictionaryList")),
                ).getJSONArray("ok")
                for (i in 0 until dictArr.length()) words.add(dictArr.getString(i))
            }
        }
        return WritingDataSnapshot(mode, dialect, disabled, words, ignored)
    }

    override fun updateWritingConfig(resourceId: String?, mode: String, dialect: String, disabledRules: List<String>) {
        exec(
            JSONObject()
                .put("kind", "setting")
                .put("key", "writingConfig")
                .put(
                    "value",
                    JSONObject()
                        .put("mode", mode)
                        .put("dialect", dialect)
                        .put("disabledRules", JSONArray(disabledRules)),
                ),
        )
        if (!resourceId.isNullOrBlank()) {
            runCatching {
                exec(
                    JSONObject()
                        .put("kind", "writingData")
                        .put(
                            "request",
                            JSONObject()
                                .put("op", "setNoteConfig")
                                .put("resource_id", resourceId)
                                .put("mode", mode)
                                .put("dialect", dialect),
                        ),
                )
            }
        }
    }

    override fun addDictionaryWord(word: String) {
        exec(
            JSONObject()
                .put("kind", "writingData")
                .put("request", JSONObject().put("op", "dictionaryAdd").put("word", word.trim())),
        )
    }

    override fun removeDictionaryWord(word: String) {
        exec(
            JSONObject()
                .put("kind", "writingData")
                .put("request", JSONObject().put("op", "dictionaryRemove").put("word", word.trim())),
        )
    }

    override fun ignoreWritingHash(resourceId: String, hash: String) {
        exec(
            JSONObject()
                .put("kind", "writingData")
                .put(
                    "request",
                    JSONObject()
                        .put("op", "ignoreLint")
                        .put("resource_id", resourceId)
                        .put("context_hash", hash),
                ),
        )
    }
}
