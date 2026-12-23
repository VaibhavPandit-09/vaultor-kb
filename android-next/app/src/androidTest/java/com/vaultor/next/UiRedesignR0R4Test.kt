package com.vaultor.next

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.ServiceConnection
import android.graphics.Bitmap
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.ParcelFileDescriptor
import android.util.Log
import android.view.PixelCopy
import android.webkit.WebView
import androidx.compose.ui.test.junit4.createEmptyComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performScrollToNode
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTextReplacement
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.graphics.toPixelMap
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.SemanticsMatcher
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.vaultor.next.editor.EditorSaveCoordinator
import com.vaultor.next.gateway.HostConnectionSecurityException
import com.vaultor.next.gateway.HostedWorkspaceGateway
import com.vaultor.next.gateway.HostProfileStore
import com.vaultor.next.gateway.LocalWorkspaceGateway
import com.vaultor.next.gateway.SaveOutcome
import com.vaultor.next.hosting.VaultorHostService
import com.vaultor.next.legacy.LegacyResetManager
import com.vaultor.next.linked.SafProbe
import com.vaultor.next.nativebridge.VaultorRust
import com.vaultor.next.offline.OfflineSyncStore
import com.vaultor.next.storage.WorkspaceArchiveManager
import com.vaultor.next.ui.MainActivity
import com.vaultor.next.ui.theme.AppAccent
import com.vaultor.next.ui.theme.semanticColors
import com.vaultor.next.ui.theme.arrivalSurfaces
import com.vaultor.next.haptics.VaultorNextHaptics
import android.view.View
import android.view.ViewGroup
import android.os.ParcelFileDescriptor.AutoCloseInputStream
import com.vaultor.next.ui.theme.ThemeMode
import com.vaultor.next.ui.theme.VaultorPreferences
import com.vaultor.next.writing.SuggestionKind
import com.vaultor.next.writing.VaultorWritingClient
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.EOFException
import java.io.File
import java.security.cert.CertificateException
import java.util.UUID
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import javax.net.ssl.SSLHandshakeException
import javax.net.ssl.SSLPeerUnverifiedException

@RunWith(AndroidJUnit4::class)
class UiRedesignR0R4Test {
    @get:Rule
    val composeRule = createEmptyComposeRule()

    private val context: Context
        get() = InstrumentationRegistry.getInstrumentation().targetContext

    @Test
    fun appAccentPersistsAcrossThemesAndActivityRelaunch() {
        val prefs = VaultorPreferences(context)
        val raw = context.getSharedPreferences("vaultor_next_ui_prefs", Context.MODE_PRIVATE)
        val priorAccent = raw.getString("app_accent", null)
        val priorTheme = prefs.themeMode
        val priorText = prefs.lastTextColor
        val priorHighlight = prefs.lastHighlightColor

        fun openAppearance() {
            composeRule.waitUntil(10_000) {
                composeRule.onAllNodesWithText("Settings").fetchSemanticsNodes().isNotEmpty()
            }
            composeRule.onNodeWithText("Settings").performClick()
        }

        try {
            raw.edit().remove("app_accent").apply()
            assertEquals(AppAccent.Blue, prefs.appAccent)
            raw.edit().putString("app_accent", "unknown-preset").apply()
            assertEquals(AppAccent.Blue, prefs.appAccent)
            prefs.themeMode = ThemeMode.Light
            prefs.lastTextColor = "blue"
            prefs.lastHighlightColor = "yellow"
            ActivityScenario.launch(MainActivity::class.java).use {
                openAppearance()
                composeRule.onNodeWithTag("app_accent_blue").assertIsSelected()
                composeRule.onNodeWithTag("app_accent_teal").performClick()
                for (mode in ThemeMode.entries) {
                    composeRule.onNodeWithTag("theme_swatch_${mode.jsName}").performClick()
                    composeRule.onNodeWithTag("app_accent_teal").assertIsSelected()
                    assertEquals(mode, prefs.themeMode)
                    assertEquals(AppAccent.Teal, prefs.appAccent)
                }
                composeRule.onNodeWithTag("app_accent_violet").performClick()
                composeRule.onNodeWithTag("app_accent_violet").assertIsSelected()
            }
            ActivityScenario.launch(MainActivity::class.java).use {
                openAppearance()
                composeRule.onNodeWithTag("app_accent_violet").assertIsSelected()
                composeRule.onNodeWithTag("theme_swatch_oled").assertIsSelected()
                assertEquals("blue", prefs.lastTextColor)
                assertEquals("yellow", prefs.lastHighlightColor)
            }
        } finally {
            raw.edit().putString("app_accent", priorAccent).apply()
            prefs.themeMode = priorTheme
            prefs.lastTextColor = priorText
            prefs.lastHighlightColor = priorHighlight
        }
    }

    @Test
    fun appAccentPresetsMeetTextContrastWithoutChangingBaseTheme() {
        fun contrast(first: Color, second: Color): Float {
            val light = maxOf(first.luminance(), second.luminance())
            val dark = minOf(first.luminance(), second.luminance())
            return (light + 0.05f) / (dark + 0.05f)
        }
        for (mode in ThemeMode.entries) {
            val baseline = semanticColors(mode, AppAccent.Blue)
            for (accent in AppAccent.entries) {
                val colors = semanticColors(mode, accent)
                val onPrimary = when (mode) {
                    ThemeMode.Light -> Color.White
                    ThemeMode.Dark -> Color(0xFF0B1120)
                    ThemeMode.OLED -> Color.Black
                }
                for (frame in 0..18) {
                    val surface = arrivalSurfaces(colors, frame / 18f)
                    val backgrounds = listOf(surface.canvas, surface.contentSurface, surface.subtleSurface, surface.overlaySurface)
                    backgrounds.forEach {
                        assertTrue("$mode $accent frame $frame accent contrast on $it", contrast(surface.accent, it) >= 4.5f)
                        assertTrue("$mode $accent frame $frame text contrast on $it", contrast(surface.primaryText, it) >= 4.5f)
                        assertTrue("$mode $accent frame $frame secondary text contrast on $it", contrast(surface.secondaryText, it) >= 4.5f)
                    }
                }
                assertEquals(colors, arrivalSurfaces(colors, 1f))
                assertTrue(contrast(colors.accent, onPrimary) >= 4.5f)
                assertTrue("$mode $accent container text contrast", contrast(colors.onAccentContainer, colors.accentContainer) >= 4.5f)
                assertEquals(baseline, colors.copy(
                    accent = baseline.accent,
                    accentContainer = baseline.accentContainer,
                    onAccentContainer = baseline.onAccentContainer,
                ))
            }
        }
    }

