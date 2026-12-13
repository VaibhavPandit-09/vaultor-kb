package com.vaultor.next

import android.os.Debug
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import android.view.FrameMetrics
import android.view.Window
import android.webkit.WebView
import androidx.compose.ui.test.junit4.createEmptyComposeRule
import androidx.compose.ui.test.onAllNodesWithContentDescription
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollToIndex
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipeUp
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.vaultor.next.nativebridge.VaultorRust
import com.vaultor.next.ui.MainActivity
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

@RunWith(AndroidJUnit4::class)
class A0BenchmarkTest {
    @get:Rule
    val composeRule = createEmptyComposeRule()

    @Test
    fun a0_s2_benchmark_1000_note_scroll_and_warm_open() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val wsDir = File(context.filesDir, "workspaces/Bench1000").apply {
            deleteRecursively()
            mkdirs()
        }
        // Also clear other workspaces temporarily so MainActivity opens Bench1000 cleanly?
        // Better: seed inside Personal if missing or create Bench1000 cleanly in isolated workspaces dir?
        // MainActivity opens first workspace alphabetically, so "!000Bench" guarantees it opens first.
        wsDir.deleteRecursively()
        val benchDir = File(context.filesDir, "workspaces/000Bench1000").apply { mkdirs() }
        val opened = VaultorRust.unwrapOk(VaultorRust.nativeOpenWorkspace(benchDir.absolutePath)).getJSONObject("ok")
        val handle = opened.getLong("handle")
        try {
            val tSeed0 = SystemClock.elapsedRealtime()
            for (i in 1..1000) {
                VaultorRust.unwrapOk(
                    VaultorRust.nativeWorkspaceRequest(
                        handle,
                        JSONObject()
                            .put("kind", "createNote")
                            .put("title", "Bench Note ${i.toString().padStart(4, '0')}")
                            .put("collection", JSONObject.NULL)
                            .toString(),
                    )
                )
            }
            val seedMs = SystemClock.elapsedRealtime() - tSeed0
            VaultorRust.nativeCloseWorkspace(handle)

            val tCold0 = SystemClock.elapsedRealtime()
            val scenario = ActivityScenario.launch(MainActivity::class.java)
            try {
                composeRule.waitForIdle()
                // Wait until 1,000-note list finishes loading
                composeRule.waitUntil(timeoutMillis = 15_000) {
                    composeRule.onAllNodesWithText("Bench Note 1000", substring = true)
                        .fetchSemanticsNodes().isNotEmpty()
                }
                val coldLaunchWith1000Ms = SystemClock.elapsedRealtime() - tCold0

                val totalFrames = AtomicInteger(0)
                val jankFrames = AtomicInteger(0)
                val listener = Window.OnFrameMetricsAvailableListener { _, metrics, _ ->
                    val durNs = metrics.getMetric(FrameMetrics.TOTAL_DURATION)
                    totalFrames.incrementAndGet()
                    if (durNs > 16_666_666L) jankFrames.incrementAndGet()
                }
                scenario.onActivity { act ->
                    act.window.addOnFrameMetricsAvailableListener(listener, Handler(Looper.getMainLooper()))
                }

                // Measure smooth scroll + deep jump across 1,000-row LazyColumn
                val tScroll0 = SystemClock.elapsedRealtime()
                for (i in 1..6) {
                    composeRule.onNodeWithTag("library_list").performTouchInput { swipeUp() }
                    composeRule.waitForIdle()
                }
                composeRule.onNodeWithTag("library_list").performScrollToIndex(999)
                composeRule.waitForIdle()
                composeRule.onNodeWithTag("library_list").performScrollToIndex(0)
                composeRule.waitForIdle()
                val scrollMs = SystemClock.elapsedRealtime() - tScroll0

                scenario.onActivity { act ->
                    act.window.removeOnFrameMetricsAvailableListener(listener)
                }

                // Measure warm note open to Tiptap ready
                val tOpen0 = SystemClock.elapsedRealtime()
                composeRule.onNodeWithText("Bench Note 1000").performClick()
                composeRule.waitUntil(timeoutMillis = 5_000) {
                    composeRule.onAllNodesWithContentDescription("Back").fetchSemanticsNodes().isNotEmpty()
                }
                var webReady = false
                var sawWebView = false
                val deadline = SystemClock.elapsedRealtime() + 15_000
                while (SystemClock.elapsedRealtime() < deadline) {
                    var wv: WebView? = null
                    scenario.onActivity { act -> wv = findWebView(act.window.decorView) }
                    if (wv != null) {
                        sawWebView = true
                        val latch = CountDownLatch(1)
                        wv!!.post {
                            wv!!.evaluateJavascript("Boolean(window.VaultorEditor)") { res ->
                                webReady = res == "true"
                                latch.countDown()
                            }
                        }
                        latch.await(2, TimeUnit.SECONDS)
                        if (webReady) break
                    }
                    Thread.sleep(50)
                }
                assertTrue("Editor WebView did not appear (sawWebView=$sawWebView)", webReady)
                val warmOpenMs = SystemClock.elapsedRealtime() - tOpen0

                // Navigate Back to Library and measure second pooled WebView warm open
                composeRule.onNodeWithContentDescription("Back").performClick()
                composeRule.waitUntil(timeoutMillis = 5_000) {
                    composeRule.onAllNodesWithText("Bench Note 0999").fetchSemanticsNodes().isNotEmpty()
                }
                val tOpen2 = SystemClock.elapsedRealtime()
                composeRule.onNodeWithText("Bench Note 0999").performClick()
                composeRule.waitUntil(timeoutMillis = 5_000) {
                    composeRule.onAllNodesWithContentDescription("Back").fetchSemanticsNodes().isNotEmpty()
                }
                var secondLoaded = false
                val dl2 = SystemClock.elapsedRealtime() + 5_000
                while (SystemClock.elapsedRealtime() < dl2) {
                    var wv: WebView? = null
                    scenario.onActivity { act -> wv = findWebView(act.window.decorView) }
                    if (wv != null) {
                        val latch = CountDownLatch(1)
                        wv!!.post {
                            wv!!.evaluateJavascript("Boolean(window.VaultorEditor)") { res ->
                                secondLoaded = res == "true"
                                latch.countDown()
                            }
                        }
                        latch.await(1, TimeUnit.SECONDS)
                        if (secondLoaded) break
                    }
                    Thread.sleep(20)
                }
                assertTrue("Pooled warm open #2 failed", secondLoaded)
                val warmOpen2Ms = SystemClock.elapsedRealtime() - tOpen2

                val mem = Debug.MemoryInfo()
                Debug.getMemoryInfo(mem)
                val frames = totalFrames.get().coerceAtLeast(1)
                val jank = jankFrames.get()
                val jankPct = (jank * 100.0) / frames
                Log.i(
                    "VaultorA0",
                    "A0-BENCH PASS seedMs=$seedMs cold1000Ms=$coldLaunchWith1000Ms scrollMs=$scrollMs " +
                        "frames=$frames jankFrames=$jank jankPct=${"%.1f".format(jankPct)} " +
                        "warmOpenMs=$warmOpenMs warmOpen2Ms=$warmOpen2Ms totalPssKb=${mem.totalPss} nativePssKb=${mem.nativePss} dalvikPssKb=${mem.dalvikPss} otherPssKb=${mem.otherPss}",
                )
            } finally {
                scenario.close()
            }
        } finally {
            benchDir.deleteRecursively()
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
