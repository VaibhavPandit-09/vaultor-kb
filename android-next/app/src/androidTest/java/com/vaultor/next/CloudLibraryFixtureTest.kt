package com.vaultor.next

import android.content.Intent
import android.graphics.Bitmap
import android.os.SystemClock
import android.view.View
import android.view.ViewGroup
import android.view.accessibility.AccessibilityNodeInfo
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
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class CloudLibraryFixtureTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val device = UiDevice.getInstance(instrumentation)

    @Test
    fun openSaveAndRestoreExternalMarkdown() {
        assumeTrue(BuildConfig.DEBUG && BuildConfig.CLOUD_PROVIDER_FIXTURE)
        val prefs = VaultorPreferences(instrumentation.targetContext)
        val priorTheme = prefs.themeMode
        try {
            prefs.themeMode = ThemeMode.OLED
            for ((provider, prefix) in listOf("OneDrive" to "onedrive", "Google Drive" to "drive")) {
                qualify(provider, prefix)
            }
        } finally {
            prefs.themeMode = priorTheme
        }
    }

    private fun launch(): ActivityScenario<MainActivity> {
        val intent = Intent(instrumentation.targetContext, MainActivity::class.java)
            .putExtra("vaultor.cloud.qualification", true)
        return ActivityScenario.launch(intent)
    }

    private fun enter(provider: String) {
        tap("Library options", description = true)
        tap("Synced Library")
        tap(provider, scroll = true)
        tap("Continue", scroll = true)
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
                        enter(provider)
                        clickAccessible("Connect test account")
                        clickAccessible("Approve test account")
                        clickAccessible("Open library")
                        emptyFolders(prefix, true)
                        clickAccessible("Work offline")
                        node("Offline. Saved files are available.", scroll = true)
                    }
                    launch().use {
                        enter(provider)
                        clickAccessible("Open saved library")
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

    private fun emptyFolders(prefix: String, simulateFailure: Boolean) {
        clickAccessible("Journal/")
        node("Journal", scroll = true)
        for ((folder, captureName) in listOf("Nested empty" to "empty", "Unsupported only" to "unsupported")) {
            clickAccessible("$folder/")
            node("Journal/$folder", scroll = true)
            node("No supported files in this folder.", scroll = true)
            if (simulateFailure && captureName == "empty") {
                clickAccessible("Simulate partial refresh")
                node("Could not refresh the online library. Saved files and local edits are still available.", scroll = true)
                node("Journal/Nested empty", scroll = true)
            }
            if (!simulateFailure) capture("$prefix-$captureName")
            clickAccessible("Parent folder")
            node("Journal", scroll = true)
            check(!device.hasObject(By.text("Partial result/")))
        }
        clickAccessible("Parent folder")
        node("Journal/", scroll = true)
    }

    private fun clickAccessible(label: String) {
        node(label, scroll = true)
        // Use the app's actual accessible action rather than coordinates from a
        // LazyColumn that can still be scrolling after a prior search for text.
        until("accessible click for $label") {
            val root = instrumentation.uiAutomation.rootInActiveWindow
            val target = root?.findAccessibilityNodeInfosByText(label)
                ?.firstOrNull { it.text?.toString() == label && it.isVisibleToUser && it.isEnabled }
            if (target == null) false
            else if (target.isClickable) target.performAction(AccessibilityNodeInfo.ACTION_CLICK)
            else target.parent?.performAction(AccessibilityNodeInfo.ACTION_CLICK) == true
        }
    }

    private fun openNote(scenario: ActivityScenario<MainActivity>) {
        tap("Journal/", scroll = true)
        tap("From another tool.md", scroll = true)
        try {
            waitForEditor(scenario, "An external tool wrote this Markdown file.")
            node("From another tool.md")
        } catch (failure: Throwable) {
            val diagnostics = listOf("Journal/", "Journal", "From another tool.md", "Journal/From another tool.md",
                "No supported files in this folder.", "Sync is unavailable. Local edits stay on this device.")
                .associateWith { device.hasObject(By.text(it)) }
            throw AssertionError("Could not open the regular editor. Visible labels: $diagnostics; WebView document present: " +
                (editorJs(scenario, "!!document.querySelector('.ProseMirror')") == "true"), failure)
        }
    }

    private fun qualify(provider: String, prefix: String) {
        var stage = "open the normal Library options"
        try {
            launch().use { scenario ->
                enter(provider)
                stage = "cancel and return to the same destination chooser"
                tap("Connect test account", scroll = true)
                tap("Cancel test sign-in", scroll = true)
                node("Sign-in cancelled.", scroll = true)
                tap("Connect test account", scroll = true)
                tap("Approve test account", scroll = true)
                node("Library destination", scroll = true)
                capture("$prefix-destination")
                tap("Open library", scroll = true)
                stage = "open the nested Markdown in the regular editor"
                openNote(scenario)
                waitForEditor(scenario, "An external tool wrote this Markdown file.")
                node("Bold", description = true)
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
                node("Saved locally. Sync is unavailable.")
                check(!device.hasObject(By.text("Sync now")))
                tap("Back", description = true)
                tap("Work offline", scroll = true)
                node("Offline. Saved files are available.", scroll = true)
            }
            launch().use { scenario ->
                stage = "reopen the Library and cached edit without sign-in"
                enter(provider)
                tap("Open saved library", scroll = true)
                openNote(scenario)
                waitForEditor(scenario, "local hosted edit")
                node("Saved locally. Sync is unavailable.")
                check(!device.hasObject(By.text("Sync now")))
                capture("$prefix-offline")
            }
            println("$provider: regular editor opened from Library, saved locally and reopened offline")
        } catch (failure: Throwable) {
            throw AssertionError("$provider qualification stage: $stage", failure)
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

    private fun waitForEditor(scenario: ActivityScenario<MainActivity>, expected: String) =
        until("editor text") {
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