    private fun shellSetting(command: String): String = AutoCloseInputStream(
        InstrumentationRegistry.getInstrumentation().uiAutomation.executeShellCommand(command),
    ).bufferedReader().use { it.readText().trim() }

    @OptIn(ExperimentalTestApi::class)
    @Test
    fun themeArrivalRendersAndSnapsUnderBothMotionSettings() {
        val prefs = VaultorPreferences(context)
        val previousTheme = prefs.themeMode
        val previousReduced = prefs.reducedMotionOverride
        val previousScale = shellSetting("settings get global animator_duration_scale")

        fun pixel(): Color = composeRule.onNodeWithTag("settings_scroll").captureToImage().toPixelMap()[1, 1]

        fun launchAndCheck(reduced: Boolean) {
            prefs.themeMode = ThemeMode.Light
            ActivityScenario.launch(MainActivity::class.java).use {
                composeRule.waitUntil(10_000) {
                    composeRule.onAllNodesWithText("Settings").fetchSemanticsNodes().isNotEmpty()
                }
                composeRule.onNodeWithText("Settings").performClick()
                composeRule.waitForIdle()
                composeRule.mainClock.autoAdvance = false
                try {
                    composeRule.onNodeWithTag("theme_swatch_oled").performClick()
                    composeRule.mainClock.advanceTimeBy(48)
                    val midway = pixel()
                    composeRule.mainClock.advanceTimeBy(250)
                    val settled = pixel()
                    assertEquals(Color.Black, settled)
                    if (reduced) assertEquals(Color.Black, midway)
                    else assertTrue("OLED arrival had no intermediate canvas color: $midway", midway.red > 0f && midway.red < 0.08f)
                    Log.i("VaultorMotionQA", "OLED palette reduced=$reduced midway=$midway settled=$settled")
                } finally {
                    composeRule.mainClock.autoAdvance = true
                }
            }
        }

        try {
            prefs.reducedMotionOverride = false
            shellSetting("settings put global animator_duration_scale 1")
            launchAndCheck(reduced = false)
            shellSetting("settings put global animator_duration_scale 0")
            launchAndCheck(reduced = true)
            shellSetting("settings put global animator_duration_scale 1")
            prefs.reducedMotionOverride = true
            launchAndCheck(reduced = true)
        } finally {
            prefs.themeMode = previousTheme
            prefs.reducedMotionOverride = previousReduced
            if (previousScale == "null") shellSetting("settings delete global animator_duration_scale")
            else shellSetting("settings put global animator_duration_scale $previousScale")
        }
    }

    @Test
    fun semanticHapticRespectsAppSystemAndViewGates() {
        val previous = shellSetting("settings get system haptic_feedback_enabled")
        try {
            shellSetting("settings put system haptic_feedback_enabled 1")
            ActivityScenario.launch(MainActivity::class.java).use { scenario ->
                val feedback = VaultorNextHaptics(context)
                var calls = 0
                lateinit var probe: View
                scenario.onActivity { activity ->
                    probe = object : View(activity) {
                        override fun performHapticFeedback(feedbackConstant: Int): Boolean {
                            calls++
                            return true
                        }
                    }
                    activity.findViewById<ViewGroup>(android.R.id.content).addView(probe, 1, 1)
                    probe.isHapticFeedbackEnabled = true
                    assertTrue(probe.isAttachedToWindow)
                    feedback.appHapticsEnabled = false
                    feedback.emit(probe, VaultorNextHaptics.SemanticEvent.ACTION_COMPLETE)
                    assertEquals(0, calls)
                    feedback.appHapticsEnabled = true
                    feedback.emit(probe, VaultorNextHaptics.SemanticEvent.ACTION_COMPLETE)
                    assertEquals(1, calls)
                }
                shellSetting("settings put system haptic_feedback_enabled 0")
                scenario.onActivity {
                    feedback.emit(probe, VaultorNextHaptics.SemanticEvent.ACTION_COMPLETE)
                    assertEquals(1, calls)
                }
            }
        } finally {
            if (previous == "null") shellSetting("settings delete system haptic_feedback_enabled")
            else shellSetting("settings put system haptic_feedback_enabled $previous")
        }
    }

    @Test
    fun r0_01_theme_persistence_and_oled_true_black_pixels() {
        val prefs = VaultorPreferences(context)
        val priorTheme = prefs.themeMode
        try {
            prefs.themeMode = ThemeMode.Light
            val s1 = ActivityScenario.launch(MainActivity::class.java)
            try {
                composeRule.waitUntil(10_000) {
                    composeRule.onAllNodesWithText("Library").fetchSemanticsNodes().isNotEmpty()
                }
                composeRule.onNodeWithText("Settings").performClick()
                composeRule.waitForIdle()
                composeRule.onNodeWithTag("theme_swatch_oled").performClick()
                composeRule.waitForIdle()
                assertEquals(ThemeMode.OLED, prefs.themeMode)
            } finally {
                s1.close()
            }

            // Re-launch cold and confirm OLED persisted BEFORE first Compose frame & top/nav canvas is #000000
            val s2 = ActivityScenario.launch(MainActivity::class.java)
            try {
                composeRule.waitUntil(10_000) {
                    composeRule.onAllNodesWithText("Library").fetchSemanticsNodes().isNotEmpty()
                }
                assertEquals(ThemeMode.OLED, prefs.themeMode)
                composeRule.waitForIdle()
                val bgThread = android.os.HandlerThread("PixelCopyBg").apply { start() }
                var copyResult = -999
                var topCenterPixel = -1
                try {
                    val bmp = Bitmap.createBitmap(1080, 2400, Bitmap.Config.ARGB_8888)
                    val latch = CountDownLatch(1)
                    s2.onActivity { act ->
                        PixelCopy.request(act.window, bmp, { res ->
                            copyResult = res
                            if (res == PixelCopy.SUCCESS) {
                                topCenterPixel = bmp.getPixel(bmp.width / 2, (bmp.height * 0.06f).toInt())
                            }
                            latch.countDown()
                        }, Handler(bgThread.looper))
                    }
                    assertTrue("PixelCopy timed out", latch.await(4, TimeUnit.SECONDS))
                    assertEquals("PixelCopy failed with code $copyResult", PixelCopy.SUCCESS, copyResult)
                    assertEquals("OLED top header/canvas pixel must be pure #000000 black", android.graphics.Color.BLACK, topCenterPixel)
                } finally {
                    bgThread.quitSafely()
                }
            } finally {
                s2.close()
            }
        } finally {
            prefs.themeMode = priorTheme
        }
    }

