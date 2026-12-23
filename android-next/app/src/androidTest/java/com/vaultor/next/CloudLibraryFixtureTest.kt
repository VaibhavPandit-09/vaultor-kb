package com.vaultor.next

import android.content.Intent
import android.graphics.Bitmap
import android.os.SystemClock
import android.view.View
import android.view.ViewGroup
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createEmptyComposeRule
import androidx.compose.ui.test.onAllNodesWithContentDescription
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollToNode
import android.webkit.WebView
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.By
import androidx.test.uiautomator.UiDevice
import androidx.test.uiautomator.UiObject2
import com.vaultor.next.ui.MainActivity
import com.vaultor.next.ui.theme.ThemeMode
import com.vaultor.next.ui.theme.VaultorPreferences
import java.io.File
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import org.junit.Assume.assumeTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class CloudLibraryFixtureTest {
    @get:Rule val compose = createEmptyComposeRule()
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val device = UiDevice.getInstance(instrumentation)

    @Test
    fun reconnectAndRestoreExternalMarkdown() {
        assumeTrue(BuildConfig.DEBUG && BuildConfig.CLOUD_PROVIDER_FIXTURE)
        val prefs = VaultorPreferences(instrumentation.targetContext)
        val priorTheme = prefs.themeMode
        try {
            prefs.themeMode = ThemeMode.OLED
            for ((provider, prefix) in listOf("OneDrive" to "onedrive", "Google Drive" to "drive")) {
                prefs.themeMode = if (prefix == "onedrive") ThemeMode.Light else ThemeMode.OLED
                qualify(provider, prefix)
            }
        } finally {
            prefs.themeMode = priorTheme
        }
    }

    @Test
    fun openCachedNoteAtLargerFontSize() {
        assumeTrue(BuildConfig.DEBUG && BuildConfig.CLOUD_PROVIDER_FIXTURE)
        launch().use { scenario ->
            scenario.onActivity { check(it.resources.configuration.fontScale >= 1.4f) }
            enterReadyCloudLibrary("Google Drive")
            clickCloudControl("Open saved library")
            clickCloudControl("Journal/")
            showCloudLabel("Reconnect account")
            compose.onNodeWithText("Reconnect account").assertIsDisplayed()
            openEditorWithPointer(scenario, "local hosted edit", "drive-large-text")
            waitForLocalSave()
            capture("drive-large-text-editor")
        }
    }

    @Test
    fun opensConfiguredNativeProvidersWithoutTheFixtureIntent() {
        check(BuildConfig.DEBUG && BuildConfig.CLOUD_NATIVE_AUTH &&
            BuildConfig.ONEDRIVE_QUALIFICATION_CLIENT.isNotEmpty())
        for ((provider, signIn) in listOf(
            "OneDrive" to "Sign in with Microsoft",
            "Google Drive" to "Connect Google Drive",
        )) {
            var stage = "open the setup choice"
            try {
                launch(injected = false).use { scenario ->
                    enterReadyCloudLibrary(provider)
                    stage = "show native sign-in"
                    compose.waitUntil(20_000) { device.hasObject(By.text(signIn)) }
                    check(!device.hasObject(By.text("Connect test account")))
                    stage = "return to setup without authorization"
                    if (provider == "OneDrive") {
                        tap("Back to Library")
                    } else {
                        check(device.pressBack())
                    }
                    try {
                        compose.waitUntil(20_000) { scenario.state == androidx.lifecycle.Lifecycle.State.RESUMED }
                        showCloudLabel("Choose where to sync")
                        showCloudLabel("Continue")
                    } catch (failure: Throwable) {
                        val visible = listOf(signIn, "Back to Library", "Choose where to sync", "Continue")
                            .filter { device.hasObject(By.text(it)) }
                        val library = device.hasObject(By.desc("Library options"))
                        throw AssertionError("Main activity ${scenario.state}; visible labels $visible; Library options $library", failure)
                    }
                }
            } catch (failure: Throwable) {
                throw AssertionError("$provider could not $stage", failure)
            }
        }
    }

    private fun launch(injected: Boolean = true): ActivityScenario<MainActivity> {
        val intent = Intent(instrumentation.targetContext, MainActivity::class.java)
            .putExtra("vaultor.cloud.qualification", injected)
        return ActivityScenario.launch(intent)
    }

    @Test
    fun preserveAuthorizedEmptyFoldersAfterRestart() {
        assumeTrue(BuildConfig.DEBUG && BuildConfig.CLOUD_PROVIDER_FIXTURE)
        val prefs = VaultorPreferences(instrumentation.targetContext)
        val priorTheme = prefs.themeMode
        try {
            prefs.themeMode = ThemeMode.OLED
            for ((provider, prefix) in listOf("OneDrive" to "onedrive", "Google Drive" to "drive")) {
                try {
                    launch().use {
                        enterReadyCloudLibrary(provider)
                        clickCloudControl("Connect test account")
                        clickCloudControl("Approve test account")
                        clickCloudControl("Open library")
                        emptyFolders(prefix, true)
                        clickCloudControl("Work offline")
                        showCloudLabel("Offline. Saved files are available.")
                    }
                    launch().use {
                        enterReadyCloudLibrary(provider)
                        clickCloudControl("Open saved library")
                        emptyFolders(prefix, false)
                    }
                } catch (failure: Throwable) {
                    throw AssertionError("$provider cached folders could not be qualified", failure)
                }
            }
        } finally {
            prefs.themeMode = priorTheme
        }
    }


    private fun enterReadyCloudLibrary(provider: String) {
        // Setup and browsing have distinct Library entries. Wait for the local
        // workspace before opening the setup action in the overflow.
        compose.waitUntil(25_000) {
            runCatching { compose.onNodeWithContentDescription("New note").fetchSemanticsNode() }.isSuccess
        }
        compose.onNodeWithContentDescription("Library options").performClick()
        compose.onNodeWithText("Synced Library setup").performClick()
        clickCloudControl(provider)
        clickCloudControl("Continue")
    }

    private fun emptyFolders(prefix: String, simulateFailure: Boolean) {
        clickCloudControl("Journal/")
        showCloudLabel("Journal")
        for ((folder, captureName) in listOf("Nested empty" to "empty", "Unsupported only" to "unsupported")) {
            clickCloudControl("$folder/")
            showCloudLabel("Journal/$folder")
            showCloudLabel("No supported files in this folder.")
            if (simulateFailure && captureName == "empty") {
                clickCloudControl("Simulate partial refresh")
                showCloudLabel("Could not refresh the online library. Saved files and local edits are still available.")
                showCloudLabel("Journal/Nested empty")
            }
            if (!simulateFailure) capture("$prefix-$captureName")
            clickCloudControl("Parent folder")
            showCloudLabel("Journal")
            check(compose.onAllNodesWithText("Partial result/").fetchSemanticsNodes().isEmpty())
        }
        clickCloudControl("Parent folder")
        showCloudLabel("Journal/")
    }

    private fun clickCloudControl(label: String) {
        showCloudLabel(label)
        compose.onNodeWithText(label).performClick()
    }

    private fun showCloudLabel(label: String) {
        compose.waitUntil(20_000) {
            runCatching { compose.onNodeWithText(label).assertIsDisplayed() }.isSuccess ||
                runCatching {
                    compose.onNodeWithTag("cloud-library-scroll").performScrollToNode(hasText(label))
                    compose.onNodeWithText(label).assertIsDisplayed()
                }.isSuccess
        }
    }

    private fun qualify(provider: String, prefix: String) {
        var stage = "open the normal Library options"
        try {
            launch().use { scenario ->
                enterReadyCloudLibrary(provider)
                stage = "cancel and return to the same destination chooser"
                clickCloudControl("Connect test account")
                clickCloudControl("Cancel test sign-in")
                showCloudLabel("Sign-in cancelled.")
                clickCloudControl("Connect test account")
                clickCloudControl("Approve test account")
                showCloudLabel("Library destination")
                capture("$prefix-destination")
                clickCloudControl("Open library")
                stage = "open the nested Markdown in the regular editor"
                tap("Journal/", scroll = true)
                openEditorWithPointer(scenario, "An external tool wrote this Markdown file.", "$prefix-first-open")
                capture("$prefix-editor")
                scenario.onActivity { activity ->
                    val editor = requireNotNull(findEditor(activity.window.decorView))
                    editor.isFocusableInTouchMode = true
                    check(editor.requestFocusFromTouch())
                }
                check(editorJs(scenario, "window.VaultorEditor.setTextSelection(16,16) && window.VaultorEditor.focus()") == "true")
                stage = "save in the regular editor"
                check(editorJs(scenario, "document.execCommand('insertText', false, ' local hosted edit ')") == "true")
                waitForEditor(scenario, "local hosted edit")
                waitForLocalSave()
                check(!device.hasObject(By.text("Sync now")))
                tap("Back", description = true)
                clickCloudControl("Work offline")
                showCloudLabel("Offline. Saved files are available.")
            }
            launch().use { scenario ->
                stage = "reopen the Library and cached edit without sign-in"
                enterReadyCloudLibrary(provider)
                clickCloudControl("Open saved library")
                clickCloudControl("Journal/")
                clickCloudControl("Simulate session expiry")
                showCloudLabel("Session expired. Saved files and local edits are still available.")
                showCloudLabel("Reconnect account")
                check(compose.onAllNodesWithText("Reconnect account").fetchSemanticsNodes().size == 1)
                capture("$prefix-expired")
                stage = "remain in Journal after cancelling or returning with another account"
                clickCloudControl("Reconnect account")
                clickCloudControl("Cancel test sign-in")
                showCloudLabel("Sign-in cancelled.")
                check(compose.onAllNodesWithText("Reconnect account").fetchSemanticsNodes().size == 1)
                capture("$prefix-cancelled")
                showCloudLabel("From another tool.md")
                clickCloudControl("Reconnect account")
                clickCloudControl("Return with a different account")
                showCloudLabel("This is a different account. Connect the original account to refresh this library.")
                check(compose.onAllNodesWithText("Reconnect account").fetchSemanticsNodes().size == 1)
                showCloudLabel("From another tool.md")
                stage = "reconnect original account to same folder and reopen the pending edit"
                clickCloudControl("Reconnect account")
                showCloudLabel("Test account approval")
                capture("$prefix-resume")
                clickCloudControl("Approve test account")
                compose.waitUntil(12_000) {
                    compose.onAllNodesWithText("Test account connected").fetchSemanticsNodes().isNotEmpty()
                }
                scenario.onActivity { check(it.resources.configuration.fontScale == 1f) }
                check(compose.onAllNodesWithText("Files refreshed.").fetchSemanticsNodes().isEmpty())
                capture("$prefix-reconnected")
                openEditorWithPointer(scenario, "local hosted edit", "$prefix-return-open", scroll = false)
                waitForLocalSave()
                check(!device.hasObject(By.text("Sync now")))
                capture("$prefix-offline")
            }
            println("$provider: original folder retained on cancel, wrong account and reconnect; pending edit reopened in the regular editor")
        } catch (failure: Throwable) {
            runCatching { capture("$prefix-failure") }
            throw AssertionError("$provider qualification stage: $stage", failure)
        }
    }

    private fun openEditorWithPointer(scenario: ActivityScenario<MainActivity>, expected: String, label: String, scroll: Boolean = true) {
        try {
            if (scroll) showCloudLabel("From another tool.md")
            val target = compose.onNodeWithText("From another tool.md").assertIsDisplayed()
            val row = target.fetchSemanticsNode()
            if (!scroll) {
                val viewport = compose.onNodeWithTag("cloud-library-scroll").fetchSemanticsNode().boundsInWindow
                check(row.boundsInWindow.top >= viewport.top && row.boundsInWindow.bottom <= viewport.bottom) {
                    "The note row was clipped just after reconnect: row=${row.boundsInWindow} viewport=$viewport"
                }
                scenario.onActivity {
                    val minimum = 48 * it.resources.displayMetrics.density
                    check(row.boundsInWindow.height >= minimum - 1f) {
                        "Visible note row is shorter than 48 dp: row=${row.boundsInWindow} density=${it.resources.displayMetrics.density}"
                    }
                }
            }
            val accessibility = node("From another tool.md")
            val visible = accessibility.visibleBounds
            val center = accessibility.visibleCenter
            println("$label compose=${row.boundsInWindow} visible=$visible center=$center enabled=${accessibility.isEnabled} clickable=${accessibility.isClickable}")
            capture("$label-target")
            check(visible.contains(center.x, center.y) && accessibility.isEnabled)
            check(device.click(center.x, center.y)) { "Could not send input to file row" }
            // The Compose rule owns the frame clock. A native pointer tap may complete
            // the JNI request before the rule has advanced the screen swap.
            compose.waitUntil(12_000) {
                compose.onAllNodesWithContentDescription("Bold").fetchSemanticsNodes().isNotEmpty()
            }
            waitForEditor(scenario, expected)
            println("Regular Markdown editor opened from its file row")
        } catch (failure: Throwable) {
            capture("$label-failed")
            val displayed = listOf("Journal/", "Journal", "From another tool.md", "Journal/From another tool.md",
                "Synced Library", "Working…", "Wait for the current library operation.",
                "The file is unavailable offline.", "Unable to open file.").filter { device.hasObject(By.text(it)) }
            val editor = runCatching { editorJs(scenario, "!!document.querySelector('.ProseMirror')") }.getOrNull()
            throw AssertionError("Pointer open did not reach the regular editor. Visible labels: $displayed, editor document: $editor", failure)
        }
    }

    private fun tap(text: String, scroll: Boolean = false, description: Boolean = false) {
        node(text, scroll, description)
        device.waitForIdle(1_000)
        val control = node(text, scroll, description)
        check(control.isEnabled) { "$text is disabled" }
        val center = control.visibleCenter
        check(device.click(center.x, center.y)) { "Could not tap $text" }
    }

    private fun node(text: String, scroll: Boolean = false, description: Boolean = false): UiObject2 {
        val stop = SystemClock.uptimeMillis() + 12_000
        var attempt = 0
        do {
            device.findObject(if (description) By.desc(text) else By.text(text))?.let { return it }
            if (scroll && attempt > 1) {
                val x = device.displayWidth / 2
                val high = device.displayHeight * 3 / 10
                val low = device.displayHeight * 7 / 10
                if (attempt % 10 < 7) device.swipe(x, low, x, high, 14)
                else device.swipe(x, high, x, low, 14)
            }
            attempt++
            Thread.sleep(150)
        } while (SystemClock.uptimeMillis() < stop)
        error("Timed out looking for $text")
    }

    private fun waitForLocalSave() = compose.waitUntil(12_000) {
        compose.onAllNodesWithText("Saved locally. Sync is unavailable.").fetchSemanticsNodes().isNotEmpty()
    }

    private fun waitForEditor(scenario: ActivityScenario<MainActivity>, expected: String) =
        until("editor text") {
            compose.waitForIdle()
            editorJs(scenario, "document.querySelector('.ProseMirror')?.textContent")?.contains(expected) == true
        }

    private fun editorJs(scenario: ActivityScenario<MainActivity>, script: String): String? {
        val finished = CountDownLatch(1)
        var result: String? = null
        scenario.onActivity { activity ->
            val editor = findEditor(activity.window.decorView)
            if (editor == null) finished.countDown()
            else editor.evaluateJavascript(script) { result = it; finished.countDown() }
        }
        check(finished.await(4, TimeUnit.SECONDS)) { "Timed out reading the standard note WebView" }
        return result
    }

    private fun findEditor(view: View): WebView? {
        if (view is WebView) return view
        if (view is ViewGroup) for (index in 0 until view.childCount) {
            findEditor(view.getChildAt(index))?.let { return it }
        }
        return null
    }

    private fun until(expected: String, timeout: Long = 12_000, condition: () -> Boolean) {
        val stop = SystemClock.uptimeMillis() + timeout
        do {
            if (condition()) return
            Thread.sleep(150)
        } while (SystemClock.uptimeMillis() < stop)
        error("Timed out waiting for $expected")
    }

    private fun capture(name: String) {
        val directory = File(instrumentation.targetContext.filesDir, "cloud-captures").apply { mkdirs() }
        val image = requireNotNull(instrumentation.uiAutomation.takeScreenshot())
        File(directory, "$name.png").outputStream().use { image.compress(Bitmap.CompressFormat.PNG, 100, it) }
        image.recycle()
    }
}
