package com.vaultor.next.storage

import android.content.Context
import android.net.Uri
import com.vaultor.next.gateway.LocalWorkspaceGateway
import com.vaultor.next.gateway.SaveOutcome
import com.vaultor.next.gateway.WorkspaceDescriptor
import com.vaultor.next.linked.SafProbe
import org.json.JSONArray
import org.json.JSONObject
import java.io.InputStream
import java.io.OutputStream
import java.util.UUID
import java.util.zip.ZipEntry
import java.util.zip.ZipInputStream
import java.util.zip.ZipOutputStream

data class CachedHostedWorkspaceMeta(
    val workspace: WorkspaceDescriptor,
    val lastRefreshedMs: Long,
)

/**
 * Caches non-secret hosted workspace descriptors so the Workspaces picker shows
 * "Shared with me" immediately at cold launch while async network verification runs.
 */
class HostCatalogCache(context: Context) {
    private val prefs = context.applicationContext.getSharedPreferences("vaultor_host_catalog_v1", Context.MODE_PRIVATE)

    @Synchronized
    fun listCachedWorkspaces(): List<CachedHostedWorkspaceMeta> {
        val raw = prefs.getString("workspaces", null) ?: return emptyList()
        return runCatching {
            val arr = JSONArray(raw)
            List(arr.length()) { i ->
                val o = arr.getJSONObject(i)
                CachedHostedWorkspaceMeta(
                    workspace = WorkspaceDescriptor(
                        id = o.getString("id"),
                        name = o.getString("name"),
                        isHosted = true,
                        hostId = o.getString("hostId"),
                        hostUrl = o.getString("hostUrl"),
                        hostFingerprint = o.getString("hostFingerprint"),
                        canWrite = o.optBoolean("canWrite", false),
                        canManage = o.optBoolean("canManage", false),
                    ),
                    lastRefreshedMs = o.optLong("lastRefreshedMs", 0L),
                )
            }
        }.getOrDefault(emptyList())
    }

    @Synchronized
    fun replaceForHost(hostId: String, workspaces: List<WorkspaceDescriptor>) {
        val now = System.currentTimeMillis()
        val retained = listCachedWorkspaces().filterNot { it.workspace.hostId == hostId }
        val combined = retained + workspaces.map { CachedHostedWorkspaceMeta(it, now) }
        saveAll(combined)
    }

    @Synchronized
    fun removeHost(hostId: String) {
        saveAll(listCachedWorkspaces().filterNot { it.workspace.hostId == hostId })
    }

    private fun saveAll(items: List<CachedHostedWorkspaceMeta>) {
        val arr = JSONArray()
        items.forEach { item ->
            val w = item.workspace
            arr.put(
                JSONObject()
                    .put("id", w.id)
                    .put("name", w.name)
                    .put("hostId", w.hostId ?: "")
                    .put("hostUrl", w.hostUrl ?: "")
                    .put("hostFingerprint", w.hostFingerprint ?: "")
                    .put("canWrite", w.canWrite)
                    .put("canManage", w.canManage)
                    .put("lastRefreshedMs", item.lastRefreshedMs),
            )
        }
        prefs.edit().putString("workspaces", arr.toString()).apply()
    }
}

enum class ActivityStatus(val label: String) {
    Success("Completed"),
    Warning("Attention"),
    Failed("Failed"),
}

data class ActivityEntry(
    val id: String,
    val category: String,
    val title: String,
    val detail: String,
    val status: ActivityStatus,
    val timestampMs: Long,
)

/**
 * Persistent local operation ledger powering Activity (SCR-23).
 */
class ActivityLogStore(context: Context) {
    private val prefs = context.applicationContext.getSharedPreferences("vaultor_activity_log_v1", Context.MODE_PRIVATE)