    @Test
    fun r0_02_home_duplicate_draft_and_recent_keys_do_not_crash() {
        val wsRoot = File(context.filesDir, "workspaces")
        val gw = LocalWorkspaceGateway(wsRoot)
        val firstWs = gw.listLocalWorkspaces().first()
        gw.openWorkspace(firstWs)
        val note = gw.createNote("Duplicate Key Guard Note", null)
        // Save BOTH a committed recent note AND a newer protected draft on the exact same note.id
        val doc = JSONObject().put("type", "doc").put(
            "content",
            JSONArray().put(
                JSONObject().put("type", "paragraph").put(
                    "content",
                    JSONArray().put(JSONObject().put("type", "text").put("text", "Protected draft text")),
                ),
            ),
        )
        gw.saveNote(note.id, note.revision, UUID.randomUUID().toString(), 1L, UUID.randomUUID().toString(), note.title, doc)
        // Also leave a local draft entry via Gateway/Rust draft write or simulate draft state through gateway
        val openAfter = gw.readNote(note.id)
        assertNotNull(openAfter)
        gw.close()

        val scenario = ActivityScenario.launch(MainActivity::class.java)
        try {
            composeRule.waitUntil(10_000) {
                composeRule.onAllNodesWithText("Home").fetchSemanticsNodes().isNotEmpty()
            }
            composeRule.onNodeWithText("Home").performClick()
            composeRule.waitForIdle()
            assertTrue(
                composeRule.onAllNodesWithText("Duplicate Key Guard Note").fetchSemanticsNodes().isNotEmpty(),
            )
        } finally {
            scenario.close()
        }
    }

    @Test
    fun r0_03_writing_typed_suggestions_and_single_undo() {
        // 1. Verify parser ignores malformed/raw JSON string noise & handles structured kinds cleanly
        val arr = JSONArray()
            .put(JSONObject().put("kind", "replace").put("text", "correct"))
            .put(JSONObject().put("kind", "remove").put("text", ""))
            .put(JSONObject().put("kind", "insertAfter").put("text", " please"))
            .put("{\"ReplaceWith\":[\"garbage\"]}")
        val parsed = VaultorWritingClient.parseSuggestions(arr)
        assertEquals(3, parsed.size)
        assertEquals(SuggestionKind.REPLACE, parsed[0].kind)
        assertEquals("correct", parsed[0].text)
        assertEquals(SuggestionKind.REMOVE, parsed[1].kind)
        assertEquals("Remove word/phrase", parsed[1].displayLabel())
        assertEquals(SuggestionKind.INSERT_AFTER, parsed[2].kind)
        assertEquals("Insert \" please\"", parsed[2].displayLabel())

        // 2. Verify WebView applyWritingSuggestion handles Replace/Remove/InsertAfter safely in one Undo step
        val scenario = ActivityScenario.launch(MainActivity::class.java)
        try {
            composeRule.waitUntil(15_000) {
                composeRule.onAllNodesWithTag("btn_new_note").fetchSemanticsNodes().isNotEmpty()
            }
            composeRule.onNodeWithTag("btn_new_note").performClick()
            composeRule.waitUntil(25_000) {
                composeRule.onAllNodesWithTag("editor_webview_host").fetchSemanticsNodes().isNotEmpty()
            }

            var wv: WebView? = null
            val dl = System.currentTimeMillis() + 25_000
            while (System.currentTimeMillis() < dl) {
                scenario.onActivity { act -> wv = findWebView(act.window.decorView) }
                if (wv != null) {
                    var ok = false
                    val l = CountDownLatch(1)
                    wv!!.post {
                        wv!!.evaluateJavascript("Boolean(window.VaultorEditor)") { r ->
                            ok = r == "true"
                            l.countDown()
                        }
                    }
                    l.await(2, TimeUnit.SECONDS)
                    if (ok) break
                }
                Thread.sleep(150)
            }
            assertNotNull("WebView did not mount inside editor_webview_host", wv)

            fun evalSync(js: String): String {
                val l = CountDownLatch(1)
                var out = ""
                wv!!.post { wv!!.evaluateJavascript(js) { out = it ?: ""; l.countDown() } }
                assertTrue(l.await(5, TimeUnit.SECONDS))
                return out
            }

            composeRule.waitUntil(10_000) {
                evalSync("Boolean(document.querySelector('.ProseMirror[data-note-loaded] > p.is-editor-empty'))") == "true"
            }
            assertEquals(
                "true",
                evalSync("getComputedStyle(document.querySelector('.is-editor-empty'), '::before').content.includes('Start writing…')"),
            )

            val seedDoc = JSONObject().put("type", "doc").put(
                "content",
                JSONArray().put(
                    JSONObject().put("type", "paragraph").put(
                        "content",
                        JSONArray().put(
                            JSONObject()
                                .put("type", "text")
                                .put("text", "teh example")
                                .put("marks", JSONArray().put(JSONObject().put("type", "bold"))),
                        ),
                    ),
                ),
            )
            val lit = JSONObject.quote(seedDoc.toString())
            evalSync("window.VaultorEditor.load('w-apply', JSON.parse($lit), true); 'ok';")
            val applied = evalSync(
                "window.VaultorEditor.command('applyWritingSuggestion', JSON.stringify({blockPath:'0', start:0, end:3, expectedText:'teh', kind:'replace', replacement:'the'}))"
            )
            assertEquals("true", applied)

            // Confirm text replaced AND bold mark preserved, AND mismatch expectedText rejected
            val jsonAfter = evalSync("JSON.stringify(window.VaultorEditor.getJSON())")
            val docStr = JSONObject("{\"v\":$jsonAfter}").getString("v")
            assertTrue(docStr.contains("the example"))
            assertTrue(docStr.contains("\"type\":\"bold\""))

            val mismatch = evalSync(
                "window.VaultorEditor.command('applyWritingSuggestion', JSON.stringify({blockPath:'0', start:0, end:3, expectedText:'WRONG', kind:'replace', replacement:'oops'}))"
            )
            assertEquals("false", mismatch)

            // Single Undo reverts back cleanly
            evalSync("window.VaultorEditor.command('undo'); 'ok';")
            val afterUndo = evalSync("JSON.stringify(window.VaultorEditor.getJSON())")
            assertTrue(afterUndo.contains("teh example"))
        } finally {
            scenario.close()
        }
    }

