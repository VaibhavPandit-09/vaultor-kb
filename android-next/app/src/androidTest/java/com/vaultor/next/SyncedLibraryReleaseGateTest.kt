package com.vaultor.next

import android.content.pm.ApplicationInfo
import androidx.compose.ui.test.junit4.createEmptyComposeRule
import androidx.compose.ui.test.onAllNodesWithContentDescription
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.performClick
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.vaultor.next.nativebridge.VaultorRust
import com.vaultor.next.ui.MainActivity
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.util.UUID

@RunWith(AndroidJUnit4::class)
class SyncedLibraryReleaseGateTest {
    @get:Rule val compose = createEmptyComposeRule()

    @Test
    fun ordinaryReleaseWithNoDeploymentPinsHidesAndRefusesGitHubSetup() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        assertEquals("com.vaultor.app.next", context.packageName)
        assertFalse((context.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE) != 0)
        assertFalse(BuildConfig.DEBUG)
        assertFalse(BuildConfig.SYNCED_LIBRARY_FIXTURE)
        assertFalse(VaultorRust.nativeGitHubSetupAvailable())

        val root = File(context.cacheDir, "synced-release-gate-${UUID.randomUUID()}").apply {
            check(mkdir())
        }
        val lease = VaultorRust.unwrapOk(VaultorRust.nativeOpenWorkspace(root.absolutePath))
            .getJSONObject("ok").getLong("handle")
        try {
            val database = File(root, "should-not-be-created.sqlite")
            // The deployment guard must refuse before asking a transport or credential store for anything.
            val rejection = JSONObject(VaultorRust.nativeGitHubSetup(
                lease, """{"op":"connect"}""", database.absolutePath, Any(), Any(),
            ))
            assertEquals("GitHub setup is unavailable in this build.", rejection.getString("error"))
            assertFalse(database.exists())
        } finally {
            VaultorRust.nativeCloseWorkspace(lease)
        }

        ActivityScenario.launch(MainActivity::class.java).use {
            compose.waitUntil(30_000) {
                compose.onAllNodesWithContentDescription("Library options").fetchSemanticsNodes().size == 1
            }
            compose.onNodeWithContentDescription("Library options").performClick()
            compose.waitUntil(10_000) {
                compose.onAllNodesWithText("Linked Markdown files").fetchSemanticsNodes().size == 1
            }
            assertTrue(compose.onAllNodesWithText("GitHub Synced Library").fetchSemanticsNodes().isEmpty())
            assertTrue(compose.onAllNodesWithText("Synced Library fixture").fetchSemanticsNodes().isEmpty())
        }
    }
}