    @Synchronized
    fun list(): List<ActivityEntry> {
        val raw = prefs.getString("entries", null) ?: return emptyList()
        return runCatching {
            val arr = JSONArray(raw)
            List(arr.length()) { i ->
                val o = arr.getJSONObject(i)
                ActivityEntry(
                    id = o.getString("id"),
                    category = o.getString("category"),
                    title = o.getString("title"),
                    detail = o.optString("detail", ""),
                    status = runCatching { ActivityStatus.valueOf(o.getString("status")) }.getOrDefault(ActivityStatus.Success),
                    timestampMs = o.optLong("timestampMs", 0L),
                )
            }
        }.getOrDefault(emptyList())
    }

    @Synchronized
    fun record(category: String, title: String, detail: String, status: ActivityStatus = ActivityStatus.Success) {
        val next = listOf(
            ActivityEntry(
                id = UUID.randomUUID().toString(),
                category = category,
                title = title,
                detail = detail,
                status = status,
                timestampMs = System.currentTimeMillis(),
            ),
        ) + list()
        val arr = JSONArray()
        next.take(80).forEach { e ->
            arr.put(
                JSONObject()
                    .put("id", e.id)
                    .put("category", e.category)
                    .put("title", e.title)
                    .put("detail", e.detail)
                    .put("status", e.status.name)
                    .put("timestampMs", e.timestampMs),
            )
        }
        prefs.edit().putString("entries", arr.toString()).apply()
    }

    @Synchronized
    fun clear() {
        prefs.edit().remove("entries").apply()
    }
}

data class LinkedMarkdownSource(
    val uri: String,
    val displayName: String,
    val supportsWrite: Boolean,
    val lastSha256: String,
    val lastModified: Long,
    val lastOpenedMs: Long,
    val refusalReason: String? = null,
)

class LinkedMarkdownStore(context: Context) {
    private val prefs = context.applicationContext.getSharedPreferences("vaultor_linked_md_v1", Context.MODE_PRIVATE)

    @Synchronized
    fun listSources(): List<LinkedMarkdownSource> {
        val raw = prefs.getString("sources", null) ?: return emptyList()
        return runCatching {
            val arr = JSONArray(raw)
            List(arr.length()) { i ->
                val o = arr.getJSONObject(i)
                LinkedMarkdownSource(
                    uri = o.getString("uri"),
                    displayName = o.getString("displayName"),
                    supportsWrite = o.optBoolean("supportsWrite", false),
                    lastSha256 = o.optString("lastSha256", ""),
                    lastModified = o.optLong("lastModified", 0L),
                    lastOpenedMs = o.optLong("lastOpenedMs", 0L),
                    refusalReason = o.optString("refusalReason").takeIf { it.isNotBlank() && it != "null" },
                )
            }
        }.getOrDefault(emptyList())
    }

    @Synchronized
    fun upsert(source: LinkedMarkdownSource) {
        val updated = listOf(source) + listSources().filterNot { it.uri == source.uri }
        save(updated.take(30))
    }

    @Synchronized
    fun remove(uri: String) {
        save(listSources().filterNot { it.uri == uri })
    }

    private fun save(list: List<LinkedMarkdownSource>) {
        val arr = JSONArray()
        list.forEach { s ->
            arr.put(
                JSONObject()
                    .put("uri", s.uri)
                    .put("displayName", s.displayName)
                    .put("supportsWrite", s.supportsWrite)
                    .put("lastSha256", s.lastSha256)
                    .put("lastModified", s.lastModified)
                    .put("lastOpenedMs", s.lastOpenedMs)
                    .put("refusalReason", s.refusalReason ?: JSONObject.NULL),
            )
        }
        prefs.edit().putString("sources", arr.toString()).apply()
    }
}

object MarkdownCodec {
    fun tiptapToMarkdown(title: String, doc: JSONObject): String {
        val sb = StringBuilder()
        if (title.isNotBlank()) {
            sb.append("# ").append(title.trim()).append("\n\n")
        }
        val content = doc.optJSONArray("content") ?: return sb.toString()
        for (i in 0 until content.length()) {
            renderBlock(content.getJSONObject(i), sb, indent = 0)
        }
        return sb.toString().trimEnd() + "\n"
    }