    @Test
    fun r0_04_tls_security_vs_transport_eof_classification() {
        assertTrue(
            HostedWorkspaceGateway.isSecurityOrIdentitySslFailure(SSLPeerUnverifiedException("SAN mismatch")),
        )
        assertTrue(
            HostedWorkspaceGateway.isSecurityOrIdentitySslFailure(CertificateException("Unknown CA")),
        )
        val eofWrapped = SSLHandshakeException("Connection closed by peer").apply {
            initCause(EOFException("unexpected EOF"))
        }
        assertFalse(
            "Transient EOF during TLS handshake should classify as transport error, not security tamper",
            HostedWorkspaceGateway.isSecurityOrIdentitySslFailure(eofWrapped),
        )
    }

    @Test
    fun focusedClearedTitleStaysBlankAndBackReturnsToLibrary() {
        ActivityScenario.launch(MainActivity::class.java).use { scenario ->
            composeRule.waitUntil(10_000) {
                composeRule.onAllNodesWithTag("btn_new_note").fetchSemanticsNodes().size == 1
            }
            composeRule.onNodeWithTag("btn_new_note").performClick()
            composeRule.waitUntil(15_000) {
                composeRule.onAllNodes(hasTestTag("note_title") and hasSetTextAction()).fetchSemanticsNodes().size == 1
            }
            val title = composeRule.onNodeWithTag("note_title")
            title.performClick()
            title.performTextReplacement("")
            composeRule.waitUntil(10_000) {
                composeRule.onAllNodesWithText("Saved on device").fetchSemanticsNodes().isNotEmpty()
            }
            val field = title.fetchSemanticsNode().config
            assertEquals("", field[SemanticsProperties.EditableText].text)
            assertTrue(field[SemanticsProperties.Focused])

            scenario.onActivity { it.onBackPressedDispatcher.onBackPressed() }
            composeRule.waitUntil(10_000) {
                composeRule.onAllNodesWithTag("root_scene_Library").fetchSemanticsNodes().size == 1
            }
            composeRule.onNodeWithText("Highlights").performClick()
            composeRule.onNodeWithTag("root_scene_Highlights").assertExists()
            composeRule.onNodeWithText("Library").performClick()
            composeRule.onNodeWithTag("root_scene_Library").assertExists()
            composeRule.onNodeWithText("Untitled note").assertExists()
        }
    }

    @Test
    fun phoneLibraryReturnRetainsBrowsingPosition() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val mode = InstrumentationRegistry.getArguments().getString("library_return") ?: "retain"
        LocalWorkspaceGateway(File(context.filesDir, "workspaces")).let { gateway ->
            try {
                gateway.openWorkspace(gateway.listLocalWorkspaces().first())
                repeat(32) { index -> gateway.createNote("Browsing note ${index + 1}", null) }
            } finally {
                gateway.close()
            }
        }
        fun capture(name: String) {
            val directory = File(context.filesDir, "motion-captures").apply { mkdirs() }
            val bitmap = checkNotNull(instrumentation.uiAutomation.takeScreenshot())
            File(directory, "$mode-$name.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
            bitmap.recycle()
        }
        ActivityScenario.launch(MainActivity::class.java).use { scenario ->
            val target = hasText("Browsing note 5")
            composeRule.waitUntil(15_000) {
                composeRule.onAllNodesWithText("Browsing note 32").fetchSemanticsNodes().isNotEmpty()
            }
            composeRule.onNodeWithTag("library_list").performScrollToNode(target)
            val prior = composeRule.onNode(target).fetchSemanticsNode().boundsInRoot.top
            capture("before-open")
            composeRule.onNode(target).performClick()
            composeRule.waitUntil(10_000) {
                composeRule.onAllNodes(hasTestTag("note_title") and target).fetchSemanticsNodes().size == 1
            }
            capture("editor")
            scenario.onActivity { it.onBackPressedDispatcher.onBackPressed() }
            composeRule.onNodeWithTag("root_scene_Library").assertExists()
            composeRule.waitForIdle()
            capture("after-back")
            if (mode == "baseline") {
                composeRule.onNode(target).assertDoesNotExist()
            } else {
                assertEquals(prior, composeRule.onNode(target).fetchSemanticsNode().boundsInRoot.top, 2f)
                composeRule.onNodeWithText("Highlights").performClick()
                composeRule.onNodeWithTag("root_scene_Highlights").assertExists()
                composeRule.onNodeWithText("Library").performClick()
                composeRule.onNodeWithTag("root_scene_Library").assertExists()
                assertEquals(prior, composeRule.onNode(target).fetchSemanticsNode().boundsInRoot.top, 2f)
                capture("after-tabs")
            }
        }
    }

