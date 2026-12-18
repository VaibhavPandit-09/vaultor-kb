package com.vaultor.next.ui.components

import android.database.ContentObserver
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import androidx.compose.animation.AnimatedContentTransitionScope
import androidx.compose.animation.ContentTransform
import androidx.compose.animation.EnterTransition
import androidx.compose.animation.ExitTransition
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.animation.core.FiniteAnimationSpec
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.animation.togetherWith
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.Dp

@Immutable
data class VaultorMotionConfig(
    val reducedMotion: Boolean,
) {
    val standardEasing = CubicBezierEasing(0.2f, 0.0f, 0.0f, 1.0f)
    val emphasizedDecelerate = CubicBezierEasing(0.05f, 0.7f, 0.1f, 1.0f)
    val accelerateExit = CubicBezierEasing(0.3f, 0.0f, 1.0f, 1.0f)

    fun <T> tabSpec(): FiniteAnimationSpec<T> =
        if (reducedMotion) snap() else tween(durationMillis = 160, easing = standardEasing)

    fun <T> forwardSpec(): FiniteAnimationSpec<T> =
        if (reducedMotion) snap() else tween(durationMillis = 240, easing = emphasizedDecelerate)

    fun <T> exitSpec(): FiniteAnimationSpec<T> =
        if (reducedMotion) snap() else tween(durationMillis = 180, easing = accelerateExit)

    fun <T> selectionSpec(): FiniteAnimationSpec<T> =
        if (reducedMotion) snap() else tween(durationMillis = 140, easing = standardEasing)

    fun tabContentTransform(): ContentTransform =
        if (reducedMotion) {
            EnterTransition.None togetherWith ExitTransition.None
        } else {
            (fadeIn(tween(210, easing = standardEasing)) +
                slideInVertically(tween(210, easing = emphasizedDecelerate)) { it / 30 }) togetherWith
                fadeOut(tween(140, easing = accelerateExit))
        }

    fun sharedAxisForwardTransform(): ContentTransform =
        if (reducedMotion) {
            EnterTransition.None togetherWith ExitTransition.None
        } else {
            (fadeIn(tween(240, easing = emphasizedDecelerate)) +
                slideInHorizontally(tween(240, easing = emphasizedDecelerate)) { it / 18 }) togetherWith
                (fadeOut(tween(160, easing = accelerateExit)) +
                    slideOutHorizontally(tween(180, easing = accelerateExit)) { -it / 24 })
        }

    fun sharedAxisBackTransform(): ContentTransform =
        if (reducedMotion) {
            EnterTransition.None togetherWith ExitTransition.None
        } else {
            (fadeIn(tween(220, easing = emphasizedDecelerate)) +
                slideInHorizontally(tween(220, easing = emphasizedDecelerate)) { -it / 18 }) togetherWith
                (fadeOut(tween(160, easing = accelerateExit)) +
                    slideOutHorizontally(tween(180, easing = accelerateExit)) { it / 16 })
        }
}

/** Moves only the incoming scene. In particular, a pooled editor is never drawn twice. */
@Composable
fun VaultorMotionConfig.sceneArrival(scene: Any, offset: Dp, enabled: Boolean = true): Modifier {
    val progress = remember(scene, enabled) { Animatable(if (reducedMotion || !enabled) 1f else 0f) }
    LaunchedEffect(progress, reducedMotion) {
        if (reducedMotion) progress.snapTo(1f)
        else if (enabled && progress.value < 1f) progress.animateTo(1f, forwardSpec())
    }
    if (reducedMotion || !enabled) return Modifier
    return Modifier.graphicsLayer {
        translationX = offset.toPx() * (1f - progress.value)
        alpha = 0.78f + 0.22f * progress.value
    }
}

@Composable
fun rememberVaultorMotionConfig(userReduceOverride: Boolean): VaultorMotionConfig {
    val resolver = LocalContext.current.contentResolver
    fun animationsOff(): Boolean =
        runCatching {
            Settings.Global.getFloat(resolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f) == 0f
        }.getOrDefault(false)
    var systemZero by remember(resolver) { mutableStateOf(animationsOff()) }
    DisposableEffect(resolver) {
        val observer = object : ContentObserver(Handler(Looper.getMainLooper())) {
            override fun onChange(selfChange: Boolean) {
                systemZero = animationsOff()
            }
        }
        resolver.registerContentObserver(Settings.Global.getUriFor(Settings.Global.ANIMATOR_DURATION_SCALE), false, observer)
        systemZero = animationsOff()
        onDispose { resolver.unregisterContentObserver(observer) }
    }
    return remember(userReduceOverride, systemZero) {
        VaultorMotionConfig(reducedMotion = userReduceOverride || systemZero)
    }
}
