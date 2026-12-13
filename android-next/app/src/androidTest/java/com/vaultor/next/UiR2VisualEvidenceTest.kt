package com.vaultor.next

import android.graphics.Bitmap
import android.os.SystemClock
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.junit4.createEmptyComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.UiDevice
import com.vaultor.next.gateway.LocalWorkspaceGateway
import com.vaultor.next.gateway.SaveOutcome
import com.vaultor.next.ui.MainActivity
import com.vaultor.next.ui.theme.ThemeMode
import com.vaultor.next.ui.theme.VaultorPreferences
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.util.UUID
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread

@RunWith(AndroidJUnit4::class)
class UiR2VisualEvidenceTest {
    @get:Rule val compose = createEmptyComposeRule()
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val context = instrumentation.targetContext
    private val device = UiDevice.getInstance(instrumentation)
    private val output = File(context.filesDir, "ui-r2-evidence")
    private val ledger = File(output, "capture-ledger.tsv")

    @Test
    fun captureFocusedCurrentStates() {
        assumeTrue(InstrumentationRegistry.getArguments().getString("vaultorVisualFixture") == "disposable")
        check(output.mkdirs()) { "Use a fresh disposable app install" }
        val prefs = VaultorPreferences(context)
        val gateway = LocalWorkspaceGateway(File(context.filesDir, "workspaces"))
        try {
            val workspace = gateway.createLocalWorkspace("Audit workspace")
            prefs.activeWorkspaceId = workspace.id
            val note = gateway.createNote("Database transactions and reliable recovery", null)
            val document = JSONObject("""
                {"type":"doc","content":[
                  {"type":"paragraph","content":[
                    {"type":"text","text":"Atomicity protects each transaction","marks":[{"type":"highlight","attrs":{"color":"yellow","id":"8e39c63c-57b6-41e1-9ef5-90987887c405"}}]},
                    {"type":"text","text":" so partial changes never become visible. See also the rollback checklist."}]}]}
            """.trimIndent())
            val saved = gateway.saveNote(note.id, note.revision, UUID.randomUUID().toString(), 1,
                UUID.randomUUID().toString(), note.title, document)
            check(saved is SaveOutcome.Saved)
            gateway.createNote("A short rollback checklist", null)
            gateway.close()

            prefs.onboardingCompleted = true
            prefs.reducedMotionOverride = false
            ledger.writeText("file\tstate\ttheme\tdevice_elapsed_ms\n")
            for (theme in listOf(ThemeMode.Light, ThemeMode.Dark, ThemeMode.OLED)) {
                prefs.themeMode = theme
                ActivityScenario.launch(MainActivity::class.java).use { scenario ->
                    scenario.onActivity {
                        File(output, "configuration.txt").writeText(
                            "sdk=${android.os.Build.VERSION.SDK_INT}\n" +
                                "fingerprint=${android.os.Build.FINGERPRINT}\n" +
                                "densityDpi=${it.resources.configuration.densityDpi}\n" +
                                "fontScale=${it.resources.configuration.fontScale}\n"
                        )
                    }
                    waitForText(note.title)
                    assertEquals(theme, prefs.themeMode)
                    compose.onNodeWithTag("root_scene_Library").assertExists()
                    waitForText("Audit workspace")
                    if (theme == ThemeMode.OLED) {
                        // Wait for the platform launch overlay to clear as well as the Compose scene.
                        compose.waitUntil(10_000) {
                            val frame = instrumentation.uiAutomation.takeScreenshot() ?: return@waitUntil false
                            val isBlack = frame.getPixel(8, frame.height * 3 / 4) == android.graphics.Color.BLACK
                            frame.recycle()
                            isBlack
                        }
                    }
                    capture("R2-01-library-${theme.jsName}.png", "Library with seeded notes", theme)
                    if (theme != ThemeMode.OLED) return@use

                    compose.onNode(hasSetTextAction()).performTextInput("atomicity")
                    waitForText("Atomicity protects each transaction", substring = true)
                    var keyboardVisible = false
                    scenario.onActivity {
                        keyboardVisible = it.window.decorView.rootWindowInsets?.isVisible(android.view.WindowInsets.Type.ime()) == true
                    }
                    if (keyboardVisible) device.pressBack()
                    compose.onNodeWithTag("root_scene_Library").assertExists()
                    waitForText("Atomicity protects each transaction", substring = true)
                    capture("R2-02-library-atomicity-oled.png", "Library body search with excerpts", theme)
                    compose.onNodeWithContentDescription("Clear search").performClick()

                    compose.onNodeWithText("Highlights").performClick()
                    compose.onNodeWithTag("root_scene_Highlights").assertExists()
                    waitForText("Audit workspace")
                    waitForText("Atomicity protects each transaction", substring = true)
                    compose.onNodeWithContentDescription("Choose highlight grouping").performClick()
                    compose.onNodeWithText("All excerpts").performClick()
                    waitForText("Atomicity protects each transaction", substring = true)
                    capture("R2-04-highlights-grouping-oled.png", "Highlights with flat grouping", theme)
                    compose.onNodeWithContentDescription("Choose highlight grouping").performClick()
                    compose.onNodeWithText("Group by Note").performClick()
                    capture("R2-01-highlights-oled.png", "Highlights with workspace header and seeded passage", theme)
                    recordTransition("R2-07-highlights-to-library", "Highlights", "Library", theme) {
                        compose.onNodeWithText("Library").performClick()
                        compose.onNodeWithTag("root_scene_Library").assertExists()
                        waitForText(note.title)
                    }

                    recordTransition("R2-07-library-to-new-note", "Library", "Writable empty editor", theme) {
                        compose.onNodeWithTag("btn_new_note").performClick()
                        waitForEditor(scenario)
                    }
                    capture("R2-03-empty-ready-oled.png", "Writable empty note with ready body", theme)
                }
            }
        } finally {
            gateway.close()
        }
    }

