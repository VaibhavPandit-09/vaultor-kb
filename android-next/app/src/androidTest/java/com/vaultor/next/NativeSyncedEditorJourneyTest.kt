package com.vaultor.next

import android.content.Context
import android.graphics.Bitmap
import android.net.ConnectivityManager
import android.os.ParcelFileDescriptor
import android.os.SystemClock
import android.view.View
import android.view.ViewGroup
import android.webkit.WebView
import androidx.lifecycle.Lifecycle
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
class NativeSyncedEditorJourneyTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val device = UiDevice.getInstance(instrumentation)

    @Test
    fun opensNestedNoteEditsOfflineAndExplicitlySyncs() {
        assumeTrue(BuildConfig.DEBUG && BuildConfig.SYNCED_LIBRARY_FIXTURE)
        val prefs = VaultorPreferences(instrumentation.targetContext)
        val priorTheme = prefs.themeMode
        var stage = "open Library"
        try {
            prefs.themeMode = ThemeMode.OLED
            ActivityScenario.launch(MainActivity::class.java).use { scenario ->
                try {
                    tap("Synced Library")
                    stage = "approve disposable sign-in"
                    tap("Connect GitHub")
                    tap("Copy code & open GitHub")
                    tap("Choose a repository on GitHub", scroll = true)
                    scenario.moveToState(Lifecycle.State.STARTED)
                    scenario.moveToState(Lifecycle.State.RESUMED)
                    stage = "select a disposable destination"
                    tap("fixture-owner/private-notes · Private", scroll = true)
                    tap("Use repository", scroll = true)
                    check(node("Ready to connect", scroll = true).isEnabled)
                    capture("destination-oled")
                    tap("Open library", scroll = true)
                    node("Files refreshed", scroll = true)
                    stage = "open and edit nested Markdown in the standard editor"
                    openNested()
                    waitForEditor(scenario, "External")
                    check(device.hasObject(By.desc("Bold"))) { "Regular editor formatting was missing" }
                    check(!device.hasObject(By.desc("Underline"))) { "Managed-only formatting leaked into a synced note" }
                    capture("synced-editor-oled")
                    scenario.onActivity { activity ->
                        val editor = requireNotNull(findEditor(activity.window.decorView))
                        editor.isFocusableInTouchMode = true
                        check(editor.requestFocusFromTouch())
                    }
                    check(editorJs(scenario, "window.VaultorEditor.setTextSelection(16,16) && window.VaultorEditor.focus()") == "true")
                    until("focused editable note") {
                        editorJs(scenario, "document.activeElement?.matches('.ProseMirror[contenteditable=true]')") == "true"
                    }
                    check(editorJs(scenario, "document.execCommand('insertText', false, ' local fixture ')") == "true")
                    waitForEditor(scenario, "local fixture")
                    node("Changes waiting to sync")
                    stage = "reopen the saved edit with emulator networking off"
                    shell("cmd connectivity airplane-mode enable")
                    shell("svc wifi disable")
                    waitForNetwork(false)
                    prefs.themeMode = ThemeMode.Light
                    scenario.recreate()
                    tap("Synced Library")
                    openNested()
                    waitForEditor(scenario, "local fixture")
                    node("Changes waiting to sync")
                    capture("synced-editor-light-offline")
                    stage = "sync explicitly and verify provider acknowledgement"
                    shell("cmd connectivity airplane-mode disable")
                    shell("svc wifi enable")
                    waitForNetwork(true)
                    stage = "reconnect from the same folder with the saved edit pending"
                    check(device.pressBack())
                    node("field-notes.md", scroll = true)
                    tap("Connection settings", scroll = true)
                    tap("Disconnect GitHub", scroll = true)
                    stage = "disconnect acknowledged and reconnect visible without scrolling"
                    device.waitForIdle()
                    node("Saved files and edits are still available.")
                    check(!device.hasObject(By.text("Disconnect GitHub"))) { "Disconnect controls stayed visible" }
                    tap("Reconnect account")
                    tap("Copy code & open GitHub", scroll = true)
                    node("Refresh files", scroll = true)
                    tap("field-notes.md", scroll = true)
                    waitForEditor(scenario, "local fixture")
                    node("Changes waiting to sync")
                    stage = "sync explicitly after reconnect"
                    tap("Sync now")
                    try {
                        node("Sync confirmed")
                    } catch (error: IllegalStateException) {
                        val visibleStates = listOf(
                            "Changes waiting to sync", "Offline or disconnected. Saved files are available.",
                            "Access changed. Your saved changes remain on this device.", "Review conflicting changes.",
                            "Could not complete the request. Your saved edits remain on this device.",
                            "Sync needs a retry. Your edit is still saved.", "No pending edit for this note",
                        ).filter { device.hasObject(By.text(it)) }
                        throw IllegalStateException("Missing explicit sync confirmation. Visible states: ${visibleStates.joinToString()}", error)
                    }
                    waitForEditor(scenario, "local fixture")
                    check(!device.hasObject(By.text("Changes waiting to sync"))) { "The acknowledged edit remained pending" }
                    println("Synced file: nested navigation, local edit, offline Activity recreation and explicit Sync confirmed")
                } catch (failure: Throwable) {
                    throw AssertionError("Android native note journey reached: $stage", failure)
                }
            }
        } finally {
            shell("cmd connectivity airplane-mode disable")
            shell("svc wifi enable")
            prefs.themeMode = priorTheme
        }
    }

    private fun openNested() {
        tap("Journal/", scroll = true)
        tap("Nested/", scroll = true)
        tap("field-notes.md", scroll = true)
        node("Journal/Nested/field-notes.md")
    }

    private fun tap(text: String, scroll: Boolean = false) {
        val control = node(text, scroll)
        check(control.isEnabled) { "$text is disabled" }
        val center = control.visibleCenter
        check(device.click(center.x, center.y)) { "Could not tap $text" }
    }

    private fun node(text: String, scroll: Boolean = false): UiObject2 {
        val stop = SystemClock.uptimeMillis() + 12_000
        var attempt = 0
        do {
            device.findObject(By.text(text))?.let { return it }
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

    private fun waitForNetwork(available: Boolean) {
        val manager = instrumentation.targetContext.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
        until("emulator network available=$available", timeout = 20_000) { (manager.activeNetwork != null) == available }
    }

    private fun until(expected: String, timeout: Long = 12_000, condition: () -> Boolean) {
        val stop = SystemClock.uptimeMillis() + timeout
        do {
            if (condition()) return
            Thread.sleep(150)
        } while (SystemClock.uptimeMillis() < stop)
        error("Timed out waiting for $expected")
    }

    private fun shell(command: String) {
        val output = instrumentation.uiAutomation.executeShellCommand(command)
        ParcelFileDescriptor.AutoCloseInputStream(output).use { it.readBytes() }
    }

    private fun capture(name: String) {
        val directory = File(instrumentation.targetContext.filesDir, "onboarding-captures").apply { mkdirs() }
        val image = requireNotNull(instrumentation.uiAutomation.takeScreenshot())
        File(directory, "$name.png").outputStream().use { image.compress(Bitmap.CompressFormat.PNG, 100, it) }
        image.recycle()
    }
}
