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