    private fun waitForText(text: String, substring: Boolean = false) {
        compose.waitUntil(15_000) {
            compose.onAllNodesWithText(text, substring = substring).fetchSemanticsNodes().isNotEmpty()
        }
    }

    private fun waitForEditor(scenario: ActivityScenario<MainActivity>) {
        compose.waitUntil(15_000) {
            val result = CountDownLatch(1)
            var ready = false
            scenario.onActivity { activity ->
                val webView = findWebView(activity.window.decorView)
                if (webView == null || !webView.isShown) {
                    result.countDown()
                } else {
                    webView.evaluateJavascript(
                        "(() => { const p=document.querySelector('.ProseMirror[data-note-loaded][contenteditable=true] > p.is-editor-empty'); return Boolean(p && getComputedStyle(p,'::before').content.includes('Start writing…')); })()"
                    ) {
                        ready = it == "true"
                        result.countDown()
                    }
                }
            }
            result.await(1, TimeUnit.SECONDS) && ready
        }
        compose.onNodeWithTag("editor_webview_host").assertExists()
    }

    private fun findWebView(view: android.view.View): android.webkit.WebView? {
        if (view is android.webkit.WebView) return view
        if (view is android.view.ViewGroup) {
            for (index in 0 until view.childCount) findWebView(view.getChildAt(index))?.let { return it }
        }
        return null
    }

    private fun capture(name: String, state: String, theme: ThemeMode) {
        compose.waitForIdle()
        val bitmap = checkNotNull(instrumentation.uiAutomation.takeScreenshot())
        File(output, name).outputStream().use { assertTrue(bitmap.compress(Bitmap.CompressFormat.PNG, 100, it)) }
        bitmap.recycle()
        ledger.appendText("$name\t$state\t${theme.jsName}\t${SystemClock.elapsedRealtime()}\n")
    }

    private fun recordTransition(name: String, start: String, end: String, theme: ThemeMode, navigate: () -> Unit) {
        capture("$name-start.png", start, theme)
        val video = "/data/local/tmp/$name.mp4"
        val started = SystemClock.elapsedRealtime()
        val command = instrumentation.uiAutomation.executeShellCommand("screenrecord --time-limit 7 $video")
        val drain = thread(name = "screenrecord-output") {
            android.os.ParcelFileDescriptor.AutoCloseInputStream(command).use { it.readBytes() }
        }
        // Keep the asserted start state on screen while the encoder attaches.
        SystemClock.sleep(2200)
        val action = SystemClock.elapsedRealtime()
        navigate()
        val settled = SystemClock.elapsedRealtime()
        capture("$name-end.png", end, theme)
        drain.join(12_000)
        check(!drain.isAlive) { "screenrecord did not stop" }
        File(output, "transitions.tsv").appendText(
            "$name.mp4\t$start\t$end\t$started\t$action\t$settled\n"
        )
    }
}
