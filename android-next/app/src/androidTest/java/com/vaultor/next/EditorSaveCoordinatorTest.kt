package com.vaultor.next

import com.vaultor.next.editor.EditorSaveCoordinator
import com.vaultor.next.gateway.SaveOutcome
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Test

class EditorSaveCoordinatorTest {
    @Test
    fun backingOutWaitsForTheDebouncedCommitReceipt() = verifyBackDuringAutosave(editAgain = false)

    @Test
    fun typingAgainAndBackingOutPublishesAgainstTheAcceptedRevision() = verifyBackDuringAutosave(editAgain = true)

    @Test
    fun failedSaveKeepsTheEditorOpenUntilRetryProtectsTheText() = runBlocking {
        val appScope = CoroutineScope(coroutineContext + SupervisorJob())
        val edited = JSONObject().put("body", "Keep this text")
        var attempts = 0
        var savedBody: JSONObject? = null
        val note = EditorSaveCoordinator(
            workspaceId = "local",
            isHostedWorkspace = false,
            noteId = "existing-note",
            initialRevision = 1,
            initialTitle = "Existing note",
            initialContent = JSONObject(),
            initialStatus = "Saved",
            appScope = appScope,
            onPersist = { _, revision, _, _, _, title, body ->
                if (++attempts == 1) SaveOutcome.Error("No space left")
                else {
                    savedBody = body
                    SaveOutcome.Saved(revision + 1, title)
                }
            },
        )
        try {
            note.updateDraft(content = edited)
            assertEquals(false, note.flushAndAwait())
            assertEquals(edited, note.latestContentSnapshot())
            assertEquals(true, note.state.value.isError)

            assertEquals(true, note.flushAndAwait())
            assertEquals(edited, savedBody)
            assertFalse(note.state.value.dirty)
        } finally {
            appScope.cancel()
        }
    }

    @Test
    fun queuedReceiptCannotMarkAStillNewerEditSafeToLeave() = runBlocking {
        val appScope = CoroutineScope(coroutineContext + SupervisorJob())
        val firstQueued = CompletableDeferred<Unit>()
        val releaseReply = CompletableDeferred<Unit>()
        val older = JSONObject().put("body", "First edit")
        val newer = JSONObject().put("body", "Later edit")
        var queued: JSONObject? = null
        val note = EditorSaveCoordinator(
            workspaceId = "hosted:test",
            isHostedWorkspace = true,
            noteId = "existing-note",
            initialRevision = 1,
            initialTitle = "Existing note",
            initialContent = JSONObject(),
            initialStatus = "Saved",
            appScope = appScope,
            onPersist = { _, _, _, _, operationId, _, body ->
                queued = body
                if (body === older) {
                    firstQueued.complete(Unit)
                    releaseReply.await()
                }
                SaveOutcome.QueuedOffline(operationId, "Protected offline")
            },
        )
        try {
            note.updateDraft(content = older)
            val leaving = async(start = CoroutineStart.UNDISPATCHED) { note.flushAndAwait() }
            withTimeout(5_000) { firstQueued.await() }
            note.updateDraft(content = newer)
            releaseReply.complete(Unit)

            val safeToLeave = withTimeout(5_000) { leaving.await() }
            assertEquals(older, queued)
            assertEquals(true, note.state.value.dirty)
            assertEquals(false, safeToLeave)

            assertEquals(true, note.flushAndAwait())
            assertEquals(newer, queued)
            assertFalse(note.state.value.dirty)
        } finally {
            releaseReply.complete(Unit)
            appScope.cancel()
        }
    }

    private fun verifyBackDuringAutosave(editAgain: Boolean) = runBlocking {
        // Both UI actions and save-result handling run on this one dispatcher,
        // as they do on the activity main dispatcher.
        val appScope = CoroutineScope(coroutineContext + SupervisorJob())
        val firstCommit = CompletableDeferred<Unit>()
        val releaseReply = CompletableDeferred<Unit>()
        val baseRevisions = mutableListOf<Long>()
        var storedRevision = 1L
        val existingBody = JSONObject().put("body", "Existing note")
        var storedBody = existingBody
        val note = EditorSaveCoordinator(
            workspaceId = "local",
            isHostedWorkspace = false,
            noteId = "existing-note",
            initialRevision = storedRevision,
            initialTitle = "Existing note",
            initialContent = existingBody,
            initialStatus = "Saved",
            appScope = appScope,
            onPersist = { _, revision, _, _, _, title, body ->
                baseRevisions.add(revision)
                if (revision != storedRevision) {
                    SaveOutcome.RevisionConflict(storedRevision, title, storedBody)
                } else {
                    storedBody = body
                    storedRevision++
                    if (baseRevisions.size == 1) {
                        // The database has already committed. Hold delivery of
                        // the acknowledgement while the user edits or leaves.
                        withContext(NonCancellable) {
                            firstCommit.complete(Unit)
                            releaseReply.await()
                        }
                    }
                    SaveOutcome.Saved(storedRevision, title)
                }
            },
        )
        try {
            val firstEdit = JSONObject().put("body", "Existing note, with typed text")
            note.updateDraft(content = firstEdit)
            withTimeout(5_000) { firstCommit.await() }

            val expected = if (editAgain) {
                JSONObject().put("body", "Existing note, with typed text and a newer edit").also {
                    note.updateDraft(content = it)
                }
            } else firstEdit
            val back = async(start = CoroutineStart.UNDISPATCHED) { note.flushAndAwait() }
            releaseReply.complete(Unit)
            withTimeout(5_000) { back.await() }

            assertEquals(if (editAgain) listOf(1L, 2L) else listOf(1L), baseRevisions)
            assertEquals(expected.toString(), storedBody.toString())
            assertEquals(storedRevision, note.state.value.currentRevision)
            assertNull(note.state.value.conflictOutcome)
            assertFalse(note.state.value.dirty)
        } finally {
            releaseReply.complete(Unit)
            appScope.cancel()
        }
    }
}
