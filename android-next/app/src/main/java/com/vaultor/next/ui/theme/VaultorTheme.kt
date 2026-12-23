package com.vaultor.next.ui.theme

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.ColorScheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import com.vaultor.next.ui.components.VaultorMotionConfig
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

enum class ThemeMode(val label: String, val jsName: String, val isDark: Boolean) {
    Light("Light", "light", false),
    Dark("Dark", "dark", true),
    OLED("OLED", "oled", true);

    companion object {
        fun fromWire(value: String?): ThemeMode =
            entries.firstOrNull { it.jsName.equals(value, ignoreCase = true) || it.name.equals(value, ignoreCase = true) }
                ?: OLED
    }
}

enum class AppAccent(val wire: String, val label: String) {
    Blue("blue", "Blue"),
    Teal("teal", "Teal"),
    Violet("violet", "Violet");

    companion object {
        fun fromWire(value: String?): AppAccent = entries.firstOrNull { it.wire == value } ?: Blue
    }
}

@Immutable
data class VaultorSemanticColors(
    val canvas: Color,
    val contentSurface: Color,
    val subtleSurface: Color,
    val overlaySurface: Color,
    val primaryText: Color,
    val secondaryText: Color,
    val divider: Color,
    val controlOutline: Color,
    val accent: Color,
    val accentContainer: Color,
    val onAccentContainer: Color,
    val success: Color,
    val successContainer: Color,
    val warning: Color,
    val warningContainer: Color,
    val error: Color,
    val errorContainer: Color,
    val isDark: Boolean,
    val isOled: Boolean,
)

private val LightSemantic = VaultorSemanticColors(
    canvas = Color(0xFFF8FAFC),
    contentSurface = Color(0xFFFFFFFF),
    subtleSurface = Color(0xFFF1F5F9),
    overlaySurface = Color(0xFFFFFFFF),
    primaryText = Color(0xFF0F172A),
    secondaryText = Color(0xFF475569),
    divider = Color(0xFFE2E8F0),
    controlOutline = Color(0xFF64748B),
    accent = Color(0xFF2563EB),
    accentContainer = Color(0xFFDBEAFE),
    onAccentContainer = Color(0xFF1D4ED8),
    success = Color(0xFF166534),
    successContainer = Color(0xFFDCFCE7),
    warning = Color(0xFF92400E),
    warningContainer = Color(0xFFFEF3C7),
    error = Color(0xFFB91C1C),
    errorContainer = Color(0xFFFEE2E2),
    isDark = false,
    isOled = false,
)

private val DarkSemantic = VaultorSemanticColors(
    canvas = Color(0xFF101114),
    contentSurface = Color(0xFF16181D),
    subtleSurface = Color(0xFF1E2128),
    overlaySurface = Color(0xFF20232A),
    primaryText = Color(0xFFF1F5F9),
    secondaryText = Color(0xFFA1ACBC),
    divider = Color(0xFF2E333E),
    controlOutline = Color(0xFF738195),
    accent = Color(0xFF60A5FA),
    accentContainer = Color(0xFF152D4D),
    onAccentContainer = Color(0xFFBFDBFE),
    success = Color(0xFF86EFAC),
    successContainer = Color(0xFF11291D),
    warning = Color(0xFFFCD34D),
    warningContainer = Color(0xFF2D210B),
    error = Color(0xFFFCA5A5),
    errorContainer = Color(0xFF361419),
    isDark = true,
    isOled = false,
)

private val OledSemantic = VaultorSemanticColors(
    canvas = Color(0xFF000000),
    contentSurface = Color(0xFF000000),
    subtleSurface = Color(0xFF101217),
    overlaySurface = Color(0xFF16191F),
    primaryText = Color(0xFFF8FAFC),
    secondaryText = Color(0xFFA1ACBC),
    divider = Color(0xFF20242D),
    controlOutline = Color(0xFF738195),
    accent = Color(0xFF60A5FA),
    accentContainer = Color(0xFF10233D),
    onAccentContainer = Color(0xFFBFDBFE),
    success = Color(0xFF86EFAC),
    successContainer = Color(0xFF0B1F15),
    warning = Color(0xFFFCD34D),
    warningContainer = Color(0xFF251A07),
    error = Color(0xFFFCA5A5),
    errorContainer = Color(0xFF2B1014),
    isDark = true,
    isOled = true,
)