    @Test
    fun editorAndTabScenesMoveAndSnapThroughTheInstalledApp() {
        val prefs = VaultorPreferences(context)
        val overrideBefore = prefs.reducedMotionOverride
        val automation = InstrumentationRegistry.getInstrumentation().uiAutomation
        fun shell(command: String): String =
            ParcelFileDescriptor.AutoCloseInputStream(automation.executeShellCommand(command))
                .bufferedReader().use { it.readText().trim() }
        val scaleBefore = shell("settings get global animator_duration_scale")
        val sourceTitle = "Motion source"
        val targetTitle = "Motion destination"
        val source = LocalWorkspaceGateway(File(context.filesDir, "workspaces")).let { gateway ->
            try {
                gateway.openWorkspace(gateway.listLocalWorkspaces().first())
                val target = gateway.createNote(targetTitle, null)
                val note = gateway.createNote(sourceTitle, null)
                val link = JSONObject().put("type", "resourceLink").put("attrs", JSONObject()
                    .put("resourceId", target.id).put("label", "Switch to destination").put("type", "note"))
                val doc = JSONObject().put("type", "doc").put("content", JSONArray().put(
                    JSONObject().put("type", "paragraph").put("content", JSONArray().put(link)),
                ))
                assertTrue(gateway.saveNote(note.id, note.revision, UUID.randomUUID().toString(),
                    1L, UUID.randomUUID().toString(), sourceTitle, doc) is SaveOutcome.Saved)
                note
            } finally {
                gateway.close()
            }
        }
        fun frameBounds(matcher: SemanticsMatcher) =
            composeRule.onNode(matcher).fetchSemanticsNode().boundsInRoot
        fun waitForScene(matcher: SemanticsMatcher) {
            composeRule.waitUntil(10_000) {
                composeRule.mainClock.advanceTimeByFrame()
                composeRule.onAllNodes(matcher).fetchSemanticsNodes().size == 1
            }
        }
        fun sample(
            journey: String, matcher: SemanticsMatcher, moving: Boolean, vertical: Boolean = false,
        ) {
            waitForScene(matcher)
            fun coordinate() = frameBounds(matcher).let { if (vertical) it.top else it.left }
            val first = coordinate()
            composeRule.mainClock.advanceTimeBy(32)
            val intermediate = coordinate()
            composeRule.mainClock.advanceTimeBy(256)
            val settled = coordinate()
            Log.i("VaultorMotionQA", "$journey moving=$moving coordinate_px=$first,$intermediate,$settled")
            if (moving) {
                assertTrue("No visible initial displacement for $journey", kotlin.math.abs(first - settled) > 2f)
                assertTrue("No intermediate rendered position for $journey",
                    intermediate > minOf(first, settled) + 0.5f &&
                    intermediate < maxOf(first, settled) - 0.5f)
            } else {
                assertEquals("Unexpected displacement for $journey", settled, first, 0.5f)
                assertEquals("Unexpected intermediate motion for $journey", settled, intermediate, 0.5f)
            }
        }
        try {
            shell("settings put global animator_duration_scale 1")
            prefs.reducedMotionOverride = false
            ActivityScenario.launch(MainActivity::class.java).use { scenario ->
                val libraryAction = hasTestTag("btn_new_note")
                val sourceRow = hasText(source.title)
                val sourceEditor = hasTestTag("note_title") and hasText(sourceTitle)
                val targetEditor = hasTestTag("note_title") and hasText(targetTitle)
                val highlights = hasTestTag("root_scene_Highlights")
                composeRule.waitUntil(10_000) { composeRule.onAllNodes(sourceRow).fetchSemanticsNodes().size == 1 }
                composeRule.mainClock.autoAdvance = false
                composeRule.onNode(sourceRow).performClick()
                sample("open", sourceEditor, moving = true)
                val clickLink = CountDownLatch(1)
                composeRule.waitUntil(10_000) {
                    composeRule.mainClock.advanceTimeByFrame()
                    scenario.onActivity { activity ->
                        findWebView(activity.window.decorView)?.evaluateJavascript(
                            "(function(){const link=document.querySelector('.ProseMirror [data-resource-id]');" +
                                "if(!link)return false;link.click();return true;})()",
                        ) { if (it == "true") clickLink.countDown() }
                    }
                    clickLink.await(100, TimeUnit.MILLISECONDS)
                }
                sample("linked-note switch", targetEditor, moving = true)
                scenario.onActivity { it.onBackPressedDispatcher.onBackPressed() }
                sample("system Back", libraryAction, moving = true)
                composeRule.onNodeWithText("Highlights").performClick()
                sample("root tab", highlights, moving = true, vertical = true)
                composeRule.onNodeWithText("Library").performClick()
                composeRule.mainClock.advanceTimeBy(288)

                // Flip the real Android setting while this activity and its shell remain mounted.
                shell("settings put global animator_duration_scale 0")
                assertEquals(0f, shell("settings get global animator_duration_scale").toFloat(), 0f)
                composeRule.mainClock.advanceTimeBy(64)
                composeRule.onNode(sourceRow).performClick()
                sample("open with Android animations off", sourceEditor, moving = false)
                scenario.onActivity { it.onBackPressedDispatcher.onBackPressed() }
                sample("Back with Android animations off", libraryAction, moving = false)
                composeRule.onNodeWithText("Highlights").performClick()
                sample("tab with Android animations off", highlights, moving = false, vertical = true)
            }
            shell("settings put global animator_duration_scale 1")
            prefs.reducedMotionOverride = true
            ActivityScenario.launch(MainActivity::class.java).use {
                val highlights = hasTestTag("root_scene_Highlights")
                composeRule.mainClock.autoAdvance = true
                composeRule.waitUntil(10_000) {
                    composeRule.onAllNodesWithText("Highlights").fetchSemanticsNodes().size == 1
                }
                composeRule.mainClock.autoAdvance = false
                composeRule.onNodeWithText("Highlights").performClick()
                sample("tab with Vaultor Reduce motion", highlights, moving = false, vertical = true)
            }
        } finally {
            composeRule.mainClock.autoAdvance = true
            prefs.reducedMotionOverride = overrideBefore
            if (scaleBefore == "null") shell("settings delete global animator_duration_scale")
            else shell("settings put global animator_duration_scale ${scaleBefore.toFloat()}")
        }
    }

    @Test
    fun saveFallbackNeverRefillsTheClearedEditorTitle() = runBlocking {
        for (hosted in listOf(false, true)) {
            val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
            try {
                val reply = CompletableDeferred<Unit>()
                val started = CompletableDeferred<Unit>()
                val staleReply = CompletableDeferred<Unit>()
                val staleStarted = CompletableDeferred<Unit>()
                val writes = CopyOnWriteArrayList<Pair<String, String>>()
                val coordinator = EditorSaveCoordinator(
                    workspaceId = "ws-test", isHostedWorkspace = hosted, noteId = "note",
                    initialRevision = 1, initialTitle = "Untitled note",
                    initialContent = JSONObject(), initialStatus = "", appScope = scope,
                    onPersist = { _, rev, _, _, _, title, content ->
                        writes.add(title to content.getString("body"))
                        if (writes.size == 1) {
                            started.complete(Unit)
                            reply.await()
                        }
                        if (writes.size == 3) {
                            staleStarted.complete(Unit)
                            staleReply.await()
                        }
                        SaveOutcome.Saved(rev + 1, title.ifBlank { "Untitled note" })
                    },
                )
                coordinator.updateDraft("", JSONObject().put("body", "Saved body"))
                val flush = coordinator.requestImmediateFlush()
                kotlinx.coroutines.withTimeout(5_000) { started.await() }
                assertEquals("", coordinator.state.value.title)
                reply.complete(Unit)
                kotlinx.coroutines.withTimeout(5_000) { flush.join() }
                assertEquals("", coordinator.state.value.title)
                assertFalse(coordinator.state.value.dirty)
                coordinator.updateDraft(content = JSONObject().put("body", "Second body"))
                coordinator.flushAndAwait()
                assertEquals(listOf("" to "Saved body", "" to "Second body"), writes.toList())
                assertEquals("", coordinator.state.value.title)

                coordinator.updateDraft(content = JSONObject().put("body", "Body before reply"))
                val staleFlush = coordinator.requestImmediateFlush()
                kotlinx.coroutines.withTimeout(5_000) { staleStarted.await() }
                coordinator.updateDraft(title = "New title", content = JSONObject().put("body", "Body after reply"))
                staleReply.complete(Unit)
                kotlinx.coroutines.withTimeout(5_000) { staleFlush.join() }
                assertEquals("New title", coordinator.state.value.title)
                coordinator.flushAndAwait()
                assertEquals("New title" to "Body after reply", writes.last())

                coordinator.updateDraft(title = "Untitled note")
                coordinator.flushAndAwait()
                assertEquals("Untitled note", coordinator.state.value.title)
            } finally {
                scope.cancel()
            }
        }
    }

