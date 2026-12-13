package com.vaultor.next

import android.util.Log
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createEmptyComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollToNode
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.vaultor.next.gateway.HostProfileStore
import com.vaultor.next.gateway.HostedWorkspaceGateway
import com.vaultor.next.gateway.SaveOutcome
import com.vaultor.next.nativebridge.VaultorRust
import com.vaultor.next.offline.OfflineSyncStore
import com.vaultor.next.offline.PendingSyncOp
import com.vaultor.next.ui.MainActivity
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.util.UUID

@RunWith(AndroidJUnit4::class)
class HostedConflictCopyTest {
    @get:Rule val compose = createEmptyComposeRule()

    @Test
    fun retriesConflictCopyWithoutDuplicatingOrLosingEdits() {
        assumeTrue(InstrumentationRegistry.getArguments().getString("vaultorHostedFixture") == "disposable")
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val sandbox = File(context.noBackupFilesDir, "copy-fixture-${UUID.randomUUID()}")
        val access = File(sandbox, "access").apply { mkdirs() }
        val workspace = File(sandbox, "workspace").apply { mkdirs() }
        val profiles = HostProfileStore(context)
        val offline = OfflineSyncStore(context)
        val gateway = HostedWorkspaceGateway(offline)
        val hostObserver = HostedWorkspaceGateway()
        val operationId = UUID.randomUUID().toString()
        var hostHandle = 0L
        var workspaceHandle = 0L
        var fixtureHostId: String? = null
        try {
            val host = VaultorRust.startHostSealedWithKeystore(access, workspace.absolutePath, "127.0.0.1:0")
            hostHandle = host.getLong("handle")
            val workspaceId = host.getString("workspaceId")
            val pending = gateway.enrollWithVerifiedFingerprint(
                "https://${host.getString("address")}", host.getString("fingerprint"), "Conflict Copy Fixture"
            )
            owner(hostHandle, "approve ${pending.id} ${pending.code}")
            val profile = requireNotNull(gateway.pollPairing(pending, "Conflict Copy Fixture"))
            fixtureHostId = profile.hostId
            val deviceId = owner(hostHandle, "devices").getJSONArray("ok").getJSONObject(0).getString("id")
            owner(hostHandle, "grant-perms $deviceId $workspaceId true true true false false")
            profiles.upsert(profile)
            gateway.attachProfile(profile)
            val descriptor = gateway.listHostWorkspaces(profile).single { it.id.endsWith(":$workspaceId") }
            gateway.openWorkspace(descriptor)
            // Hosted reads through the editing gateway intentionally overlay the protected local intent.
            hostObserver.attachProfile(profile)
            hostObserver.openWorkspace(descriptor)

            val original = gateway.createNote("Original hosted note")
            val hostBody = "Host's saved version"
            val ownBody = "Android edits to preserve"
            val advanced = gateway.saveNote(original.id, original.revision, "", 1, UUID.randomUUID().toString(),
                original.title, document(hostBody))
            assertTrue(advanced is SaveOutcome.Saved)

            offline.queueEdit(PendingSyncOp(
                operationId = operationId,
                hostId = profile.hostId,
                workspaceId = workspaceId,
                noteId = original.id,
                baseRevision = original.revision,
                title = "Offline conflict fixture",
                content = document(ownBody),
                updatedAtMs = System.currentTimeMillis(),
            ))
            val initialSync = gateway.syncPendingOperations(profiles)
            assertEquals(1, initialSync.second)
            val conflict = offline.listPending().single { it.operationId == operationId }
            assertEquals(PendingSyncOp.STATUS_CONFLICT_REVISION, conflict.status)
            assertEquals(ownBody, text(conflict.content))

            // Reconstruct the durable state after an interruption just after POST /notes committed.
            // The genuine create receipt exists, but the copy has not received the editor contents.
            val createReceiptId = UUID.nameUUIDFromBytes("conflict-copy:create:$operationId".toByteArray()).toString()
            val copyTitle = "${conflict.title} (Offline Copy)"
            val destination = gateway.createNote(copyTitle, null, createReceiptId)
            workspaceHandle = VaultorRust.unwrapOk(VaultorRust.nativeOpenWorkspace(workspace.absolutePath))
                .getJSONObject("ok").getLong("handle")
            val draftToken = UUID.randomUUID().toString()
            request(workspaceHandle, JSONObject().put("kind", "draft")
                .put("id", destination.id).put("baseRevision", destination.revision)
                .put("token", draftToken).put("sequence", 1).put("title", copyTitle)
                .put("content", document("Independent host draft temporarily blocks the copy save")))

            val saveReceiptId = UUID.nameUUIDFromBytes("conflict-copy:save:$operationId".toByteArray()).toString()
            fun receipt(id: String): String {
                val (code, raw) = hostObserver.httpJson(profile, "GET",
                    "/api/next/v2/workspaces/$workspaceId/receipts/$id", null)
                val body = JSONObject(raw)
                val result = body.optJSONObject("result")
                return "HTTP $code ${body.optString("status")} id=${result?.optString("id")} revision=${result?.optLong("revision")}"
            }
            fun state(phase: String) {
                fun observe(label: String, read: () -> Any?) {
                    runCatching(read).onSuccess { Log.i("VaultorConflictProof", "$phase $label=[$it]") }
                        .onFailure { Log.w("VaultorConflictProof", "$phase $label unavailable: ${it.javaClass.simpleName}: ${it.message}") }
                }
                observe("queue") {
                    offline.listPending().singleOrNull { it.operationId == operationId }?.let {
                        "status=${it.status} base=${it.baseRevision} keepsEdits=${text(it.content) == ownBody}"
                    }
                }
                observe("ui") {
                    compose.onAllNodes(SemanticsMatcher.keyIsDefined(SemanticsProperties.Text))
                        .fetchSemanticsNodes().flatMap { it.config.getOrNull(SemanticsProperties.Text).orEmpty() }
                        .map { it.text }.joinToString(" | ").take(1000)
                }
                observe("draft") {
                    request(workspaceHandle, JSONObject().put("kind", "drafts")).getJSONArray("ok").let { drafts ->
                        (0 until drafts.length()).any { drafts.getJSONObject(it).getString("id") == destination.id }
                    }
                }
                observe("create receipt") { receipt(createReceiptId) }
                observe("save receipt") { receipt(saveReceiptId) }
                observe("copy IDs") { hostObserver.listNotes().filter { it.title == copyTitle }.map { it.id } }
                observe("destination") {
                    hostObserver.readNote(destination.id).let {
                        "${it.id}@${it.revision} keepsEdits=${it.content.toString().contains(ownBody)}"
                    }
                }
                observe("original") {
                    hostObserver.readNote(original.id).let { "revision=${it.revision} unchanged=${text(it.content) == hostBody}" }
                }
            }
            fun awaitResolved(phase: String) {
                try {
                    compose.waitUntil(15_000) { offline.listPending().none { it.operationId == operationId } }
                } catch (failure: Exception) {
                    state("$phase timeout")
                    throw failure
                }
                state("$phase completed")
            }

            ActivityScenario.launch(MainActivity::class.java).use {
                openConflict(conflict)
                compose.onNodeWithText("Host version").performClick()
                waitFor(hostBody)
                compose.onNodeWithText("Your edits").performClick()
                waitFor(ownBody)
                compose.onNodeWithText("Save a copy on the host").performClick()
                waitFor("Could not save your edits to the host copy. Your edits are still on this device.")

                val retained = offline.listPending().single { it.operationId == operationId }
                assertEquals(conflict.status, retained.status)
                assertEquals(conflict.baseRevision, retained.baseRevision)
                assertEquals(ownBody, text(retained.content))
                assertEquals(ownBody, text(gateway.readNote(original.id).content))
                assertEquals(destination.id, hostObserver.listNotes().single { it.title == copyTitle }.id)
                assertEquals(destination.revision, hostObserver.readNote(destination.id).revision)
                assertEquals(hostBody, text(hostObserver.readNote(original.id).content))

                Log.i("VaultorConflictProof", "Rejected copy save kept the queued intent, destination revision and original note")
                request(workspaceHandle, JSONObject().put("kind", "discardDraft")
                    .put("id", destination.id).put("token", draftToken).put("sequence", 1))
                compose.onNodeWithText("Save a copy on the host").performClick()
                awaitResolved("retry after draft discard")
                assertEquals(destination.id, hostObserver.listNotes().single { it.title == copyTitle }.id)
                val savedCopy = hostObserver.readNote(destination.id)
                assertEquals(ownBody, text(savedCopy.content))
                assertEquals(destination.revision + 1, savedCopy.revision)
                assertEquals(hostBody, text(hostObserver.readNote(original.id).content))
                assertEquals(2L, hostObserver.readNote(original.id).revision)
            }

            // Reconstruct a second interruption after the server committed PUT but before the app removed its intent.
            offline.queueEdit(conflict)
            ActivityScenario.launch(MainActivity::class.java).use {
                openConflict(conflict)
                compose.onNodeWithText("Save a copy on the host").performClick()
                awaitResolved("retry after committed save")
            }
            assertEquals(destination.id, hostObserver.listNotes().single { it.title == copyTitle }.id)
            assertEquals(destination.revision + 1, hostObserver.readNote(destination.id).revision)
            assertEquals(ownBody, text(hostObserver.readNote(destination.id).content))
            assertEquals(hostBody, text(hostObserver.readNote(original.id).content))
            assertEquals(2L, hostObserver.readNote(original.id).revision)
            Log.i("VaultorConflictProof", "Copy retry passed after create and after save; original and queued edits preserved")
        } finally {
            offline.removeOp(operationId)
            fixtureHostId?.let(profiles::remove)
            hostObserver.close()
            gateway.close()
            if (workspaceHandle != 0L) VaultorRust.nativeCloseWorkspace(workspaceHandle)
            if (hostHandle != 0L) VaultorRust.nativeHostStop(hostHandle)
            sandbox.deleteRecursively()
        }
    }

