package com.vaultor.next

import android.graphics.Bitmap
import androidx.compose.ui.test.assert
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createEmptyComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextReplacement
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.vaultor.next.ui.MainActivity
import java.io.File
import org.junit.Assume.assumeTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class CloudLibraryFixtureTest {
    @get:Rule val compose = createEmptyComposeRule()

    @Test fun openSaveAndRestoreExternalMarkdown() {
        assumeTrue(BuildConfig.DEBUG && BuildConfig.CLOUD_PROVIDER_FIXTURE)
        ActivityScenario.launch(MainActivity::class.java).use {
            openDestination()
            capture("destination")
            click("Open library")
            click("Journal/")
            click("From another tool.md")
            waitFor("Available offline")
            capture("external-file")
            compose.onNodeWithTag("cloud-markdown").performTextReplacement("# Saved in the Android fixture")
            click("Save locally")
            waitFor("Saved locally. Changes waiting to sync.")
        }
        ActivityScenario.launch(MainActivity::class.java).use {
            openDestination()
            click("Open library")
            compose.onNodeWithTag("cloud-search").performTextReplacement("Saved in the Android fixture")
            click("Search")
            click("Journal/From another tool.md")
            waitFor("Saved locally. Changes waiting to sync.")
            compose.onNodeWithTag("cloud-markdown").assert(hasText("# Saved in the Android fixture"))
            capture("offline-restored")
        }
    }

    private fun openDestination() {
        compose.waitUntil(20_000) {
            runCatching { compose.onNodeWithContentDescription("Library options").fetchSemanticsNode() }.isSuccess
        }
        compose.onNodeWithContentDescription("Library options").performClick()
        waitFor("Synced Library")
        compose.onNodeWithText("Synced Library").performClick()
        click("OneDrive")
        click("Continue")
        waitFor("Apps/Vaultor")
    }

    private fun click(label: String) {
        waitFor(label)
        compose.onNodeWithText(label).performScrollTo().performClick()
    }

    private fun waitFor(label: String) {
        compose.waitUntil(20_000) { compose.onAllNodesWithText(label).fetchSemanticsNodes().isNotEmpty() }
    }

    private fun capture(name: String) {
        compose.waitForIdle()
        val instrument = InstrumentationRegistry.getInstrumentation()
        val folder = File(instrument.targetContext.filesDir, "cloud-captures").apply { mkdirs() }
        val image = requireNotNull(instrument.uiAutomation.takeScreenshot())
        File(folder, "$name.png").outputStream().use { image.compress(Bitmap.CompressFormat.PNG, 100, it) }
        image.recycle()
    }
}