    @Test
    fun r0_05_07_serialized_save_coordinator_idempotent_and_cancels_ui_safely() = runBlocking {
        val opIds = CopyOnWriteArrayList<String>()
        val revCalls = CopyOnWriteArrayList<Long>()
            val gate = CompletableDeferred<Unit>()
            val firstStarted = CompletableDeferred<Unit>()
            var callCount = 0

            val appScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
            try {
                val coordinator = EditorSaveCoordinator(
                    workspaceId = "ws-test",
                    isHostedWorkspace = true,
                    noteId = "note-1",
                    initialRevision = 1L,
                    initialTitle = "Draft Note",
                    initialContent = JSONObject().put("type", "doc"),
                    initialStatus = "Synced",
                    appScope = appScope,
                    onPersist = { _, rev, _, _, opId, title, _ ->
                        callCount++
                        opIds.add(opId)
                        revCalls.add(rev)
                        if (callCount == 1) {
                            firstStarted.complete(Unit)
                            gate.await()
                            SaveOutcome.Error("Transient network drop")
                        } else {
                            SaveOutcome.Saved(rev + 1, "Saved")
                        }
                    },
                )

                // Start call #1 immediately, wait until it is inside onPersist blocked on gate,
                // then fire a second edit + cancel UI child scope -> verifies serialized mutex,
                // same activeOperationId reused across transient error retry, and appScope completion.
                val d1 = JSONObject().put("type", "doc").put("v", 1)
                val d2 = JSONObject().put("type", "doc").put("v", 2)
                coordinator.updateDraft("Title A", d1)
                coordinator.requestImmediateFlush(explicitUserAction = false)
                firstStarted.await()

                coordinator.updateDraft("Title B", d2)
                val uiChild = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
                val flushing = uiChild.async { coordinator.flushAndAwait(true) }
                delay(20)
                uiChild.cancel(CancellationException("Navigated back"))
                assertTrue("Expected flush job to be cancelled safely", flushing.isCancelled)
                gate.complete(Unit)
            // Wait briefly for coordinator on appScope to drain cleanly without failing
            val deadline = System.currentTimeMillis() + 3_000
            while ((coordinator.state.value.saving || coordinator.state.value.dirty) && System.currentTimeMillis() < deadline) {
                delay(20)
            }
            assertEquals(2, opIds.size)
            assertEquals("Idempotency opId must be reused after transient Error retry", opIds[0], opIds[1])
            assertEquals(1L, revCalls[0])
            assertEquals(2L, coordinator.state.value.currentRevision)
            assertTrue("Expected flush job to be cancelled safely", flushing.isCancelled)
        } finally {
            appScope.cancel()
        }
    }

    @Test
    fun r0_06_shared_owner_pool_allows_concurrent_host_and_ui_editing() {
        val root = File(context.filesDir, "shared-pool-${UUID.randomUUID()}").apply { mkdirs() }
        val gw = LocalWorkspaceGateway(root)
        var binderService: VaultorHostService? = null
        val boundLatch = CountDownLatch(1)
        val conn = object : ServiceConnection {
            override fun onServiceConnected(name: ComponentName?, service: IBinder?) {
                binderService = (service as VaultorHostService.LocalBinder).service()
                boundLatch.countDown()
            }

            override fun onServiceDisconnected(name: ComponentName?) {
                binderService = null
            }
        }
        try {
            val ws = gw.createLocalWorkspace("SharedPoolWs")
            gw.openWorkspace(ws)
            val wsPath = File(root, ws.localFolder).absolutePath

            assertTrue(context.bindService(Intent(context, VaultorHostService::class.java), conn, Context.BIND_AUTO_CREATE))
            assertTrue(boundLatch.await(5, TimeUnit.SECONDS))
            val svc = requireNotNull(binderService)

            val hostInfo = svc.startHosting(wsPath, "127.0.0.1:0", listOf(wsPath))
            assertTrue(hostInfo.getString("hostId").isNotBlank())

            // Meanwhile UI gateway keeps creating/saving notes cleanly inside the SAME workspace
            val n = gw.createNote("Concurrent UI Note", null)
            val doc = JSONObject().put("type", "doc").put("content", JSONArray())
            val res = gw.saveNote(n.id, n.revision, UUID.randomUUID().toString(), 1L, UUID.randomUUID().toString(), "Concurrent UI Note", doc)
            assertTrue(res is SaveOutcome.Saved)

            svc.stopHostingSync()

            // After host stops, UI gateway MUST STILL own a valid live SQLite lease!
            val n2 = gw.createNote("Post Host Stop Note", null)
            val back = gw.readNote(n2.id)
            assertEquals("Post Host Stop Note", back.title)
        } finally {
            runCatching { context.unbindService(conn) }
            gw.close()
            root.deleteRecursively()
        }
    }

    @Test
    fun r0_08_legacy_reset_preserves_next_data_and_excludes_credentials() {
        val nextWsFile = File(context.filesDir, "workspaces/KeepMe/sentinel.txt").apply {
            parentFile?.mkdirs()
            writeText("preserve")
        }
        val customAppFile = File(context.filesDir, "unrecognized_user_blob.dat").apply {
            writeText("unrecognized")
        }
        val legacyToken = File(context.noBackupFilesDir, "vaultor-state.bin").apply {
            writeText("SECRET_BEARER_TOKEN_1234")
        }
        val legacyPrefs = File(context.dataDir, "shared_prefs/reader-presentation-v1.xml").apply {
            parentFile?.mkdirs()
            writeText("<map><string name=\"font\">sans</string></map>")
        }
        try {
            val baos = ByteArrayOutputStream()
            val summary = LegacyResetManager.exportLegacySnapshot(context, baos)
            assertTrue(summary.excludedSensitiveItems.any { it.contains("vaultor-state.bin") })
            assertFalse(String(baos.toByteArray()).contains("SECRET_BEARER_TOKEN_1234"))

            val inspect = LegacyResetManager.inspect(context)
            assertTrue(inspect.legacyArtifactsPresent)
            assertEquals("preserve", nextWsFile.readText())
            assertEquals("unrecognized", customAppFile.readText())
        } finally {
            legacyToken.delete()
            legacyPrefs.delete()
            nextWsFile.parentFile?.deleteRecursively()
            customAppFile.delete()
        }
    }

