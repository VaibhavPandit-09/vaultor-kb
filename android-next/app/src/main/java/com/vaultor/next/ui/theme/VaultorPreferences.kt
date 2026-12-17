package com.vaultor.next.ui.theme

import android.content.Context
import android.content.SharedPreferences

/**
 * Synchronous single-source-of-truth preference store loaded before the first frame
 * so startup splash/bars, Compose surfaces, and pooled Tiptap CSS always match.
 */
class VaultorPreferences(context: Context) {
    private val prefs: SharedPreferences =
        context.applicationContext.getSharedPreferences("vaultor_next_ui_prefs", Context.MODE_PRIVATE)

    var themeMode: ThemeMode
        get() = ThemeMode.fromWire(prefs.getString(KEY_THEME, ThemeMode.OLED.jsName))
        set(value) {
            prefs.edit().putString(KEY_THEME, value.jsName).apply()
        }

    var appAccent: AppAccent
        get() = AppAccent.fromWire(prefs.getString("app_accent", null))
        set(value) {
            prefs.edit().putString("app_accent", value.wire).apply()
        }

    var hapticsEnabled: Boolean
        get() = prefs.getBoolean(KEY_HAPTICS, true)
        set(value) {
            prefs.edit().putBoolean(KEY_HAPTICS, value).apply()
        }

    var reducedMotionOverride: Boolean
        get() = prefs.getBoolean(KEY_REDUCE_MOTION, false)
        set(value) {
            prefs.edit().putBoolean(KEY_REDUCE_MOTION, value).apply()
        }

    var onboardingCompleted: Boolean
        get() = prefs.getBoolean(KEY_ONBOARDING_DONE, false)
        set(value) {
            prefs.edit().putBoolean(KEY_ONBOARDING_DONE, value).apply()
        }

    var writingLiveEnabled: Boolean
        get() = prefs.getBoolean(KEY_WRITING_LIVE, false) // live checking OFF by default per UI-R1 spec
        set(value) {
            prefs.edit().putBoolean(KEY_WRITING_LIVE, value).apply()
        }

    var writingMode: String
        get() = prefs.getString(KEY_WRITING_MODE, "essential") ?: "essential"
        set(value) {
            prefs.edit().putString(KEY_WRITING_MODE, value).apply()
        }

    var writingDialect: String
        get() = prefs.getString(KEY_WRITING_DIALECT, "american") ?: "american"
        set(value) {
            prefs.edit().putString(KEY_WRITING_DIALECT, value).apply()
        }

    var lastTabName: String
        get() = prefs.getString(KEY_LAST_TAB, "Library") ?: "Library"
        set(value) {
            prefs.edit().putString(KEY_LAST_TAB, value).apply()
        }

    var lastHighlightColor: String
        get() = prefs.getString(KEY_LAST_HL, "yellow") ?: "yellow"
        set(value) {
            prefs.edit().putString(KEY_LAST_HL, value).apply()
        }

    var lastTextColor: String
        get() = prefs.getString(KEY_LAST_TC, "blue") ?: "blue"
        set(value) {
            prefs.edit().putString(KEY_LAST_TC, value).apply()
        }

    var recentHighlightColors: List<String>
        get() = prefs.getString(KEY_RECENT_HL, "")
            ?.split(',')?.map { it.trim() }?.filter { it.isNotEmpty() }?.distinct()?.take(6) ?: emptyList()
        set(value) {
            prefs.edit().putString(KEY_RECENT_HL, value.distinct().take(6).joinToString(",")).apply()
        }

    var activeWorkspaceId: String?
        get() = prefs.getString(KEY_ACTIVE_WS_ID, null)
        set(value) {
            prefs.edit().putString(KEY_ACTIVE_WS_ID, value).apply()
        }

    companion object {
        private const val KEY_THEME = "theme_mode"
        private const val KEY_HAPTICS = "haptics_enabled"
        private const val KEY_REDUCE_MOTION = "reduce_motion"
        private const val KEY_ONBOARDING_DONE = "onboarding_done"
        private const val KEY_WRITING_LIVE = "writing_live"
        private const val KEY_WRITING_MODE = "writing_mode"
        private const val KEY_WRITING_DIALECT = "writing_dialect"
        private const val KEY_LAST_TAB = "last_tab"
        private const val KEY_LAST_HL = "last_hl_color"
        private const val KEY_LAST_TC = "last_tc_color"
        private const val KEY_RECENT_HL = "recent_hl_colors"
        private const val KEY_ACTIVE_WS_ID = "active_ws_id"
    }
}
