package com.vaultor.next.editor

import com.vaultor.next.gateway.HostAuthorizationRevokedException
import com.vaultor.next.gateway.HostConnectionSecurityException
import com.vaultor.next.gateway.SaveOutcome
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.util.UUID

data class EditorSaveStatusSnapshot(
    val currentRevision: Long,
    val title: String,
    val dirty: Boolean = false,
    val saving: Boolean = false,
    val statusText: String = "",
    val isError: Boolean = false,
    val conflictOutcome: SaveOutcome? = null,
    val securityError: String? = null,
)

/**
 * Serialized, lifecycle-safe save coordinator scoped strictly to one `(workspaceId, noteId)` session.
 * Runs persistence on a long-lived [appScope] so navigating away or recomposing never cancels an
 * in-flight durable draft/save or fires overlapping stale-revision writes.
 */
class EditorSaveCoordinator(
    private val workspaceId: String,
    private val isHostedWorkspace: Boolean,
    private val noteId: String,
    initialRevision: Long,
    initialTitle: String,
    initialContent: JSONObject,
    initialStatus: String,
    private val appScope: CoroutineScope,
    private val onPersist: suspend (
        noteId: String,
        baseRevision: Long,
        token: String,
        sequence: Long,
        operationId: String,
        title: String,
        content: JSONObject,
    ) -> SaveOutcome,
    private val onSavedCallback: ((Long, String) -> Unit)? = null,
) {
    private val mutex = Mutex()
    private val draftToken = UUID.randomUUID().toString()
    private var draftSeq = 0L
    private var activeOperationId = UUID.randomUUID().toString()

    private var committedRevision: Long = initialRevision
    private var latestTitle: String = initialTitle
    private var latestContent: JSONObject = initialContent
    private var dirtyVersion: Long = 0L
    private var persistedVersion: Long = 0L
    private var debounceJob: Job? = null

    private val _state = MutableStateFlow(
        EditorSaveStatusSnapshot(
            currentRevision = initialRevision,
            title = initialTitle,
            dirty = false,
            saving = false,
            statusText = initialStatus,
        ),
    )
    val state: StateFlow<EditorSaveStatusSnapshot> = _state.asStateFlow()

    fun latestContentSnapshot(): JSONObject = latestContent

    fun updateDraft(title: String? = null, content: JSONObject? = null) {
        if (title != null) latestTitle = title
        if (content != null) latestContent = content
        dirtyVersion++
        _state.value = _state.value.copy(
            title = latestTitle,
            dirty = true,
            isError = false,
            securityError = null,
            statusText = if (isHostedWorkspace) "Editing · unsaved" else "Editing · saved on device soon",
        )
        debounceJob?.cancel()
        debounceJob = appScope.launch {
            delay(650)
            // Only the delay is replaceable. Once saving begins, consume the
            // receipt before a later edit or Back uses the committed revision.
            debounceJob = null
            flushInternal(explicitUserAction = false)
        }
    }

    fun requestImmediateFlush(explicitUserAction: Boolean = true): Job {
        debounceJob?.cancel()
        debounceJob = null
        return appScope.launch {
            flushInternal(explicitUserAction = explicitUserAction)
        }
    }

    /** True when the latest editor draft was saved or safely queued. */
    suspend fun flushAndAwait(explicitUserAction: Boolean = true): Boolean {
        requestImmediateFlush(explicitUserAction).join()
        return !_state.value.dirty
    }

    fun acceptExternalReload(revision: Long, title: String, content: JSONObject) {
        committedRevision = revision
        latestTitle = title
        latestContent = content
        dirtyVersion = persistedVersion
        activeOperationId = UUID.randomUUID().toString()
        _state.value = EditorSaveStatusSnapshot(
            currentRevision = revision,
            title = title,
            dirty = false,
            saving = false,
            statusText = if (isHostedWorkspace) "Reloaded synced copy" else "Reloaded from device",
            conflictOutcome = null,
        )
    }

    fun dismissConflict() {
        _state.value = _state.value.copy(conflictOutcome = null)
    }

    private suspend fun flushInternal(explicitUserAction: Boolean) {
        mutex.withLock {
            while (persistedVersion < dirtyVersion) {
                val targetVersion = dirtyVersion
                val titleToSave = latestTitle
                val contentToSave = latestContent
                val baseRev = committedRevision
                val seq = ++draftSeq
                val opId = activeOperationId

                _state.value = _state.value.copy(
                    saving = true,
                    isError = false,
                    statusText = "Saving…",
                )

                val outcome = try {
                    withContext(Dispatchers.IO) {
                        onPersist(noteId, baseRev, draftToken, seq, opId, titleToSave, contentToSave)
                    }
                } catch (ce: CancellationException) {
                    throw ce
                } catch (sec: HostConnectionSecurityException) {
                    val msg = sec.message ?: "Host security check failed. Verify fingerprint in Settings."
                    _state.value = _state.value.copy(
                        saving = false,
                        dirty = true,
                        isError = true,
                        securityError = msg,
                        statusText = msg,
                    )
                    return
                } catch (revoked: HostAuthorizationRevokedException) {
                    val msg = "Host access revoked — edits stay protected locally"
                    _state.value = _state.value.copy(
                        saving = false,
                        dirty = true,
                        isError = true,
                        securityError = msg,
                        statusText = msg,
                    )
                    return
                } catch (t: Throwable) {
                    val msg = "Unable to save right now (${t.message ?: "error"})"
                    _state.value = _state.value.copy(
                        saving = false,
                        dirty = true,
                        isError = true,
                        statusText = msg,
                    )
                    return
                }

                when (outcome) {
                    is SaveOutcome.Saved -> {
                        committedRevision = outcome.revision
                        persistedVersion = targetVersion
                        activeOperationId = UUID.randomUUID().toString()
                        // The storage fallback is a publication label, not text typed into the editor.
                        val receivedFallback = titleToSave.isBlank() && outcome.title == "Untitled note"
                        if (latestTitle == titleToSave && !receivedFallback) {
                            latestTitle = outcome.title
                        }
                        val hasMore = persistedVersion < dirtyVersion
                        _state.value = _state.value.copy(
                            currentRevision = outcome.revision,
                            title = latestTitle,
                            dirty = hasMore,
                            saving = hasMore,
                            isError = false,
                            securityError = null,
                            conflictOutcome = null,
                            statusText = if (isHostedWorkspace) "Synced" else "Saved on device",
                        )
                        onSavedCallback?.invoke(outcome.revision, outcome.title)
                    }
                    is SaveOutcome.QueuedOffline -> {
                        persistedVersion = targetVersion
                        // Rotate opId cleanly now that offline op store holds durable idempotency record
                        activeOperationId = UUID.randomUUID().toString()
                        val hasMore = persistedVersion < dirtyVersion
                        _state.value = _state.value.copy(
                            saving = false,
                            dirty = hasMore,
                            isError = false,
                            conflictOutcome = null,
                            statusText = if (hasMore) "Editing · unsaved" else "Offline · saved on device",
                        )
                        return
                    }
                    is SaveOutcome.ProtectedDraftConflict -> {
                        _state.value = _state.value.copy(
                            saving = false,
                            dirty = true,
                            isError = true,
                            conflictOutcome = outcome,
                            statusText = "Protected draft conflict — review",
                        )
                        return
                    }
                    is SaveOutcome.RevisionConflict -> {
                        val label = if (isHostedWorkspace) {
                            "Remote conflict · review"
                        } else {
                            "Newer local copy detected — review"
                        }
                        _state.value = _state.value.copy(
                            saving = false,
                            dirty = true,
                            isError = true,
                            conflictOutcome = outcome,
                            statusText = label,
                        )
                        return
                    }
                    is SaveOutcome.Error -> {
                        _state.value = _state.value.copy(
                            saving = false,
                            dirty = true,
                            isError = true,
                            statusText = "Save error · retry available",
                        )
                        if (explicitUserAction) return
                        return
                    }
                }
            }
        }
    }
}