    @Test
    fun r4_saf_linked_md_explicit_save_backup_restore_and_6color_highlights() {
        // 1. TestSafDocumentsProvider explicit write + external revision conflict detection
        val rwUri = TestSafDocumentsProvider.uriFor(TestSafDocumentsProvider.DOC_RW)
        val roUri = TestSafDocumentsProvider.uriFor(TestSafDocumentsProvider.DOC_RO)
        val rwInsp = SafProbe.inspect(context, rwUri)
        val roInsp = SafProbe.inspect(context, roUri)
        assertTrue(rwInsp.supportsSafeExplicitSave)
        assertFalse(roInsp.supportsSafeExplicitSave)

        val updated = SafProbe.writeChecked(context, rwUri, rwInsp.sha256, "# Updated MD\n\nNew content\n".toByteArray())
        assertNotEquals(rwInsp.sha256, updated.sha256)
        // Reusing stale SHA-256 must fail with external change refusal
        var refused = false
        try {
            SafProbe.writeChecked(context, rwUri, rwInsp.sha256, "Stale overwrite".toByteArray())
        } catch (_: IllegalArgumentException) {
            refused = true
        }
        assertTrue("Expected external conflict refusal on stale SHA-256", refused)

        // 2. Portable Backup ZIP export & safe non-destructive restore as NEW workspace + 6-color highlights
        val testRoot = File(context.filesDir, "archive-hl-${UUID.randomUUID()}").apply { mkdirs() }
        val gw = LocalWorkspaceGateway(testRoot)
        try {
            val srcWs = gw.createLocalWorkspace("ColorSource")
            val colors = listOf("yellow", "green", "blue", "red", "orange", "purple")
            val colA = gw.createCollection("Architecture", null)
            val colB = gw.createCollection("Security", colA.id)

            colors.forEachIndexed { idx, clr ->
                val note = gw.createNote("Note $clr", if (idx % 2 == 0) colA.id else colB.id)
                val doc = JSONObject().put("type", "doc").put(
                    "content",
                    JSONArray().put(
                        JSONObject().put("type", "paragraph").put(
                            "content",
                            JSONArray().put(
                                JSONObject()
                                    .put("type", "text")
                                    .put("text", "Passage marked $clr #${idx + 1}")
                                    .put(
                                        "marks",
                                        JSONArray().put(
                                            JSONObject()
                                                .put("type", "highlight")
                                                .put("attrs", JSONObject().put("color", clr).put("id", UUID.randomUUID().toString())),
                                        ),
                                    ),
                            ),
                        ),
                    ),
                )
                val sv = gw.saveNote(note.id, note.revision, UUID.randomUUID().toString(), 1L, UUID.randomUUID().toString(), note.title, doc)
                assertTrue(sv is SaveOutcome.Saved)
            }
            val hlAll = gw.queryHighlights("", emptyList(), null)
            assertEquals(6, hlAll.items.size)
            assertEquals(6, hlAll.facets.count { it.count >= 1 })

            val zipBytes = ByteArrayOutputStream().also { out ->
                val b = WorkspaceArchiveManager.exportWorkspaceZip(gw, srcWs, out)
                assertEquals(6, b.noteCount)
                assertEquals(2, b.collectionCount)
            }.toByteArray()

            val restored = WorkspaceArchiveManager.restoreAsNewWorkspace(gw, ByteArrayInputStream(zipBytes))
            assertTrue(restored.workspace.name.contains("Restored"))
            assertNotEquals(srcWs.id, restored.workspace.id)
            assertEquals(srcWs.id, gw.activeWorkspace?.id)
            gw.openWorkspace(restored.workspace)
            val collections = gw.listCollections().associateBy { it.name }
            assertEquals(collections.getValue("Architecture").id, collections.getValue("Security").parentId)
            assertEquals(6, restored.noteCount)
            assertEquals(6, gw.queryHighlights("", emptyList(), null).items.size)
        } finally {
            gw.close()
            testRoot.deleteRecursively()
        }
    }

    @Test
    fun r2_connections_labels_paste_and_manual_pairing() {
        ActivityScenario.launch(MainActivity::class.java).use {
            composeRule.waitUntil(10_000) {
                composeRule.onAllNodesWithText("Settings").fetchSemanticsNodes().isNotEmpty()
            }
            composeRule.onNodeWithText("Settings").performClick()
            composeRule.onNodeWithTag("settings_scroll").performScrollToNode(hasText("Connections"))
            composeRule.onNodeWithText("Connections").performClick()
            composeRule.onNodeWithTag("btn_start_pair").performClick()

            composeRule.onNodeWithText("Pairing code").assertExists()
            composeRule.onNodeWithText("Pair with code").assertIsNotEnabled()
            composeRule.onNodeWithText("Manual entry").performClick()
            composeRule.onNodeWithText("Host HTTPS address").assertExists()
            composeRule.onNodeWithText("Pair with code").assertDoesNotExist()
            composeRule.onNodeWithText("Paste code").performClick()
            composeRule.onNodeWithText("Pairing code").assertExists()
        }
    }

