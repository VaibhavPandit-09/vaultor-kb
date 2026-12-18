package com.vaultor.next

import android.graphics.Bitmap
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.graphics.toPixelMap
import androidx.compose.ui.test.assert
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.click
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createEmptyComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performScrollToNode
import androidx.compose.ui.test.performTextReplacement
import androidx.compose.ui.test.performTouchInput
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.vaultor.next.ui.MainActivity
import java.io.File
import kotlin.math.abs
import org.junit.Assert.assertTrue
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
            openSetup()
            click("Connect test account")
            click("Cancel test sign-in")
            waitFor("Sign-in cancelled.")
            click("Connect test account")
            click("Approve test account")
            assertReadableLabel("Apps/Vaultor")
            capture("destination")
            compose.onNodeWithText("Back to Library").performTouchInput { click() }
            openSetup()
            click("Open library")
            click("Journal/")
            click("From another tool.md")
            waitFor("Available offline")
            assertReadableLabel("Journal/From another tool.md")
            compose.onNodeWithTag("cloud-markdown").assert(hasText("An external tool wrote this Markdown file.", substring = true))
            capture("external-file")
            compose.onNodeWithTag("cloud-markdown").performTextReplacement("# Saved in the Android fixture")
            click("Save locally")
            waitFor("Saved locally. Changes waiting to sync.")
            click("Back to files")
            click("Work offline")
        }
        ActivityScenario.launch(MainActivity::class.java).use {
            openSetup()
            click("Open saved library")
            click("Reconnect test account")
            click("Return with a different account")
            waitFor("This is a different account. Connect the original account to refresh this library.")
            compose.onNodeWithTag("cloud-search").performTextReplacement("Saved in the Android fixture")
            click("Search")
            val searchHit = "Journal/From another tool.md"
            clickInCloudLibrary(searchHit)
            waitFor("Saved locally. Changes waiting to sync.")
            compose.onNodeWithTag("cloud-markdown").assert(hasText("# Saved in the Android fixture"))
            capture("offline-restored")
            click("Back to files")
            clickInCloudLibrary("Reconnect test account")
            clickInCloudLibrary("Approve test account")
            showCloudLabel("Test account connected")
            clickInCloudLibrary("Refresh files")
            showCloudLabel("Files refreshed.")
        }
    }

    private fun openSetup() {
        compose.waitUntil(20_000) {
            runCatching { compose.onNodeWithContentDescription("Library options").fetchSemanticsNode() }.isSuccess
        }
        compose.onNodeWithContentDescription("Library options").performClick()
        waitFor("Synced Library")
        compose.onNodeWithText("Synced Library").performClick()
        click("OneDrive")
        click("Continue")
    }

    private fun click(label: String) {
        waitFor(label)
        compose.onNodeWithText(label).performScrollTo().performClick()
    }

    private fun clickInCloudLibrary(label: String) {
        showCloudLabel(label)
        compose.onNodeWithText(label).performClick()
    }

    private fun showCloudLabel(label: String) {
        compose.waitUntil(20_000) {
            runCatching {
                compose.onNodeWithTag("cloud-library-scroll").performScrollToNode(hasText(label))
            }.isSuccess
        }
    }

    private fun waitFor(label: String) {
        compose.waitUntil(20_000) { compose.onAllNodesWithText(label).fetchSemanticsNodes().isNotEmpty() }
    }

    private fun assertReadableLabel(label: String) {
        val pixels = compose.onNodeWithText(label).captureToImage().toPixelMap()
        val background = pixels[0, 0].luminance()
        val contrastingInk = (0 until pixels.height).any { y ->
            (0 until pixels.width).any { x -> abs(pixels[x, y].luminance() - background) >= 0.35f }
        }
        assertTrue("Visible text should contrast with its background: " + label, contrastingInk)
    }

    private fun capture(name: String) {
        // PixelCopy waits for the Compose content to draw before the full display is captured.
        compose.onRoot().captureToImage()
        val instrument = InstrumentationRegistry.getInstrumentation()
        val folder = File(instrument.targetContext.filesDir, "cloud-captures").apply { mkdirs() }
        val image = requireNotNull(instrument.uiAutomation.takeScreenshot())
        File(folder, "$name.png").outputStream().use { image.compress(Bitmap.CompressFormat.PNG, 100, it) }
        image.recycle()
    }
}
