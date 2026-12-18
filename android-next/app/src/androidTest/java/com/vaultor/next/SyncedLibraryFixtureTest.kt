package com.vaultor.next

import android.content.Context
import android.graphics.Bitmap
import android.net.ConnectivityManager
import android.os.ParcelFileDescriptor
import android.view.WindowInsets
import android.view.View
import android.view.ViewGroup
import android.webkit.WebView
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.io.File
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.lifecycle.Lifecycle
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.click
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
import androidx.compose.ui.test.performTouchInput
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.vaultor.next.ui.theme.ThemeMode
import com.vaultor.next.ui.theme.VaultorPreferences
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
        val prefs = VaultorPreferences(InstrumentationRegistry.getInstrumentation().targetContext)
        val priorTheme = prefs.themeMode
        var stage = "open Library"
        try {
            prefs.themeMode = ThemeMode.OLED
            ActivityScenario.launch(MainActivity::class.java).use { scenario ->
                try {
                    compose.waitUntil(10_000) {
                        compose.onAllNodesWithContentDescription("Library options").fetchSemanticsNodes().size == 1
                    }
                    compose.onNodeWithText("Synced Library").performClick()
                    waitFor("Back to Library")
                    var topInset = 0
                    scenario.onActivity {
                        topInset = it.window.decorView.rootWindowInsets?.getInsets(WindowInsets.Type.statusBars())?.top ?: 0
                    }
                    val backTop = compose.onNodeWithText("Back to Library").fetchSemanticsNode().boundsInWindow.top
                    org.junit.Assert.assertTrue("Back action is below the status bar", topInset > 0 && backTop >= topInset)
                    stage = "Back touch at the cutout"
                    compose.onNodeWithText("Back to Library").performTouchInput { click() }
                    compose.waitUntil(10_000) {
                        compose.onAllNodesWithContentDescription("Library options").fetchSemanticsNodes().size == 1
                    }
                    compose.onNodeWithText("Synced Library").performClick()
                    stage = "device approval"
                    println("Onboarding: tapped Back below the inset and reopened setup")
                    click("Connect GitHub")
                    waitFor("Copy code & open GitHub")
                    capture("approval-oled")
                    println("Onboarding: approval screen captured")
                    click("Copy code & open GitHub")
                    waitFor("Code copied. Paste it on GitHub to continue.")
                    stage = "repository consent"
                    println("Onboarding: copy action acknowledged")
                    waitFor("Choose a repository on GitHub")
                    val library = compose.onNode(hasScrollToIndexAction())
                    library.performScrollToNode(hasText("Choose a repository on GitHub"))
                    click("Choose a repository on GitHub")
                    scenario.moveToState(Lifecycle.State.STARTED)
                    scenario.moveToState(Lifecycle.State.RESUMED)
                    waitFor("Choose a repository for your library")
                    capture("picker-oled")
                    stage = "empty private library"
                    println("Onboarding: repository choices returned and captured")
                    library.performScrollToNode(hasText("fixture-owner/public-notes · Public"))
                    library.performScrollToNode(hasText("fixture-owner/empty-library · Private"))
                    click("fixture-owner/empty-library · Private")
                    library.performScrollToNode(hasText("Use repository"))
                    click("Use repository")
                    library.performScrollToIndex(0)
                    waitFor("Prepare library")
                    click("Prepare library")
                    waitForOutcome("Ready to connect",
                        "Could not prepare the library on GitHub. Check locations again before retrying.")
                    println("Onboarding: prepared an empty private repository with one create-only request")
                    stage = "replace selection and open library"
                    click("Connection settings")
                    click("Check access again")
                    library.performScrollToNode(hasText("fixture-owner/private-notes · Private"))
                    click("fixture-owner/private-notes · Private")
                    library.performScrollToNode(hasText("Use repository"))
                    click("Use repository")
                    library.performScrollToIndex(0)
                    click("Hide connection settings")
                    waitForOutcome("Ready to connect", "Could not load locations for this connection.")
                    capture("destination-oled")
                    click("Change sync location")
                    library.performScrollToNode(hasText("review"))
                    click("review")
                    library.performScrollToIndex(0)
                    click("Change sync location")
                    library.performScrollToNode(hasText("main (default)"))
                    click("main (default)")
                    library.performScrollToIndex(0)
                    click("Open library")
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
                    waitForOutcome(
                        "Files refreshed",
                        "Could not complete the request. Your saved edits remain on this device.",
                        "Access changed. Your saved changes remain on this device.",
                    )
                    stage = "nested Markdown through normal editor"
                    library.performScrollToNode(hasText("Journal/"))
                    click("Journal/")
                    library.performScrollToNode(hasText("Nested/"))
                    click("Nested/")
                    library.performScrollToNode(hasText("field-notes.md"))
                    click("field-notes.md")
                    waitFor("Journal/Nested/field-notes.md")
                    compose.onNodeWithText("Sync now").assertIsNotEnabled()
                    waitForEditor(scenario, "External")
                    compose.onNodeWithContentDescription("Bold").assertExists()
                    compose.onNodeWithContentDescription("Underline").assertDoesNotExist()
                    compose.onNodeWithContentDescription("Choose Highlight color").assertDoesNotExist()
                    capture("synced-editor-oled")
                    stage = "focus the loaded Markdown WebView"
                    focusBodyForKeyboard(scenario)
                    stage = "type into the synced Markdown body"
                    // Use Chromium's editable input path on the focused real WebView.
                    // Hosted raw hardware-key injection can be dropped during an IME transition.
                    val inserted = editorJs(scenario, "document.execCommand('insertText', false, ' local fixture ')")
                    check(inserted == "true") { "Focused note editor refused text insertion" }
                    waitForEditor(scenario, "local fixture")
                    stage = "acknowledge the protected local edit"
                    waitFor("Changes waiting to sync")
                    stage = "cached reopen after activity restart with emulator networking off"
                    shell("cmd connectivity airplane-mode enable")
                    shell("svc wifi disable")
                    waitForNetwork(available = false)
                    prefs.themeMode = ThemeMode.Light
                    scenario.recreate()
                    waitFor("Synced Library")
                    // This primary Library entry is outside the scrollable file list.
                    compose.onNodeWithText("Synced Library").performTouchInput { click() }
                    waitFor("Search files offline")
                    val reopenedLibrary = compose.onNode(hasScrollToIndexAction())
                    reopenedLibrary.performScrollToNode(hasText("Journal/"))
                    click("Journal/")
                    reopenedLibrary.performScrollToNode(hasText("Nested/"))
                    click("Nested/")
                    reopenedLibrary.performScrollToNode(hasText("field-notes.md"))
                    click("field-notes.md")
                    waitForEditor(scenario, "local fixture")
                    waitFor("Changes waiting to sync")
                    capture("synced-editor-light-offline")
                    shell("cmd connectivity airplane-mode disable")
                    shell("svc wifi enable")
                    waitForNetwork(available = true)
                    stage = "explicit sync from the reopened note"
                    compose.waitUntil(10_000) {
                        compose.onAllNodesWithText("Sync now").fetchSemanticsNodes().singleOrNull()
                            ?.let { !it.config.contains(SemanticsProperties.Disabled) } == true
                    }
                    compose.onNodeWithText("Sync now").performTouchInput { click() }
                    compose.waitUntil(12_000) {
                        compose.onAllNodesWithText("Changes waiting to sync").fetchSemanticsNodes().isEmpty()
                    }
                    println("Synced file: opened nested Markdown in Tiptap, edited locally, reopened, then explicitly synced")
                } catch (failure: Throwable) {
                    throw AssertionError("Synced Library qualification reached: $stage", failure)
                }
            }
        } finally {
            shell("cmd connectivity airplane-mode disable")
            shell("svc wifi enable")
            prefs.themeMode = priorTheme
        }
    }

    private fun shell(command: String) {
        val output = InstrumentationRegistry.getInstrumentation().uiAutomation.executeShellCommand(command)
        ParcelFileDescriptor.AutoCloseInputStream(output).use { it.readBytes() }
    }

    private fun waitForNetwork(available: Boolean) {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val manager = context.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
        compose.waitUntil(20_000) { (manager.activeNetwork != null) == available }
    }

    private fun findWebView(view: View): WebView? {
        if (view is WebView) return view
        if (view is ViewGroup) for (index in 0 until view.childCount) {
            findWebView(view.getChildAt(index))?.let { return it }
        }
        return null
    }

    private fun editorJs(scenario: ActivityScenario<MainActivity>, code: String): String? {
        val done = CountDownLatch(1)
        var value: String? = null
        scenario.onActivity { activity ->
            val editor = findWebView(activity.window.decorView)
            if (editor == null) done.countDown()
            else editor.evaluateJavascript(code) { value = it; done.countDown() }
        }
        check(done.await(5, TimeUnit.SECONDS)) { "Timed out reading normal note WebView" }
        return value
    }

    private fun focusBodyForKeyboard(scenario: ActivityScenario<MainActivity>) {
        scenario.onActivity { activity ->
            val webView = requireNotNull(findWebView(activity.window.decorView))
            webView.isFocusableInTouchMode = true
            check(webView.requestFocusFromTouch()) { "Android could not focus the note WebView" }
        }
        val selection = editorJs(scenario,
            "window.VaultorEditor.setTextSelection(16,16) && window.VaultorEditor.focus()")
        check(selection == "true") { "The note editor declined the focus or caret request" }
        compose.waitUntil(5_000) {
            editorJs(scenario, """
                (() => {
                  const editor = document.querySelector('.ProseMirror');
                  return document.activeElement === editor && editor.isContentEditable
                    && editor.dataset.noteLoaded === 'true'
                    && Boolean(document.getSelection()?.isCollapsed);
                })()
            """.trimIndent()) == "true"
        }
        scenario.onActivity { activity ->
            val webView = requireNotNull(findWebView(activity.window.decorView))
            check(webView.hasFocus()) { "The note DOM has focus but its Android WebView does not" }
            check(webView.onCreateInputConnection(android.view.inputmethod.EditorInfo()) != null) {
                "The focused note WebView has no Android keyboard input connection"
            }
        }
        println("Synced file: Android view, editable DOM and keyboard connection verified before typing")
    }

    private fun waitForEditor(scenario: ActivityScenario<MainActivity>, expected: String) {
        compose.waitUntil(12_000) {
            editorJs(scenario, "document.querySelector('.ProseMirror')?.textContent")?.contains(expected) == true
        }
    }

    private fun capture(name: String) {
        compose.waitForIdle()
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val directory = File(instrumentation.targetContext.filesDir, "onboarding-captures").apply { mkdirs() }
        val image = requireNotNull(instrumentation.uiAutomation.takeScreenshot())
        File(directory, "$name.png").outputStream().use { image.compress(Bitmap.CompressFormat.PNG, 100, it) }
        image.recycle()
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
