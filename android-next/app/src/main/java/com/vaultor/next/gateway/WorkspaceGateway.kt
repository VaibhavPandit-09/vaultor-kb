package com.vaultor.next.gateway

import org.json.JSONObject

enum class LibraryView(val label: String, val wire: String) {
    All("All", "library"),
    Pinned("Pinned", "pinned"),
    Recent("Recent", "recent"),
    Trash("Trash", "trash"),
}

data class WorkspaceDescriptor(
    val id: String,
    val name: String,
    val isHosted: Boolean,
    val localFolder: String = "",
    val hostId: String = "",
    val hostUrl: String = "",
    val hostFingerprint: String = "",
    val canWrite: Boolean = true,
    val canManage: Boolean = true,
)

data class NoteSummary(
    val id: String,
    val title: String,
    val updatedAt: String,
    val revision: Long,
    val kind: String = "note",
    val snippet: SearchSnippet? = null,
    val pinned: Boolean = false,
)

/** Search offsets from Rust are half-open UTF-16 indices, as used by Compose. */
data class SearchSnippet(val text: String, val matches: List<IntRange>) {
    companion object {
        fun fromRow(row: JSONObject): SearchSnippet? {
            val wire = row.optJSONObject("searchSnippet") ?: return null
            val text = (wire.opt("text") as? String)?.takeIf { it.isNotBlank() } ?: return null
            val ranges = wire.optJSONArray("highlights")
            fun boundary(index: Int) = index in 0..text.length &&
                (index == 0 || index == text.length ||
                    !Character.isSurrogatePair(text[index - 1], text[index]))
            val matches = buildList {
                for (i in 0 until (ranges?.length() ?: 0)) {
                    val range = ranges?.optJSONObject(i) ?: continue
                    val start = range.opt("start") as? Int ?: continue
                    val end = range.opt("end") as? Int ?: continue
                    if (start < end && boundary(start) && boundary(end)) add(start until end)
                }
            }
            return SearchSnippet(text, matches)
        }
    }
}

data class CollectionSummary(
    val id: String,
    val name: String,
    val parentId: String? = null,
    val count: Int = 0,
    val pinned: Boolean = false,
)

data class TagSummary(
    val id: String,
    val name: String,
    val color: String,
    val count: Int = 0,
)

data class DraftSummary(
    val id: String,
    val baseRevision: Long,
    val token: String,
    val sequence: Long,
    val title: String,
    val updatedAt: String,
)

data class MediaAttachment(
    val resourceId: String,
    val name: String,
    val bytes: Long,
    val mime: String,
)

data class HighlightHit(
    val highlightId: String,
    val occurrenceIdx: Int,
    val color: String,
    val excerpt: String,
    val resourceId: String,
    val resourceTitle: String,
    val blockPath: String,
    val revision: Long,
)

data class HighlightFacet(
    val color: String,
    val count: Int,
    val alias: String? = null,
)

data class HighlightListResult(
    val items: List<HighlightHit>,
    val facets: List<HighlightFacet>,
    val aliases: Map<String, String>,
)

data class WritingDataSnapshot(
    val mode: String = "essential",
    val dialect: String = "american",
    val disabledRules: List<String> = emptyList(),
    val words: List<String> = emptyList(),
    val ignoredHashes: List<String> = emptyList(),
)

data class OpenNoteState(
    val id: String,
    val title: String,
    val content: JSONObject,
    val revision: Long,
    val collections: List<String> = emptyList(),
    val pinned: Boolean = false,
    val tagIds: List<String> = emptyList(),
    val saveStatus: String = "Saved",
    val editable: Boolean = true,
)

sealed class SaveOutcome {
    data class Saved(val revision: Long, val title: String, val replayed: Boolean = false) : SaveOutcome()
    data class QueuedOffline(val operationId: String, val message: String) : SaveOutcome()
    data class ProtectedDraftConflict(val currentRevision: Long, val message: String) : SaveOutcome()
    data class RevisionConflict(val currentRevision: Long, val currentTitle: String?, val currentContent: JSONObject?) : SaveOutcome()
    data class Error(val message: String) : SaveOutcome()
}

data class ResourceFilter(
    val query: String = "",
    val view: LibraryView = LibraryView.All,
    val collectionId: String? = null,
    val tagId: String? = null,
)

/** Unified gateway contract implemented independently by LocalWorkspaceGateway and HostedWorkspaceGateway. */
interface WorkspaceGateway {
    val activeWorkspace: WorkspaceDescriptor?

    fun openWorkspace(descriptor: WorkspaceDescriptor)
    fun close()

    fun listNotes(filter: ResourceFilter = ResourceFilter()): List<NoteSummary>
    fun listCollections(): List<CollectionSummary>
    fun listTags(): List<TagSummary>
    fun listDrafts(): List<DraftSummary>

    fun createNote(title: String, collectionId: String? = null): OpenNoteState
    fun readNote(id: String): OpenNoteState

    /** Persist in-progress local draft and publish or submit remote v2 edit with operationId receipt. */
    fun saveNote(
        id: String,
        baseRevision: Long,
        token: String,
        sequence: Long,
        operationId: String,
        title: String,
        content: JSONObject,
    ): SaveOutcome

    fun createCollection(name: String, parentId: String? = null): CollectionSummary
    fun updateCollection(id: String, name: String, parentId: String?) {}
    fun deleteCollection(id: String, trashNotes: Boolean = false) {}
    fun createTag(name: String, color: String = "#2563eb"): TagSummary

    fun setPinned(id: String, revision: Long, value: Boolean)
    fun setMembership(id: String, revision: Long, collectionId: String, member: Boolean)
    fun setTag(id: String, revision: Long, tagId: String, assigned: Boolean)
    fun setTrashed(id: String, revision: Long, trashed: Boolean)
    fun purgeNote(id: String) {}
    fun renameNote(id: String, revision: Long, newTitle: String)
    fun discardDraft(id: String, token: String, sequence: Long)

    fun importImage(filename: String, bytes: ByteArray): MediaAttachment? = null
    fun readMedia(resourceId: String): Pair<ByteArray, String>? = null

    fun queryHighlights(query: String = "", colors: List<String> = emptyList(), resourceId: String? = null): HighlightListResult =
        HighlightListResult(emptyList(), emptyList(), emptyMap())

    fun setHighlightAlias(color: String, alias: String?) {}
    fun recolorHighlight(resourceId: String, expectedRevision: Long, highlightId: String, color: String) {}
    fun removeHighlight(resourceId: String, expectedRevision: Long, highlightId: String) {}

    fun loadWritingData(resourceId: String?): WritingDataSnapshot = WritingDataSnapshot()
    fun updateWritingConfig(resourceId: String?, mode: String, dialect: String, disabledRules: List<String>) {}
    fun addDictionaryWord(word: String) {}
    fun removeDictionaryWord(word: String) {}
    fun ignoreWritingHash(resourceId: String, hash: String) {}
}