    private fun openConflict(conflict: PendingSyncOp) {
        waitFor("Settings")
        compose.onNodeWithText("Settings").performClick()
        compose.onNodeWithTag("settings_scroll").performScrollToNode(hasText("Sync & recovery"))
        compose.onNodeWithText("Sync & recovery").performClick()
        waitFor(conflict.title)
        compose.onNodeWithText(conflict.title).performClick()
        waitFor("Compare conflict")
    }

    private fun waitFor(label: String) {
        compose.waitUntil(15_000) {
            compose.onAllNodesWithText(label).fetchSemanticsNodes().isNotEmpty()
        }
    }

    private fun owner(handle: Long, command: String) =
        VaultorRust.unwrapOk(VaultorRust.nativeHostOwnerCommand(handle, command))

    private fun request(handle: Long, body: JSONObject) =
        VaultorRust.unwrapOk(VaultorRust.nativeWorkspaceRequest(handle, body.toString()))

    private fun document(text: String) = JSONObject().put("type", "doc").put("content", JSONArray().put(
        JSONObject().put("type", "paragraph").put("content", JSONArray().put(
            JSONObject().put("type", "text").put("text", text),
        )),
    ))

    private fun text(content: JSONObject) =
        content.getJSONArray("content").getJSONObject(0).getJSONArray("content").getJSONObject(0).getString("text")
}
