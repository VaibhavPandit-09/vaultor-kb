package com.vaultor.next

import android.util.Log
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.graphics.toPixelMap
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createEmptyComposeRule
import androidx.test.uiautomator.By
import androidx.test.uiautomator.UiDevice
import androidx.test.uiautomator.Until
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.vaultor.next.ui.MainActivity
import com.vaultor.next.ui.theme.AppAccent
import com.vaultor.next.ui.theme.ThemeMode
import com.vaultor.next.ui.theme.VaultorPreferences
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@OptIn(ExperimentalTestApi::class)
@RunWith(AndroidJUnit4::class)
class SyncApprovalContrastTest {
    @get:Rule val ui = createEmptyComposeRule()

    private fun show(label: String): SemanticsNodeInteraction {
        ui.waitUntil(30_000) { ui.onAllNodesWithText(label).fetchSemanticsNodes().isNotEmpty() }
        return ui.onNodeWithText(label).assertIsDisplayed()
    }

    @Test
    fun installedApproval() {
        check(BuildConfig.DEBUG && BuildConfig.SYNCED_LIBRARY_FIXTURE)
        val prefs = VaultorPreferences(InstrumentationRegistry.getInstrumentation().targetContext)
        val prior = prefs.themeMode
        val oldAccent = prefs.appAccent
        try {
            for (accent in AppAccent.values()) for (mode in ThemeMode.values()) {
                prefs.appAccent = accent
                prefs.themeMode = mode
                ActivityScenario.launch(MainActivity::class.java).use {
                    ui.waitUntil(30_000) {
                        ui.onAllNodesWithContentDescription("Library options").fetchSemanticsNodes().isNotEmpty()
                    }
                    ui.onNodeWithContentDescription("Library options").performClick()
                    show("GitHub Synced Library").performClick()
                    show("Connect GitHub").performClick()
                    show("Waiting for approval")
                    val code = show("DEMO-SETUP")
                    val pixels = code.captureToImage().toPixelMap()
                    val samples = FloatArray(pixels.width * pixels.height) { i ->
                        pixels[i % pixels.width, i / pixels.width].luminance()
                    }
                    samples.sort()
                    val background = samples[samples.size / 2]
                    val ink = samples[if (mode.isDark) samples.size * 99 / 100 else samples.size / 100]
                    check(if (mode.isDark) background < 0.05f else background > 0.75f)
                    val ratio = (maxOf(ink, background) + .05f) / (minOf(ink, background) + .05f)
                    check(ratio >= 7f) { "Insufficient contrast in $mode" }
                    Log.i("SyncContrast", "PASS $mode $accent ratio=$ratio background=$background")
                    code.performTouchInput { longClick(percentOffset(0.3f, 0.5f)) }
                    val device = UiDevice.getInstance(InstrumentationRegistry.getInstrumentation())
                    check(device.wait(Until.hasObject(By.textContains("Copy")), 5000)) { "Missing selection action for $mode" }
                    Log.i("SyncContrast", "Selectable $mode $accent")
                    show("Cancel authorization").performClick()
                    show("Connect GitHub")
                }
            }
        } finally {
            prefs.appAccent = oldAccent
            prefs.themeMode = prior
        }
    }
}