internal fun semanticColors(mode: ThemeMode, accent: AppAccent): VaultorSemanticColors {
    val base = when (mode) {
        ThemeMode.Light -> LightSemantic
        ThemeMode.Dark -> DarkSemantic
        ThemeMode.OLED -> OledSemantic
    }
    return when (accent) {
        AppAccent.Blue -> base
        AppAccent.Teal -> if (mode.isDark) {
            base.copy(accent = Color(0xFF5EEAD4), accentContainer = Color(0xFF123A35), onAccentContainer = Color(0xFF99F6E4))
        } else {
            base.copy(accent = Color(0xFF0F766E), accentContainer = Color(0xFFCCFBF1), onAccentContainer = Color(0xFF115E59))
        }
        AppAccent.Violet -> if (mode.isDark) {
            base.copy(accent = Color(0xFFC4B5FD), accentContainer = Color(0xFF312659), onAccentContainer = Color(0xFFEDE9FE))
        } else {
            base.copy(accent = Color(0xFF6D28D9), accentContainer = Color(0xFFEDE9FE), onAccentContainer = Color(0xFF5B21B6))
        }
    }
}

private fun buildLightColorScheme(s: VaultorSemanticColors): ColorScheme = lightColorScheme(
    primary = s.accent,
    onPrimary = Color(0xFFFFFFFF),
    primaryContainer = s.accentContainer,
    onPrimaryContainer = s.onAccentContainer,
    secondary = Color(0xFF334155),
    onSecondary = Color(0xFFFFFFFF),
    secondaryContainer = s.accentContainer,
    onSecondaryContainer = s.onAccentContainer,
    tertiary = Color(0xFF1E40AF),
    onTertiary = Color(0xFFFFFFFF),
    tertiaryContainer = s.subtleSurface,
    onTertiaryContainer = s.primaryText,
    background = s.canvas,
    onBackground = s.primaryText,
    surface = s.contentSurface,
    onSurface = s.primaryText,
    surfaceVariant = s.subtleSurface,
    onSurfaceVariant = s.secondaryText,
    surfaceTint = Color.Transparent,
    surfaceContainerLowest = s.contentSurface,
    surfaceContainerLow = s.canvas,
    surfaceContainer = s.subtleSurface,
    surfaceContainerHigh = s.subtleSurface,
    surfaceContainerHighest = Color(0xFFE2E8F0),
    outline = s.controlOutline,
    outlineVariant = s.divider,
    inverseSurface = Color(0xFF0F172A),
    inverseOnSurface = Color(0xFFF8FAFC),
    inversePrimary = Color(0xFF93C5FD),
    error = s.error,
    onError = Color(0xFFFFFFFF),
    errorContainer = s.errorContainer,
    onErrorContainer = s.error,
    scrim = Color(0xFF020617),
)

private fun buildDarkColorScheme(s: VaultorSemanticColors): ColorScheme = darkColorScheme(
    primary = s.accent,
    onPrimary = if (s.isOled) Color(0xFF000000) else Color(0xFF0B1120),
    primaryContainer = s.accentContainer,
    onPrimaryContainer = s.onAccentContainer,
    secondary = s.secondaryText,
    onSecondary = Color(0xFF0B1120),
    secondaryContainer = s.accentContainer,
    onSecondaryContainer = s.onAccentContainer,
    tertiary = Color(0xFF93C5FD),
    onTertiary = Color(0xFF0B1120),
    tertiaryContainer = s.subtleSurface,
    onTertiaryContainer = s.primaryText,
    background = s.canvas,
    onBackground = s.primaryText,
    surface = s.contentSurface,
    onSurface = s.primaryText,
    surfaceVariant = s.subtleSurface,
    onSurfaceVariant = s.secondaryText,
    surfaceTint = Color.Transparent,
    surfaceContainerLowest = s.canvas,
    surfaceContainerLow = s.contentSurface,
    surfaceContainer = s.subtleSurface,
    surfaceContainerHigh = s.overlaySurface,
    surfaceContainerHighest = if (s.isOled) Color(0xFF1C2029) else Color(0xFF282C36),
    outline = s.controlOutline,
    outlineVariant = s.divider,
    inverseSurface = Color(0xFFF1F5F9),
    inverseOnSurface = Color(0xFF0F172A),
    inversePrimary = Color(0xFF2563EB),
    error = s.error,
    onError = Color(0xFF2B070B),
    errorContainer = s.errorContainer,
    onErrorContainer = s.error,
    scrim = Color(0xFF000000),
)