    private fun renderBlock(node: JSONObject, sb: StringBuilder, indent: Int) {
        when (node.optString("type")) {
            "heading" -> {
                val lvl = node.optJSONObject("attrs")?.optInt("level", 1)?.coerceIn(1, 6) ?: 1
                sb.append("#".repeat(lvl)).append(' ').append(renderInline(node.optJSONArray("content"))).append("\n\n")
            }
            "paragraph" -> {
                val txt = renderInline(node.optJSONArray("content"))
                sb.append("  ".repeat(indent)).append(txt).append("\n\n")
            }
            "bulletList" -> {
                val items = node.optJSONArray("content") ?: return
                for (i in 0 until items.length()) {
                    val li = items.getJSONObject(i)
                    val firstText = extractFirstPara(li)
                    sb.append("  ".repeat(indent)).append("- ").append(firstText).append("\n")
                }
                sb.append("\n")
            }
            "orderedList" -> {
                val items = node.optJSONArray("content") ?: return
                for (i in 0 until items.length()) {
                    val li = items.getJSONObject(i)
                    val firstText = extractFirstPara(li)
                    sb.append("  ".repeat(indent)).append("${i + 1}. ").append(firstText).append("\n")
                }
                sb.append("\n")
            }
            "taskList" -> {
                val items = node.optJSONArray("content") ?: return
                for (i in 0 until items.length()) {
                    val li = items.getJSONObject(i)
                    val checked = li.optJSONObject("attrs")?.optBoolean("checked", false) == true
                    val mark = if (checked) "[x]" else "[ ]"
                    sb.append("  ".repeat(indent)).append("- $mark ").append(extractFirstPara(li)).append("\n")
                }
                sb.append("\n")
            }
            "blockquote" -> {
                val inner = node.optJSONArray("content") ?: return
                for (i in 0 until inner.length()) {
                    val line = renderInline(inner.getJSONObject(i).optJSONArray("content"))
                    sb.append("> ").append(line).append("\n")
                }
                sb.append("\n")
            }
            "codeBlock" -> {
                val lang = node.optJSONObject("attrs")?.optString("language", "") ?: ""
                sb.append("```").append(lang).append("\n")
                sb.append(renderInline(node.optJSONArray("content"))).append("\n```\n\n")
            }
            "horizontalRule" -> sb.append("---\n\n")
            "table" -> {
                val rows = node.optJSONArray("content") ?: return
                for (r in 0 until rows.length()) {
                    val cells = rows.getJSONObject(r).optJSONArray("content") ?: continue
                    val cellTexts = List(cells.length()) { c -> extractFirstPara(cells.getJSONObject(c)).replace("|", "\\|") }
                    sb.append("| ").append(cellTexts.joinToString(" | ")).append(" |\n")
                    if (r == 0) {
                        sb.append("| ").append(List(cells.length()) { "---" }.joinToString(" | ")).append(" |\n")
                    }
                }
                sb.append("\n")
            }
            "image" -> {
                val attrs = node.optJSONObject("attrs")
                val alt = attrs?.optString("alt", "") ?: ""
                val titleAttr = attrs?.optString("title", "") ?: ""
                sb.append("![${alt.ifBlank { titleAttr }}](${attrs?.optString("src", "") ?: ""})\n\n")
            }
            else -> {
                val sub = node.optJSONArray("content")
                if (sub != null) {
                    for (i in 0 until sub.length()) renderBlock(sub.getJSONObject(i), sb, indent)
                }
            }
        }
    }

    private fun extractFirstPara(container: JSONObject): String {
        val arr = container.optJSONArray("content") ?: return ""
        val parts = mutableListOf<String>()
        for (i in 0 until arr.length()) {
            val child = arr.getJSONObject(i)
            if (child.optString("type") == "text") parts.add(child.optString("text"))
            else parts.add(renderInline(child.optJSONArray("content")))
        }
        return parts.joinToString(" ").trim()
    }

