package com.vaultor.next

import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.hasScrollToIndexAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createEmptyComposeRule
import androidx.compose.ui.test.onAllNodesWithContentDescription
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performScrollToIndex
import androidx.compose.ui.test.performScrollToNode
import androidx.compose.ui.test.performTextReplacement
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.vaultor.next.ui.MainActivity
import org.junit.Assume.assumeTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class SyncedLibraryFixtureTest {
    @get:Rule val compose = createEmptyComposeRule()

    @Test
    fun offlineEditSurvivesRelaunchAndConflictsWithoutReplacingLocalMarkdown() {
        assumeTrue(BuildConfig.DEBUG && BuildConfig.SYNCED_LIBRARY_FIXTURE)
        val edit = "# Offline revision\n\nUnknown syntax: [[note]]\n"
        ActivityScenario.launch(MainActivity::class.java).use {
            openFromLibrary()
            waitFor("Cached Markdown")
            click("Simulate offline")
            waitFor("Offline")
            compose.onNodeWithTag("synced_fixture_markdown").performTextReplacement(edit)
            click("Save Markdown")
            waitFor("Saved on this device · Pending sync")
        }
        ActivityScenario.launch(MainActivity::class.java).use {
            openFromLibrary()
            waitFor("Saved on this device · Pending sync")
            waitFor(edit)
            waitFor("Offline")
            click("Simulate reconnect")
            waitFor("Online")
            click("Simulate remote edit")
            click("Sync sample")
            waitFor("Sync conflict · Remote note changed")
            waitFor("Cached remote Markdown")
            waitFor(edit)
            waitFor("Saved on this device · Pending sync")
        }
    }

    @Test
    fun firstRunGuidesRepositoryAccessAndResumesFromLibrary() {
        assumeTrue(BuildConfig.DEBUG && BuildConfig.SYNCED_LIBRARY_FIXTURE)
        ActivityScenario.launch(MainActivity::class.java).use {
            compose.waitUntil(10_000) {
                compose.onAllNodesWithContentDescription("Library options").fetchSemanticsNodes().size == 1
            }
            compose.onNodeWithContentDescription("Library options").performClick()
            waitFor("Synced Library")
            compose.onNodeWithText("Synced Library").performClick()
            click("Connect GitHub")
            waitFor("GitHub connected")
            click("Create private repository")
            waitFor("Return to Vaultor and load or refresh repositories.")
            click("Grant repository access")
            waitFor("Return to Vaultor and load or refresh repositories.")
            click("Load repositories")
            click("fixture-owner/private-notes · Private")
            click("Load locations")
            waitFor("fixture-account")
            println("Onboarding: verified location catalog")
            val library = compose.onNode(hasScrollToIndexAction())
            library.performScrollToNode(hasText("review"))
            library.performScrollToNode(hasText("main (default)"))
            click("main (default)")
            // Native location validation runs on an I/O dispatcher. Keep the header visible
            // while waiting for the result, even if the connection rows are replaced.
            library.performScrollToIndex(0)
            waitForOutcome(
                "All folders",
                "The selected location is no longer available.",
                "The local workspace changed. Reopen GitHub setup.",
                "Could not load locations for this connection.",
            )
            println("Onboarding: selected the default location")
            click("Refresh files")
            waitForOutcome(
                "Files refreshed",
                "Could not complete the request. Your saved edits remain on this device.",
                "Access changed. Your saved changes remain on this device.",
            )
            library.performScrollToNode(hasText("plan.md"))
            click("plan.md")
            waitFor("Back to files")
            waitFor("Available offline")
            println("Onboarding: refreshed and opened an offline file")
            compose.onAllNodesWithText("Sync now").fetchSemanticsNodes().also {
                org.junit.Assert.assertTrue(it.isEmpty())
            }
        }
    }

    private fun openFromLibrary() {
        compose.waitUntil(10_000) {
            compose.onAllNodesWithContentDescription("Library options").fetchSemanticsNodes().size == 1
        }
        compose.onNodeWithContentDescription("Library options").performClick()
        compose.onNodeWithText("Synced Library fixture").performClick()
    }

    private fun click(label: String) {
        compose.waitUntil(10_000) {
            compose.onAllNodesWithText(label).fetchSemanticsNodes().singleOrNull()
                ?.let { !it.config.contains(SemanticsProperties.Disabled) } == true
        }
        compose.onNodeWithText(label).performScrollTo().performClick()
    }

    private fun waitForOutcome(expected: String, vararg errors: String) {
        var visible: String? = null
        compose.waitUntil(10_000) {
            visible = (listOf(expected) + errors).firstOrNull {
                compose.onAllNodesWithText(it).fetchSemanticsNodes().isNotEmpty()
            }
            visible != null
        }
        org.junit.Assert.assertEquals("Native operation outcome", expected, visible)
    }

    private fun waitFor(label: String) {
        compose.waitUntil(10_000) { compose.onAllNodesWithText(label).fetchSemanticsNodes().isNotEmpty() }
    }
}
