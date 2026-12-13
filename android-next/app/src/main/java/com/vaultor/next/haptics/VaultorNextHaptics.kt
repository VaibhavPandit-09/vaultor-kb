package com.vaultor.next.haptics

import android.content.Context
import android.os.VibrationAttributes
import android.os.VibrationEffect
import android.os.Vibrator
import android.provider.Settings
import android.view.HapticFeedbackConstants
import android.view.View

/**
 * Centralized semantic haptics layer enforcing ANDROID_UI_PHILOSOPHY.md §3–6.
 * UI screens request semantic intent only; device capabilities and user settings are checked here.
 */
class VaultorNextHaptics(private val context: Context) {
    enum class SemanticEvent {
        MICRO_CONFIRM,      // H1: rare micro confirmation
        SELECTION_SNAP,     // H2: explicit lock/snap completion
        ACTION_COMPLETE,    // H3: durable local save/queue completion
        REJECT,             // H4: blocked/invalid operation feedback
        DESTRUCTIVE,        // H5: confirmed destructive completion
    }

    var appHapticsEnabled: Boolean = true

    @Suppress("DEPRECATION")
    private fun systemEnabled(): Boolean =
        Settings.System.getInt(context.contentResolver, Settings.System.HAPTIC_FEEDBACK_ENABLED, 1) != 0

    fun emit(view: View?, event: SemanticEvent, authoredReviewCapture: Boolean = false) {
        if (!appHapticsEnabled || !systemEnabled() || view == null || !view.isAttachedToWindow || !view.isHapticFeedbackEnabled) {
            return
        }
        val vibrator = context.getSystemService(Vibrator::class.java)
        if (authoredReviewCapture && event == SemanticEvent.ACTION_COMPLETE && vibrator?.hasVibrator() == true) {
            val clickSupported = runCatching {
                vibrator.areAllPrimitivesSupported(VibrationEffect.Composition.PRIMITIVE_CLICK)
            }.getOrDefault(false)
            if (clickSupported) {
                val attrs = VibrationAttributes.Builder().setUsage(VibrationAttributes.USAGE_TOUCH).build()
                val effect = VibrationEffect.startComposition()
                    .addPrimitive(VibrationEffect.Composition.PRIMITIVE_CLICK, 0.65f)
                    .addPrimitive(VibrationEffect.Composition.PRIMITIVE_CLICK, 1.0f, 60)
                    .compose()
                vibrator.vibrate(effect, attrs)
                return
            }
        }
        val constant = when (event) {
            SemanticEvent.MICRO_CONFIRM -> HapticFeedbackConstants.CLOCK_TICK
            SemanticEvent.SELECTION_SNAP -> HapticFeedbackConstants.GESTURE_END
            SemanticEvent.ACTION_COMPLETE -> HapticFeedbackConstants.CONFIRM
            SemanticEvent.REJECT -> HapticFeedbackConstants.REJECT
            SemanticEvent.DESTRUCTIVE -> HapticFeedbackConstants.LONG_PRESS
        }
        view.performHapticFeedback(constant)
    }
}