    private fun renderInline(content: JSONArray?): String {
        if (content == null) return ""
        val sb = StringBuilder()
        for (i in 0 until content.length()) {
            val node = content.getJSONObject(i)
            when (node.optString("type")) {
                "text" -> {
                    var txt = node.optString("text")
                    val marks = node.optJSONArray("marks")
                    if (marks != null) {
                        for (m in 0 until marks.length()) {
                            when (marks.getJSONObject(m).optString("type")) {
                                "bold" -> txt = "**$txt**"
                                "italic" -> txt = "*$txt*"
                                "strike" -> txt = "~~$txt~~"
                                "code" -> txt = "`$txt`"
                                "highlight" -> txt = "==$txt=="
                            }
                        }
                    }
                    sb.append(txt)
                }
                "hardBreak" -> sb.append("  \n")
                "resourceLink" -> {
                    val label = node.optJSONObject("attrs")?.optString("label", "Note") ?: "Note"
                    sb.append("[[$label]]")
                }
            }
        }
        return sb.toString()
    }

    fun markdownToTiptap(markdown: String): Pair<String, JSONObject> {
        val lines = markdown.replace("\r\n", "\n").lines()
        var title = "Imported Note"
        var startIdx = 0
        val firstNonBlank = lines.indexOfFirst { it.isNotBlank() }
        if (firstNonBlank >= 0 && lines[firstNonBlank].startsWith("# ")) {
            title = lines[firstNonBlank].removePrefix("# ").trim().ifBlank { title }
            startIdx = firstNonBlank + 1
        }
        val blocks = JSONArray()
        var i = startIdx
        while (i < lines.size) {
            val line = lines[i]
            when {
                line.isBlank() -> i++
                line.startsWith("```") -> {
                    val lang = line.removePrefix("```").trim()
                    val codeLines = mutableListOf<String>()
                    i++
                    while (i < lines.size && !lines[i].startsWith("```")) {
                        codeLines.add(lines[i])
                        i++
                    }
                    if (i < lines.size) i++
                    blocks.put(
                        JSONObject()
                            .put("type", "codeBlock")
                            .put("attrs", JSONObject().put("language", lang.ifBlank { null }))
                            .put("content", JSONArray().put(JSONObject().put("type", "text").put("text", codeLines.joinToString("\n")))),
                    )
                }
                line.startsWith("### ") -> {
                    blocks.put(headingNode(3, line.removePrefix("### ").trim()))
                    i++
                }
                line.startsWith("## ") -> {
                    blocks.put(headingNode(2, line.removePrefix("## ").trim()))
                    i++
                }
                line.startsWith("# ") -> {
                    blocks.put(headingNode(1, line.removePrefix("# ").trim()))
                    i++
                }
                line.startsWith("- [ ] ") || line.startsWith("- [x] ") || line.startsWith("- [X] ") -> {
                    val taskItems = JSONArray()
                    while (i < lines.size && (lines[i].startsWith("- [ ] ") || lines[i].startsWith("- [x] ") || lines[i].startsWith("- [X] "))) {
                        val checked = !lines[i].startsWith("- [ ] ")
                        val body = lines[i].substring(6).trim()
                        taskItems.put(
                            JSONObject()
                                .put("type", "taskItem")
                                .put("attrs", JSONObject().put("checked", checked))
                                .put("content", JSONArray().put(paragraphNode(body))),
                        )
                        i++
                    }
                    blocks.put(JSONObject().put("type", "taskList").put("content", taskItems))
                }
                line.startsWith("- ") || line.startsWith("* ") -> {
                    val listItems = JSONArray()
                    while (i < lines.size && (lines[i].startsWith("- ") || lines[i].startsWith("* "))) {
                        listItems.put(
                            JSONObject()
                                .put("type", "listItem")
                                .put("content", JSONArray().put(paragraphNode(lines[i].substring(2).trim()))),
                        )
                        i++
                    }
                    blocks.put(JSONObject().put("type", "bulletList").put("content", listItems))
                }
                line.startsWith("> ") -> {
                    blocks.put(
                        JSONObject()
                            .put("type", "blockquote")
                            .put("content", JSONArray().put(paragraphNode(line.removePrefix("> ").trim()))),
                    )
                    i++
                }
                line.trim() == "---" -> {
                    blocks.put(JSONObject().put("type", "horizontalRule"))
                    i++
                }
                else -> {
                    blocks.put(paragraphNode(line))
                    i++
                }
            }
        }
        if (blocks.length() == 0) {
            blocks.put(JSONObject().put("type", "paragraph"))
        }
        return title to JSONObject().put("type", "doc").put("content", blocks)
    }