private val VaultorTypography = Typography(
    headlineSmall = TextStyle(fontSize = 24.sp, lineHeight = 30.sp, fontWeight = FontWeight.SemiBold),
    titleLarge = TextStyle(fontSize = 24.sp, lineHeight = 30.sp, fontWeight = FontWeight.SemiBold),
    titleMedium = TextStyle(fontSize = 17.sp, lineHeight = 24.sp, fontWeight = FontWeight.SemiBold),
    titleSmall = TextStyle(fontSize = 15.sp, lineHeight = 22.sp, fontWeight = FontWeight.SemiBold),
    bodyLarge = TextStyle(fontSize = 16.sp, lineHeight = 24.sp, fontWeight = FontWeight.Normal),
    bodyMedium = TextStyle(fontSize = 15.sp, lineHeight = 22.sp, fontWeight = FontWeight.Normal),
    bodySmall = TextStyle(fontSize = 13.sp, lineHeight = 18.sp, fontWeight = FontWeight.Normal),
    labelLarge = TextStyle(fontSize = 14.sp, lineHeight = 20.sp, fontWeight = FontWeight.Medium),
    labelMedium = TextStyle(fontSize = 12.sp, lineHeight = 16.sp, fontWeight = FontWeight.Medium),
    labelSmall = TextStyle(fontSize = 11.sp, lineHeight = 15.sp, fontWeight = FontWeight.Medium),
)

private val VaultorShapes = Shapes(
    extraSmall = RoundedCornerShape(8.dp),
    small = RoundedCornerShape(8.dp),
    medium = RoundedCornerShape(10.dp),
    large = RoundedCornerShape(16.dp),
    extraLarge = RoundedCornerShape(20.dp),
)

val LocalVaultorColors = staticCompositionLocalOf { OledSemantic }

object VaultorTokens {
    val space4 = 4.dp
    val space8 = 8.dp
    val space12 = 12.dp
    val space16 = 16.dp
    val space20 = 20.dp
    val space24 = 24.dp
    val space32 = 32.dp
    val minTouchTarget = 48.dp
    val editorExpandedMaxWidth = 720.dp
    val railBreakpoint = 600.dp
    val twoPaneBreakpoint = 840.dp
}

// Keep foregrounds and semantic colors on the destination palette throughout the transition.
internal fun arrivalSurfaces(colors: VaultorSemanticColors, progress: Float): VaultorSemanticColors {
    val amount = (1f - progress) * if (colors.isDark) 0.05f else 0.18f
    if (amount == 0f) return colors
    fun brighten(color: Color): Color = Color(
        red = color.red + (1f - color.red) * amount,
        green = color.green + (1f - color.green) * amount,
        blue = color.blue + (1f - color.blue) * amount,
    )
    return colors.copy(
        canvas = brighten(colors.canvas),
        contentSurface = brighten(colors.contentSurface),
        subtleSurface = brighten(colors.subtleSurface),
        overlaySurface = brighten(colors.overlaySurface),
    )
}

@Composable
fun VaultorTheme(
    mode: ThemeMode,
    accent: AppAccent = AppAccent.Blue,
    motion: VaultorMotionConfig,
    content: @Composable () -> Unit,
) {
    val previousMode = remember { mutableStateOf(mode) }
    val arrival = remember(mode) {
        Animatable(if (mode == previousMode.value || motion.reducedMotion) 1f else 0f)
    }
    LaunchedEffect(arrival, motion.reducedMotion) {
        previousMode.value = mode
        if (motion.reducedMotion) arrival.snapTo(1f)
        else if (arrival.value < 1f) arrival.animateTo(1f, tween(180, easing = motion.standardEasing))
    }
    val target = semanticColors(mode, accent)
    val semantic = if (motion.reducedMotion) target else arrivalSurfaces(target, arrival.value)
    val colors = when (mode) {
        ThemeMode.Light -> buildLightColorScheme(semantic)
        ThemeMode.Dark, ThemeMode.OLED -> buildDarkColorScheme(semantic)
    }
    CompositionLocalProvider(LocalVaultorColors provides semantic) {
        MaterialTheme(
            colorScheme = colors,
            typography = VaultorTypography,
            shapes = VaultorShapes,
            content = content,
        )
    }
}
