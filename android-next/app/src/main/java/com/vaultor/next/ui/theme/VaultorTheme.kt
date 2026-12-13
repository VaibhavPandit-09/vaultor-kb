package com.vaultor.next.ui.theme

import android.app.Activity
import androidx.compose.material3.ColorScheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.SideEffect
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.sp
import androidx.core.view.WindowCompat

enum class ThemeMode(val label: String, val jsName: String, val darkChrome: Boolean) {
    Light("Light", "light", false),
    Dark("Dark", "dark", true),
    Oled("OLED", "oled", true),
}

private val VaultorLightColors: ColorScheme = lightColorScheme(
    primary = Color(0xFF2563EB),
    onPrimary = Color.White,
    primaryContainer = Color(0xFFDBEAFE),
    onPrimaryContainer = Color(0xFF1E3A8A),
    background = Color(0xFFFFFFFF),
    onBackground = Color(0xFF18181B),
    surface = Color(0xFFFFFFFF),
    onSurface = Color(0xFF18181B),
    surfaceVariant = Color(0xFFF4F4F5),
    onSurfaceVariant = Color(0xFF52525B),
    outline = Color(0xFFE4E4E7),
    outlineVariant = Color(0xFFE4E4E7),
)

private val VaultorDarkColors: ColorScheme = darkColorScheme(
    primary = Color(0xFF60A5FA),
    onPrimary = Color(0xFF0B1220),
    primaryContainer = Color(0xFF1E3A8A),
    onPrimaryContainer = Color(0xFFDBEAFE),
    background = Color(0xFF101114),
    onBackground = Color(0xFFF4F4F5),
    surface = Color(0xFF101114),
    onSurface = Color(0xFFF4F4F5),
    surfaceVariant = Color(0xFF1C1E24),
    onSurfaceVariant = Color(0xFFA1A1AA),
    outline = Color(0xFF27272A),
    outlineVariant = Color(0xFF27272A),
)

private val VaultorOledColors: ColorScheme = darkColorScheme(
    primary = Color(0xFF60A5FA),
    onPrimary = Color.Black,
    primaryContainer = Color(0xFF172554),
    onPrimaryContainer = Color(0xFFDBEAFE),
    background = Color.Black,
    onBackground = Color(0xFFF4F4F5),
    surface = Color.Black,
    onSurface = Color(0xFFF4F4F5),
    surfaceVariant = Color(0xFF0D0E11),
    onSurfaceVariant = Color(0xFFA1A1AA),
    outline = Color(0xFF1F2026),
    outlineVariant = Color(0xFF1F2026),
)

private val VaultorTypography = Typography(
    titleLarge = TextStyle(fontSize = 20.sp, lineHeight = 26.sp, fontWeight = FontWeight.SemiBold),
    titleMedium = TextStyle(fontSize = 16.sp, lineHeight = 22.sp, fontWeight = FontWeight.SemiBold),
    bodyLarge = TextStyle(fontSize = 16.sp, lineHeight = 24.sp),
    bodyMedium = TextStyle(fontSize = 14.sp, lineHeight = 20.sp),
    labelMedium = TextStyle(fontSize = 12.sp, lineHeight = 16.sp, fontWeight = FontWeight.Medium),
    labelSmall = TextStyle(fontSize = 11.sp, lineHeight = 14.sp, fontWeight = FontWeight.Medium),
)

/** Applies Vaultor Light, Dark (#101114), or genuine OLED (#000000) tokens and system bar polarity. */
@Composable
fun VaultorTheme(
    mode: ThemeMode,
    content: @Composable () -> Unit,
) {
    val scheme = when (mode) {
        ThemeMode.Light -> VaultorLightColors
        ThemeMode.Dark -> VaultorDarkColors
        ThemeMode.Oled -> VaultorOledColors
    }
    val view = LocalView.current
    if (!view.isInEditMode) {
        SideEffect {
            val window = (view.context as? Activity)?.window ?: return@SideEffect
            val insets = WindowCompat.getInsetsController(window, view)
            insets.isAppearanceLightStatusBars = !mode.darkChrome
            insets.isAppearanceLightNavigationBars = !mode.darkChrome
        }
    }
    MaterialTheme(
        colorScheme = scheme,
        typography = VaultorTypography,
        content = content,
    )
}
