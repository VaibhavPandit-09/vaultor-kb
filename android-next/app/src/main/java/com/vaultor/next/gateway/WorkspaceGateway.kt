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
    val snippet: String? = null,
    val pinned: Boolean = false,
)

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
    fun createTag(name: String, color: String = "#2563eb"): TagSummary

    fun setPinned(id: String, revision: Long, value: Boolean)
    fun setMembership(id: String, revision: Long, collectionId: String, member: Boolean)
    fun setTag(id: String, revision: Long, tagId: String, assigned: Boolean)
    fun setTrashed(id: String, revision: Long, trashed: Boolean)
    fun renameNote(id: String, revision: Long, newTitle: String)
    fun discardDraft(id: String, token: String, sequence: Long)
}