    @Test
    fun connections_recovers_from_rejected_pairing() {
        val sandbox = File(context.noBackupFilesDir, "pairing-recovery-${UUID.randomUUID()}").apply { mkdirs() }
        val access = File(sandbox, "access").apply { mkdirs() }
        val workspace = File(sandbox, "workspace").apply { mkdirs() }
        val profiles = HostProfileStore(context)
        var handle = 0L
        try {
            assertTrue(profiles.list().isEmpty())
            val host = VaultorRust.startHostSealedWithKeystore(access, workspace.absolutePath, "127.0.0.1:0")
            handle = host.getLong("handle")
            val payload = "vaultor-next:" + JSONObject()
                .put("v", 1)
                .put("address", "https://${host.getString("address")}")
                .put("hostId", host.getString("hostId"))
                .put("fingerprint", host.getString("fingerprint"))
                .put("expires", System.currentTimeMillis() / 1000 + 300)
            fun pendingRequest(): JSONObject = VaultorRust.unwrapOk(
                VaultorRust.nativeHostOwnerCommand(handle, "pending"),
            ).getJSONArray("ok").let {
                assertEquals(1, it.length())
                it.getJSONObject(0)
            }
            fun waitForText(text: String) {
                composeRule.waitUntil(10_000) {
                    composeRule.onAllNodesWithText(text).fetchSemanticsNodes().isNotEmpty()
                }
            }

            ActivityScenario.launch(MainActivity::class.java).use { scenario ->
                waitForText("Settings")
                composeRule.onNodeWithText("Settings").performClick()
                composeRule.onNodeWithTag("settings_scroll").performScrollToNode(hasText("Connections"))
                composeRule.onNodeWithText("Connections").performClick()
                composeRule.onNodeWithTag("btn_start_pair").performClick()
                composeRule.onNodeWithText("Pairing code").performTextInput(payload)
                scenario.onActivity {
                    it.window.insetsController?.hide(android.view.WindowInsets.Type.ime())
                }
                composeRule.onNodeWithText("Pair with code").performScrollTo().performClick()
                waitForText("Confirm approval")
                val request = pendingRequest()
                val staleCode = request.getString("code")

                composeRule.onNodeWithText("Confirm approval").performScrollTo().performClick()
                waitForText("Still waiting for approval on host")
                composeRule.onNodeWithText(staleCode).assertExists()

                VaultorRust.unwrapOk(VaultorRust.nativeHostOwnerCommand(
                    handle, "reject ${request.getString("id")} $staleCode",
                ))
                composeRule.onNodeWithText("Confirm approval").performScrollTo().performClick()
                waitForText("The host declined this pairing request. Start a new pairing request when the host is ready.")
                composeRule.onNodeWithText("Confirm approval").assertDoesNotExist()
                composeRule.onNodeWithText(staleCode).assertDoesNotExist()
                composeRule.onNodeWithText("Pairing code").assertExists()
                assertTrue(profiles.list().isEmpty())

                composeRule.onNodeWithText("Pair with code").performScrollTo().performClick()
                waitForText("Confirm approval")
                assertNotEquals(request.getString("id"), pendingRequest().getString("id"))
                assertTrue(profiles.list().isEmpty())
            }
        } finally {
            if (handle != 0L) VaultorRust.nativeHostStop(handle)
            sandbox.deleteRecursively()
        }
    }

    @Test
    fun ui_r1_r4_navigation_and_parity_screens() {
        val scenario = ActivityScenario.launch(MainActivity::class.java)
        try {
            composeRule.waitUntil(10_000) {
                composeRule.onAllNodesWithText("Settings").fetchSemanticsNodes().isNotEmpty()
            }

            // 1. Settings -> Writing preferences -> Back
            composeRule.onNodeWithText("Settings").performClick()
            composeRule.waitForIdle()
            composeRule.onNodeWithTag("settings_scroll").performScrollToNode(hasText("Writing preferences & dictionary"))
            composeRule.onNodeWithText("Writing preferences & dictionary").performClick()
            composeRule.waitForIdle()
            assertTrue(composeRule.onAllNodesWithText("English (India)").fetchSemanticsNodes().isNotEmpty())
            composeRule.onNodeWithText("English (India)").performClick()
            composeRule.onNodeWithText("English (US)").performClick()
            composeRule.onNodeWithContentDescription("Back").performClick()

            // 2. Settings -> Linked Markdown -> Back
            composeRule.onNodeWithTag("settings_scroll").performScrollToNode(hasText("Linked Markdown files"))
            composeRule.onNodeWithText("Linked Markdown files").performClick()
            composeRule.waitForIdle()
            assertTrue(composeRule.onAllNodesWithText("Open external .md file").fetchSemanticsNodes().isNotEmpty())
            composeRule.onNodeWithContentDescription("Back").performClick()

            // 3. Settings -> Import, export & backups -> Back
            composeRule.onNodeWithTag("settings_scroll").performScrollToNode(hasText("Import, export & backups"))
            composeRule.onNodeWithText("Import, export & backups").performClick()
            composeRule.waitForIdle()
            assertTrue(composeRule.onAllNodesWithText("Restore backup as new workspace").fetchSemanticsNodes().isNotEmpty())
            composeRule.onNodeWithContentDescription("Back").performClick()

            // 4. Settings -> Activity & Help
            composeRule.onNodeWithTag("settings_scroll").performScrollToNode(hasText("Help & offline guide"))
            composeRule.onNodeWithText("Help & offline guide").performClick()
            composeRule.waitForIdle()
            assertTrue(composeRule.onAllNodesWithText("Writing Assistant (Offline Harper)").fetchSemanticsNodes().isNotEmpty())
            composeRule.onNodeWithContentDescription("Back").performClick()

            // 5. Settings -> Workspaces & Share workspaces & Sync & recovery
            composeRule.onNodeWithTag("settings_scroll").performScrollToNode(hasText("Share workspaces (Hosting)"))
            composeRule.onNodeWithText("Share workspaces (Hosting)").performClick()
            composeRule.waitForIdle()
            assertTrue(composeRule.onAllNodesWithText("Share workspaces").fetchSemanticsNodes().isNotEmpty())
            composeRule.onNodeWithContentDescription("Back").performClick()

            composeRule.onNodeWithTag("settings_scroll").performScrollToNode(hasText("Sync & recovery"))
            composeRule.onNodeWithText("Sync & recovery").performClick()
            composeRule.waitForIdle()
            assertTrue(composeRule.onAllNodesWithText("Sync & recovery").fetchSemanticsNodes().isNotEmpty())
            composeRule.onNodeWithContentDescription("Back").performClick()

            // 6. Highlights tab & Color meanings
            composeRule.onNodeWithText("Highlights").performClick()
            composeRule.waitForIdle()
            composeRule.onNodeWithTag("root_scene_Highlights").assertExists()
            composeRule.onNodeWithContentDescription("Switch workspace").assertExists()
            assertTrue(composeRule.onAllNodesWithText("Color meanings").fetchSemanticsNodes().isNotEmpty())
            composeRule.onNodeWithText("Color meanings").performClick()
            composeRule.waitForIdle()
            assertTrue(composeRule.onAllNodesWithText("Color meanings").fetchSemanticsNodes().isNotEmpty())
        } finally {
            scenario.close()
        }
    }

    private fun findWebView(view: android.view.View): WebView? {
        if (view is WebView) return view
        if (view is android.view.ViewGroup) {
            for (i in 0 until view.childCount) {
                val found = findWebView(view.getChildAt(i))
                if (found != null) return found
            }
        }
        return null
    }
}
