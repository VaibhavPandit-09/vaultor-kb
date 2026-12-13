package com.vaultor.next

import android.content.Context
import android.util.Log
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.vaultor.next.gateway.*
import com.vaultor.next.haptics.VaultorNextHaptics
import com.vaultor.next.legacy.LegacyResetManager
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import java.io.ByteArrayOutputStream
import java.io.File
import java.util.UUID
import java.util.zip.ZipInputStream

@RunWith(AndroidJUnit4::class)
class A1A2FunctionalTest {
    private val context: Context
        get() = InstrumentationRegistry.getInstrumentation().targetContext

    @Test
    fun a1_legacy_reset_consent_exports_and_preserves_next_workspaces() {
        val marker = File(context.noBackupFilesDir, "next_migration_v1.json")
        val legacyDir = File(context.filesDir, "VaultorCompanions").apply { mkdirs() }
        val legacyDb = File(legacyDir, "offline.sqlite").apply { writeText("alpha29") }
        val prefsDir = File(context.dataDir, "shared_prefs").apply { mkdirs() }
        val legacyPref = File(prefsDir, "RKStorage.xml").apply { writeText("<map/>") }
        val nextWs = File(context.filesDir, "workspaces/NextPreserve").apply { mkdirs() }
        val nextFile = File(nextWs, "sentinel.txt").apply { writeText("must-survive") }

        try {
            marker.delete()
            val detected = LegacyResetManager.inspect(context)
            assertFalse(detected.markerCompleted)
            assertTrue(detected.legacyArtifactsPresent)
            assertTrue(detected.foundItems.any { it.contains("VaultorCompanions") })

            val zipOut = ByteArrayOutputStream()
            LegacyResetManager.exportLegacySnapshot(context, zipOut)
            val entries = mutableListOf<String>()
            ZipInputStream(zipOut.toByteArray().inputStream()).use { zis ->
                var e = zis.nextEntry
                while (e != null) {
                    entries.add(e.name)
                    e = zis.nextEntry
                }
            }
            assertTrue("Expected manifest in legacy backup ZIP", "manifest.json" in entries)
            assertTrue("Expected legacy db in backup ZIP", entries.any { it.contains("VaultorCompanions") })

            val afterReset = LegacyResetManager.performConsentedFreshStart(context)
            assertTrue(afterReset.markerCompleted)
            assertFalse(afterReset.legacyArtifactsPresent)
            assertFalse(legacyDir.exists())
            assertFalse(legacyDb.exists())
            assertFalse(legacyPref.exists())
            assertTrue("Next workspace directory must survive legacy fresh start", nextFile.exists())
            assertEquals("must-survive", nextFile.readText())
            Log.i("VaultorA0", "A1-LEGACY PASS entries=${entries.size}")
        } finally {
            legacyDir.deleteRecursively()
            legacyPref.delete()
            nextWs.deleteRecursively()
            marker.delete()
        }
    }

    @Test
    fun a2_local_gateway_collections_tags_pins_trash_search_and_haptics() {
        val root = File(context.filesDir, "a2-test-${UUID.randomUUID()}").apply { mkdirs() }
        val gw = LocalWorkspaceGateway(root)
        try {
            val ws = gw.createLocalWorkspace("Research")
            val col = gw.createCollection("Android Architecture")
            val tag = gw.createTag("Kotlin", "#2563eb")
            val created = gw.createNote("Compose Tiptap Plan", col.id)

            val doc = JSONObject().put(
                "type",
                "doc",
            ).put(
                "content",
                JSONArray().put(
                    JSONObject().put("type", "paragraph").put(
                        "content",
                        JSONArray().put(
                            JSONObject().put("type", "text").put("text", "Zero Hermes resting memory")
                        ),
                    )
                ),
            )
            val saveRes = gw.saveNote(
                id = created.id,
                baseRevision = created.revision,
                token = UUID.randomUUID().toString(),
                sequence = 1L,
                operationId = UUID.randomUUID().toString(),
                title = "Compose Architecture Final",
                content = doc,
            )
            assertTrue(saveRes is SaveOutcome.Saved)
            val newRev = (saveRes as SaveOutcome.Saved).revision
            assertEquals(2L, newRev)

            gw.setPinned(created.id, newRev, true)
            gw.setTag(created.id, newRev, tag.id, true)

            assertEquals(1, gw.listNotes(ResourceFilter(view = LibraryView.Pinned)).size)
            assertEquals(1, gw.listNotes(ResourceFilter(collectionId = col.id)).size)
            assertEquals(1, gw.listNotes(ResourceFilter(tagId = tag.id)).size)
            assertEquals(1, gw.listNotes(ResourceFilter(query = "Hermes")).size)

            gw.setTrashed(created.id, newRev, true)
            assertEquals(0, gw.listNotes(ResourceFilter(view = LibraryView.All)).size)
            assertEquals(1, gw.listNotes(ResourceFilter(view = LibraryView.Trash)).size)

            gw.setTrashed(created.id, newRev, false)
            assertEquals(1, gw.listNotes(ResourceFilter(view = LibraryView.All)).size)

            // Semantic haptics boundary smoke check
            val haptics = VaultorNextHaptics(context)
            haptics.emit(null, VaultorNextHaptics.SemanticEvent.ACTION_COMPLETE)
            assertEquals("Research", ws.name)
            Log.i("VaultorA0", "A2-LOCAL PASS col=${col.id} tag=${tag.id}")
        } finally {
            gw.close()
            root.deleteRecursively()
        }
    }
}