    private fun headingNode(level: Int, text: String): JSONObject =
        JSONObject()
            .put("type", "heading")
            .put("attrs", JSONObject().put("level", level))
            .put("content", JSONArray().put(JSONObject().put("type", "text").put("text", text)))

    private fun paragraphNode(text: String): JSONObject =
        if (text.isEmpty()) JSONObject().put("type", "paragraph")
        else JSONObject().put("type", "paragraph").put("content", JSONArray().put(JSONObject().put("type", "text").put("text", text)))
}

object WorkspaceArchiveManager {
    data class BackupResult(val workspaceName: String, val noteCount: Int, val collectionCount: Int)
    data class RestoreResult(val workspace: WorkspaceDescriptor, val noteCount: Int, val collectionCount: Int)

    fun exportWorkspaceZip(
        gateway: LocalWorkspaceGateway,
        workspace: WorkspaceDescriptor,
        out: OutputStream,
    ): BackupResult {
        gateway.openWorkspace(workspace)
        val notes = gateway.listBackupNotes()
        val cols = gateway.listCollections()
        val tags = gateway.listTags()
        ZipOutputStream(out.buffered()).use { zip ->
            val manifest = JSONObject()
                .put("format", "vaultor-android-next-portable-v1")
                .put("workspaceName", workspace.name)
                .put("exportedAtMs", System.currentTimeMillis())
                .put("noteCount", notes.size)
                .put("collectionCount", cols.size)
            zip.putNextEntry(ZipEntry("manifest.json"))
            zip.write(manifest.toString(2).toByteArray(Charsets.UTF_8))
            zip.closeEntry()

            val colArr = JSONArray()
            cols.forEach { c ->
                colArr.put(JSONObject().put("id", c.id).put("name", c.name).put("parentId", c.parentId ?: JSONObject.NULL))
            }
            zip.putNextEntry(ZipEntry("collections.json"))
            zip.write(colArr.toString(2).toByteArray(Charsets.UTF_8))
            zip.closeEntry()

            val tagArr = JSONArray()
            tags.forEach { t ->
                tagArr.put(JSONObject().put("id", t.id).put("name", t.name).put("color", t.color))
            }
            zip.putNextEntry(ZipEntry("tags.json"))
            zip.write(tagArr.toString(2).toByteArray(Charsets.UTF_8))
            zip.closeEntry()

            notes.forEach { summary ->
                val note = gateway.readNote(summary.id)
                val noteObj = JSONObject()
                    .put("id", note.id)
                    .put("title", note.title)
                    .put("pinned", note.pinned)
                    .put("collectionIds", JSONArray(note.collections))
                    .put("tagIds", JSONArray(note.tagIds))
                    .put("content", note.content)
                zip.putNextEntry(ZipEntry("notes/${note.id}.json"))
                zip.write(noteObj.toString().toByteArray(Charsets.UTF_8))
                zip.closeEntry()
            }
        }
        return BackupResult(workspace.name, notes.size, cols.size)
    }

