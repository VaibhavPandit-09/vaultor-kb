package com.vaultor.next

import android.os.Debug
import android.os.SystemClock
import android.util.Log
import android.view.inputmethod.EditorInfo
import android.webkit.WebView
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollToIndex
import androidx.compose.ui.test.performTextInput
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.vaultor.next.ui.MainActivity
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

@RunWith(AndroidJUnit4::class)
class A0ComposeEditorTest {
    @get:Rule
    val rule = createAndroidComposeRule<MainActivity>()

    @Test
    fun a0_s2_s3_compose_shell_create_edit_color_save_and_corpus_roundtrip() {
        val tStart = SystemClock.elapsedRealtime()
        // Wait for local workspace to finish opening on IO thread
        rule.waitUntil(timeoutMillis = 15_000) {
            rule.onAllNodesWithTag("btn_new_note").fetchSemanticsNodes().isNotEmpty()
        }
        rule.waitForIdle()
        val coldReadyMs = SystemClock.elapsedRealtime() - tStart

        // Create a new note via header action
        rule.onNodeWithTag("btn_new_note").performClick()
        rule.waitForIdle()

        // Wait until Tiptap WebView loads editor.html
        var webView: WebView? = null
        val deadline = SystemClock.elapsedRealtime() + 15_000
        while (SystemClock.elapsedRealtime() < deadline) {
            rule.activityRule.scenario.onActivity { act ->
                webView = findWebView(act.window.decorView)
            }
            if (webView != null) {
                var ready = false
                val latch = CountDownLatch(1)
                webView!!.post {
                    webView!!.evaluateJavascript("Boolean(window.VaultorEditor)") { res ->
                        ready = res == "true"
                        latch.countDown()
                    }
                }
                latch.await(2, TimeUnit.SECONDS)
                if (ready) break
            }
            Thread.sleep(150)
        }
        assertNotNull("Editor WebView did not mount", webView)

        fun evalSync(js: String): String {
            val latch = CountDownLatch(1)
            var out = ""
            webView!!.post {
                webView!!.evaluateJavascript(js) { res ->
                    out = res ?: ""
                    latch.countDown()
                }
            }
            assertTrue("WebView JS timed out: $js", latch.await(5, TimeUnit.SECONDS))
            return out
        }

        // Load canonical corpus inside live Android WebView and verify round-trip + color command
        val corpusRaw = InstrumentationRegistry.getInstrumentation().context.assets
            .open("canonical-note-corpus-v1.json").bufferedReader().use { it.readText() }
        val canonicalContent = JSONObject(corpusRaw).getJSONArray("notes").getJSONObject(0).getJSONObject("content")
        val contentLit = JSONObject.quote(canonicalContent.toString())
        evalSync("window.VaultorEditor.load('live-corpus', JSON.parse($contentLit), true); 'ok';")
        val jsonRaw = evalSync("JSON.stringify(window.VaultorEditor.getJSON())")
        val unquoted = JSONObject("{\"v\":$jsonRaw}").getString("v")
        val roundTripped = JSONObject(unquoted)
        assertEquals("doc", roundTripped.getString("type"))
        assertTrue(roundTripped.getJSONArray("content").length() >= 9)

        // Apply highlight + text color inside WebView and verify marks + Undo
        evalSync("window.VaultorEditor.setTextSelection(2, 8); window.VaultorEditor.command('highlight', 'blue'); window.VaultorEditor.command('textColor', 'red');")
        val afterEditRaw = evalSync("JSON.stringify(window.VaultorEditor.getJSON())")
        val afterEdit = JSONObject("{\"v\":$afterEditRaw}").getString("v")
        assertTrue("Expected blue highlight mark in $afterEdit", afterEdit.contains("\"color\":\"blue\""))
        assertTrue("Expected red textColor mark in $afterEdit", afterEdit.contains("\"color\":\"red\""))

        // Verify Undo reverts latest color mark cleanly
        evalSync("window.VaultorEditor.command('undo'); 'ok';")
        val afterUndoRaw = evalSync("JSON.stringify(window.VaultorEditor.getJSON())")
        val afterUndo = JSONObject("{\"v\":$afterUndoRaw}").getString("v")
        assertFalse("Undo should revert red textColor mark", afterUndo.contains("\"color\":\"red\""))

        // Verify Android InputConnection IME composition & commitText inside WebView
        evalSync("window.VaultorEditor.setTextSelection(2, 2); window.VaultorEditor.focus(); 'ok';")
        val focusLatch = CountDownLatch(1)
        webView!!.post {
            webView!!.isFocusableInTouchMode = true
            webView!!.requestFocusFromTouch()
            focusLatch.countDown()
        }
        assertTrue(focusLatch.await(2, TimeUnit.SECONDS))
        Thread.sleep(150)

        val imeLatch = CountDownLatch(1)
        var ic: android.view.inputmethod.InputConnection? = null
        webView!!.post {
            ic = webView!!.onCreateInputConnection(EditorInfo())
            imeLatch.countDown()
        }
        assertTrue("IME InputConnection timed out", imeLatch.await(5, TimeUnit.SECONDS))
        assertNotNull("WebView must expose non-null InputConnection", ic)
        // Dispatch real Android keyboard input into Compose-hosted WebView + Tiptap
        InstrumentationRegistry.getInstrumentation().sendStringSync("samsung")
        // Verify DOM composition class toggle parity on IME compositionstart/compositionend
        evalSync(
            "document.querySelector('.ProseMirror').dispatchEvent(new CompositionEvent('compositionstart', { data: '한' })); 'ok';"
        )
        val hasCompClass = evalSync("Boolean(document.querySelector('.ProseMirror.writing-composing'))")
        assertEquals("true", hasCompClass)
        evalSync(
            "document.querySelector('.ProseMirror').dispatchEvent(new CompositionEvent('compositionend', { data: '한' })); 'ok';"
        )
        var afterIme = ""
        val imeDeadline = SystemClock.elapsedRealtime() + 3_000
        while (SystemClock.elapsedRealtime() < imeDeadline) {
            val afterImeRaw = evalSync("JSON.stringify(window.VaultorEditor.getJSON())")
            afterIme = JSONObject("{\"v\":$afterImeRaw}").getString("v")
            if (afterIme.contains("samsung")) break
            Thread.sleep(100)
        }
        assertTrue("IME committed text must persist in Tiptap state (got: ${afterIme.take(240)})", afterIme.contains("samsung"))

        // Trigger Android Save via Back (saves pending draft + commits)
        rule.onNodeWithContentDescription("Back").performClick()
        rule.waitForIdle()

        // Verify note appears in Library list after save
        rule.onNodeWithText("Note 1").assertExists()

        val mem = Debug.MemoryInfo()
        Debug.getMemoryInfo(mem)
        Log.i("VaultorA0", "A0-S2/S3 PASS coldReadyMs=$coldReadyMs uiProcessPssKb=${mem.totalPss}")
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
