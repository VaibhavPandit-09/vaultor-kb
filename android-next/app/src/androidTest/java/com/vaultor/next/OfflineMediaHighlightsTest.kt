package com.vaultor.next

import android.content.Context
import android.util.Log
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.vaultor.next.gateway.*
import com.vaultor.next.nativebridge.VaultorRust
import com.vaultor.next.offline.OfflineSyncStore
import com.vaultor.next.offline.PendingSyncOp
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.util.UUID

@RunWith(AndroidJUnit4::class)
class OfflineMediaHighlightsTest {
    private val context: Context
        get() = InstrumentationRegistry.getInstrumentation().targetContext

    // Minimal valid 1x1 transparent PNG
    private val samplePng = byteArrayOf(
        0x89.toByte(), 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A,
        0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44, 0x52,
        0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
        0x08, 0x06, 0x00, 0x00, 0x00, 0x1F, 0x15, 0xC4.toByte(),
        0x89.toByte(), 0x00, 0x00, 0x00, 0x0D, 0x49, 0x44, 0x41,
        0x54, 0x78, 0x9C.toByte(), 0x63, 0x60, 0x00, 0x02, 0x00,
        0x00, 0x05, 0x00, 0x01, 0x0D, 0x0A, 0x2D, 0xB4.toByte(),
        0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4E, 0x44,
        0xAE.toByte(), 0x42, 0x60, 0x82.toByte(),
    )

    @Test
    fun a2_a5_local_media_purge_highlights_and_writing_data() {
        val root = File(context.filesDir, "a2a5-test-${UUID.randomUUID()}").apply { mkdirs() }
        val gw = LocalWorkspaceGateway(root)
        try {
            val ws = gw.createLocalWorkspace("LocalParity")
            gw.openWorkspace(ws)

            // 1. Media import & SHA-256 verified read
            val media = gw.importImage("pixel.png", samplePng)
            assertNotNull("Expected managed media import", media)
            val readBack = gw.readMedia(media!!.resourceId)
            assertNotNull("Expected readable verified media bytes", readBack)
            assertEquals("image/png", readBack!!.second)
            assertArrayEquals(samplePng, readBack.first)

            // 2. Highlights indexing, color alias & query
            val note = gw.createNote("Highlight Parity")
            val doc = JSONObject()
                .put("type", "doc")
                .put(
                    "content",
                    JSONArray().put(
                        JSONObject().put("type", "paragraph").put(
                            "content",
                            JSONArray().put(
                                JSONObject()
                                    .put("type", "text")
                                    .put("text", "Key architectural invariant")
                                    .put(
                                        "marks",
                                        JSONArray().put(
                                            JSONObject()
                                                .put("type", "highlight")
                                                .put("attrs", JSONObject().put("color", "blue").put("id", UUID.randomUUID().toString())),
                                        ),
                                    ),
                            ),
                        ),
                    ),
                )
            val saved = gw.saveNote(note.id, note.revision, UUID.randomUUID().toString(), 1L, UUID.randomUUID().toString(), "Highlight Parity", doc)
            assertTrue(saved is SaveOutcome.Saved)

            gw.setHighlightAlias("blue", "Architecture")
            val hlRes = gw.queryHighlights("invariant", listOf("blue"))
            assertEquals(1, hlRes.items.size)
            assertEquals("Architecture", hlRes.aliases["blue"])
            assertEquals("Architecture", hlRes.facets.firstOrNull { it.color == "blue" }?.alias)

            // 3. Writing dictionary & ignore persistence
            gw.addDictionaryWord("Vaultorize")
            gw.ignoreWritingHash(note.id, "hash-sample-1")
            val writingSnap = gw.loadWritingData(note.id)
            assertTrue("Vaultorize" in writingSnap.words)
            assertTrue("hash-sample-1" in writingSnap.ignoredHashes)

            // 4. Nested collections + Trash permanent purge
            val parent = gw.createCollection("RootCol")
            val child = gw.createCollection("ChildCol", parent.id)
            assertEquals(parent.id, child.parentId)

            val discard = gw.createNote("DeleteMe")
            gw.setTrashed(discard.id, discard.revision, true)
            gw.purgeNote(discard.id)
            assertFalse(gw.listNotes(ResourceFilter(view = LibraryView.Trash)).any { it.id == discard.id })

            Log.i("VaultorA0", "A2-A5-LOCAL PASS: media, highlights, writingData, nestedCols, purge")
        } finally {
            gw.close()
            root.deleteRecursively()
        }
    }