    /**
     * Restores a portable backup safely as a NEW local workspace (never overwrites existing data in-place).
     */
    fun restoreAsNewWorkspace(
        gateway: LocalWorkspaceGateway,
        input: InputStream,
        preferredBaseName: String = "Restored Workspace",
    ): RestoreResult {
        var manifest: JSONObject? = null
        val entryNames = mutableSetOf<String>()
        var rawCollections = JSONArray()
        var rawTags = JSONArray()
        val rawNotes = mutableListOf<JSONObject>()

        ZipInputStream(input.buffered()).use { zip ->
            while (true) {
                val entry = zip.nextEntry ?: break
                if (!entry.isDirectory) {
                    require(entryNames.add(entry.name)) { "Duplicate file in backup." }
                    val bytes = zip.readBytes()
                    when {
                        entry.name == "manifest.json" -> {
                            manifest = JSONObject(bytes.toString(Charsets.UTF_8))
                        }
                        entry.name == "collections.json" -> {
                            rawCollections = JSONArray(bytes.toString(Charsets.UTF_8))
                        }
                        entry.name == "tags.json" -> {
                            rawTags = JSONArray(bytes.toString(Charsets.UTF_8))
                        }
                        entry.name.startsWith("notes/") && entry.name.endsWith(".json") -> {
                            rawNotes.add(JSONObject(bytes.toString(Charsets.UTF_8)))
                        }
                    }
                }
                zip.closeEntry()
            }
        }

        require("collections.json" in entryNames && "tags.json" in entryNames) { "Backup is incomplete." }
        val info = requireNotNull(manifest) { "Missing backup manifest." }
        require(info.optString("format") == "vaultor-android-next-portable-v1") { "Unsupported backup format." }
        require(info.optInt("noteCount", -1) == rawNotes.size &&
            info.optInt("collectionCount", -1) == rawCollections.length()) { "Backup is incomplete." }
        val ordered = parentFirstCollections(rawCollections)
        val sourceName = info.optString("workspaceName", preferredBaseName).ifBlank { preferredBaseName }
        val restoredWs = gateway.restoreNewWorkspace(sourceName) { target ->
            val colMap = mutableMapOf<String, String>()
            for (collection in ordered) {
                val parent = if (collection.isNull("parentId")) null else colMap.getValue(collection.getString("parentId"))
                val created = target.createCollection(collection.getString("name"), parent)
                colMap[collection.getString("id")] = created.id
            }
            val tagMap = mutableMapOf<String, String>()
            for (i in 0 until rawTags.length()) {
                val t = rawTags.getJSONObject(i)
                val created = target.createTag(t.optString("name", "tag"), t.optString("color", "blue"))
                tagMap[t.getString("id")] = created.id
            }
            rawNotes.forEach { n ->
                val created = target.createNote(n.optString("title", "Restored Note"), null)
                var latestRev = created.revision
                val saved = target.saveNote(
                    created.id,
                    latestRev,
                    UUID.randomUUID().toString(),
                    1L,
                    UUID.randomUUID().toString(),
                    n.optString("title", "Restored Note"),
                    n.getJSONObject("content"),
                )
                check(saved is SaveOutcome.Saved) { "Could not restore a note." }
                latestRev = saved.revision
                if (n.optBoolean("pinned", false)) {
                    target.setPinned(created.id, latestRev, true)
                    latestRev++
                }
                val cIds = n.optJSONArray("collectionIds")
                if (cIds != null) {
                    for (j in 0 until cIds.length()) {
                        target.setMembership(created.id, latestRev, colMap.getValue(cIds.getString(j)), true)
                    }
                }
                val tIds = n.optJSONArray("tagIds")
                if (tIds != null) {
                    for (j in 0 until tIds.length()) {
                        target.setTag(created.id, latestRev, tagMap.getValue(tIds.getString(j)), true)
                    }
                }
            }
        }
        return RestoreResult(restoredWs, rawNotes.size, rawCollections.length())
    }
}

object SafTextHelper {
    fun readMarkdownText(context: Context, uri: Uri): Pair<com.vaultor.next.linked.SafDocumentInspection, String> {
        val inspection = SafProbe.inspect(context, uri)
        val raw = context.contentResolver.openInputStream(uri)?.use {
            it.readNBytes(SafProbe.MAX_LINKED_BYTES + 1).toString(Charsets.UTF_8)
        } ?: error("Unable to open linked Markdown file")
        return inspection to raw
    }
}