    @Test
    fun a4_keystore_offline_queue_and_conflict_resolution() {
        val sandbox = File(context.noBackupFilesDir, "a4-offline-${UUID.randomUUID()}").apply { mkdirs() }
        val accessDir = File(sandbox, "access").apply { mkdirs() }
        val wsDir = File(sandbox, "ws").apply { mkdirs() }
        val offlineFile = File(context.noBackupFilesDir, "offline-sync-v1.enc")
        val hostsFile = File(context.noBackupFilesDir, "paired-hosts-v2.enc")
        var handle = 0L

        try {
            offlineFile.delete()
            hostsFile.delete()
            val hostInfo = VaultorRust.startHostSealedWithKeystore(accessDir, wsDir.absolutePath, "127.0.0.1:0")
            handle = hostInfo.getLong("handle")
            val addr = hostInfo.getString("address")
            val fp = hostInfo.getString("fingerprint")
            val wsId = hostInfo.getString("workspaceId")
            val url = "https://$addr"

            val offlineStore = OfflineSyncStore(context)
            val profileStore = HostProfileStore(context)
            val gw = HostedWorkspaceGateway(offlineStore)

            val pending = gw.enrollWithVerifiedFingerprint(url, fp, "OfflineTestDev")
            VaultorRust.unwrapOk(VaultorRust.nativeHostOwnerCommand(handle, "approve ${pending.id} ${pending.code}"))
            val profile = gw.pollPairing(pending, "OfflineTestDev")!!
            val devId = VaultorRust.unwrapOk(VaultorRust.nativeHostOwnerCommand(handle, "devices"))
                .getJSONArray("ok").getJSONObject(0).getString("id")
            VaultorRust.unwrapOk(VaultorRust.nativeHostOwnerCommand(handle, "grant-perms $devId $wsId true true true false false"))
            profileStore.upsert(profile)
            gw.attachProfile(profile)

            val hostedDesc = gw.listHostWorkspaces(profile).first()
            gw.openWorkspace(hostedDesc)
            val created = gw.createNote("Offline Conflict Test")
            val remoteV2 = JSONObject().put("type", "doc").put("content", JSONArray().put(
                JSONObject().put("type", "paragraph").put("content", JSONArray().put(
                    JSONObject().put("type", "text").put("text", "Remote update before offline edit"),
                )),
            ))
            // Advance server revision to 2 while client simulates working on stale revision 1 offline
            val advanceRes = gw.saveNote(created.id, created.revision, "t1", 1L, UUID.randomUUID().toString(), "Host Title v2", remoteV2)
            assertTrue(advanceRes is SaveOutcome.Saved)

            // Stop host to simulate genuine offline unreachable condition
            VaultorRust.nativeHostStop(handle)
            handle = 0L

            // Reading still works from Keystore-protected offline cache
            val offlineRead = gw.readNote(created.id)
            assertEquals("Host Title v2", offlineRead.title)

            // Queuing offline edit referencing stale baseRevision = 1 creates protected Keystore queue entry
            val localOfflineDoc = JSONObject().put("type", "doc").put("content", JSONArray().put(
                JSONObject().put("type", "paragraph").put("content", JSONArray().put(
                    JSONObject().put("type", "text").put("text", "TOP_SECRET_OFFLINE_DRAFT_999"),
                )),
            ))
            val saveOutcome = gw.saveNote(
                created.id,
                baseRevision = 1L,
                token = "tok",
                sequence = 1L,
                operationId = UUID.randomUUID().toString(),
                title = "Android Offline Edit",
                content = localOfflineDoc,
            )
            assertTrue("Expected QueuedOffline outcome", saveOutcome is SaveOutcome.QueuedOffline)
            assertTrue("Encrypted offline queue must exist", offlineFile.exists())
            assertFalse("Offline queue ciphertext must NEVER leak plaintext draft", offlineFile.readText().contains("TOP_SECRET_OFFLINE_DRAFT_999"))

            // Restart host with same Keystore CA (new ephemeral port) & update address
            val hostInfo2 = VaultorRust.startHostSealedWithKeystore(accessDir, wsDir.absolutePath, "127.0.0.1:0")
            handle = hostInfo2.getLong("handle")
            val url2 = "https://${hostInfo2.getString("address")}"
            val updatedProfile = gw.updateHostAddress(profile, url2, profileStore)
            profileStore.upsert(updatedProfile)

            // Sync hits revision conflict (base=1 vs server=2)
            val (synced1, conflicts1) = gw.syncPendingOperations(profileStore)
            assertEquals(0, synced1)
            assertEquals(1, conflicts1)
            val conflicted = offlineStore.listPending().single()
            assertEquals(PendingSyncOp.STATUS_CONFLICT_REVISION, conflicted.status)
            assertEquals(2L, conflicted.conflictRevision)

            // Resolve conflict via overwrite retry targeting server rev 2 -> succeeds cleanly
            offlineStore.prepareOverwriteRetry(conflicted.operationId, conflicted.conflictRevision!!)
            val (synced2, conflicts2) = gw.syncPendingOperations(profileStore)
            assertEquals(1, synced2)
            assertEquals(0, conflicts2)
            assertTrue("Offline queue must drain after resolution", offlineStore.listPending().isEmpty())

            gw.attachProfile(updatedProfile)
            gw.openWorkspace(hostedDesc.copy(hostUrl = url2))
            val finalRead = gw.readNote(created.id)
            assertEquals("Android Offline Edit", finalRead.title)
            assertEquals(3L, finalRead.revision)

            Log.i("VaultorA0", "A4-OFFLINE-SYNC PASS: sealed queue, conflict capture, overwrite resolve, finalRev=3")
        } finally {
            if (handle != 0L) VaultorRust.nativeHostStop(handle)
            offlineFile.delete()
            hostsFile.delete()
            sandbox.deleteRecursively()
        }
    }
}
