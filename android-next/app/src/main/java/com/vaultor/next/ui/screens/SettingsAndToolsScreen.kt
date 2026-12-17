package com.vaultor.next.ui.screens

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.EnterTransition
import androidx.compose.animation.ExitTransition
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.HelpOutline
import androidx.compose.material.icons.filled.Animation
import androidx.compose.material.icons.filled.Backup
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.Computer
import androidx.compose.material.icons.filled.Description
import androidx.compose.material.icons.filled.FolderOpen
import androidx.compose.material.icons.filled.History
import androidx.compose.material.icons.filled.Info
import androidx.compose.material.icons.filled.Share
import androidx.compose.material.icons.filled.Spellcheck
import androidx.compose.material.icons.filled.Sync
import androidx.compose.material.icons.filled.Vibration
import androidx.compose.material.icons.filled.Workspaces
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.vaultor.next.BuildConfig
import com.vaultor.next.gateway.WorkspaceDescriptor
import com.vaultor.next.ui.components.VaultorDestinationHeader
import com.vaultor.next.ui.components.VaultorSettingsRow
import com.vaultor.next.ui.components.VaultorSettingsSection
import com.vaultor.next.ui.components.rememberVaultorMotionConfig
import com.vaultor.next.ui.theme.LocalVaultorColors
import com.vaultor.next.ui.theme.AppAccent
import com.vaultor.next.ui.theme.ThemeMode
import com.vaultor.next.ui.theme.semanticColors

/**
 * Grouped Settings & tools root destination (SCR-18 / UI-R4).
 * Replaces the flat unsorted list of mismatched controls in More with grouped native sections,
 * preview theme swatches, single authoritative links to Hosting/Connections/Sync, and parity routes.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun SettingsAndToolsScreen(
    theme: ThemeMode,
    onThemeChange: (ThemeMode) -> Unit,
    appAccent: AppAccent,
    onAppAccentChange: (AppAccent) -> Unit,
    hapticsEnabled: Boolean,
    onHapticsToggle: (Boolean) -> Unit,
    reducedMotionOverride: Boolean,
    onReducedMotionToggle: (Boolean) -> Unit,
    writingLiveEnabled: Boolean,
    writingModeLabel: String,
    activeWorkspace: WorkspaceDescriptor,
    savedHostsCount: Int,
    pendingOfflineCount: Int,
    draftCount: Int,
    hostRunning: Boolean,
    linkedSourcesCount: Int,
    activityCount: Int,
    onOpenWorkspaces: () -> Unit,
    onOpenWritingSettings: () -> Unit,
    onOpenConnections: () -> Unit,
    onOpenSyncAndRecovery: () -> Unit,
    onOpenShareWorkspaces: () -> Unit,
    onOpenLinkedMarkdown: () -> Unit,
    onOpenBackupExport: () -> Unit,
    onOpenActivity: () -> Unit,
    onOpenTestUpdates: () -> Unit,
    onOpenHelpAbout: () -> Unit,
) {
    val c = LocalVaultorColors.current
    val motion = rememberVaultorMotionConfig(reducedMotionOverride)

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(c.canvas),
    ) {
        VaultorDestinationHeader(title = "Settings & tools")

        LazyColumn(
            modifier = Modifier.fillMaxSize().testTag("settings_scroll"),
            contentPadding = PaddingValues(vertical = 12.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            item {
                VaultorSettingsSection(title = "Appearance") {
                    Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        Text("Theme", style = MaterialTheme.typography.titleSmall, color = c.primaryText)
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            ThemeSwatchCard(
                                label = "Light",
                                previewBg = Color(0xFFF8FAFC),
                                previewSurface = Color.White,
                                previewAccent = Color(0xFF2563EB),
                                reduceMotion = motion.reducedMotion,
                                selected = theme == ThemeMode.Light,
                                onClick = { onThemeChange(ThemeMode.Light) },
                                modifier = Modifier.weight(1f).testTag("theme_swatch_light"),
                            )
                            ThemeSwatchCard(
                                label = "Dark",
                                previewBg = Color(0xFF101114),
                                previewSurface = Color(0xFF16181D),
                                previewAccent = Color(0xFF60A5FA),
                                reduceMotion = motion.reducedMotion,
                                selected = theme == ThemeMode.Dark,
                                onClick = { onThemeChange(ThemeMode.Dark) },
                                modifier = Modifier.weight(1f).testTag("theme_swatch_dark"),
                            )
                            ThemeSwatchCard(
                                label = "OLED",
                                previewBg = Color.Black,
                                previewSurface = Color(0xFF0A0A0A),
                                previewAccent = Color(0xFF60A5FA),
                                reduceMotion = motion.reducedMotion,
                                selected = theme == ThemeMode.OLED,
                                onClick = { onThemeChange(ThemeMode.OLED) },
                                modifier = Modifier.weight(1f).testTag("theme_swatch_oled"),
                            )
                        }
                    }

                    Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp)) {
                        Text("App accent", style = MaterialTheme.typography.titleSmall, color = c.primaryText)
                        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            AppAccent.entries.forEach { choice ->
                                val selected = appAccent == choice
                                FilterChip(
                                    selected = selected,
                                    onClick = { onAppAccentChange(choice) },
                                    label = { Text(choice.label) },
                                    leadingIcon = {
                                        if (selected) {
                                            Icon(
                                                Icons.Default.Check,
                                                contentDescription = "${choice.label} selected",
                                                modifier = Modifier.size(16.dp),
                                            )
                                        } else {
                                            Box(Modifier.size(12.dp).background(semanticColors(theme, choice).accent, CircleShape))
                                        }
                                    },
                                    modifier = Modifier.testTag("app_accent_${choice.wire}"),
                                )
                            }
                        }
                    }

                    VaultorSettingsRow(
                        icon = Icons.Default.Animation,
                        title = "Reduce motion",
                        subtitle = "Minimize transitions and screen slides across Vaultor",
                        trailing = {
                            Switch(
                                checked = reducedMotionOverride,
                                onCheckedChange = onReducedMotionToggle,
                            )
                        },
                    )
                    VaultorSettingsRow(
                        icon = Icons.Default.Vibration,
                        title = "Touch feedback (Haptics)",
                        subtitle = "Subtle tactile confirmation for saves and locks; respects OS setting",
                        trailing = {
                            Switch(
                                checked = hapticsEnabled,
                                onCheckedChange = onHapticsToggle,
                            )
                        },
                    )
                }
            }

            item {
                VaultorSettingsSection(title = "Writing Assistant") {
                    VaultorSettingsRow(
                        icon = Icons.Default.Spellcheck,
                        title = "Writing preferences & dictionary",
                        subtitle = "Offline checks powered by Harper · no data leaves device",
                        value = if (writingLiveEnabled) "$writingModeLabel · Live on" else "$writingModeLabel · Manual",
                        onClick = onOpenWritingSettings,
                    )
                }
            }

            item {
                VaultorSettingsSection(title = "Workspaces, Sync & Connections") {
                    VaultorSettingsRow(
                        icon = Icons.Default.Workspaces,
                        title = "Workspaces",
                        subtitle = "Create local workspaces or switch between local and shared spaces",
                        value = activeWorkspace.name,
                        onClick = onOpenWorkspaces,
                    )
                    VaultorSettingsRow(
                        icon = Icons.Default.Computer,
                        title = "Connections",
                        subtitle = "Pair with a code or verify the host fingerprint manually",
                        value = if (savedHostsCount == 0) "None paired" else "$savedHostsCount paired",
                        onClick = onOpenConnections,
                    )
                    VaultorSettingsRow(
                        icon = Icons.Default.Sync,
                        title = "Sync & recovery",
                        subtitle = "Queued offline changes, conflicts, and protected recovery drafts",
                        value = when {
                            pendingOfflineCount > 0 -> "$pendingOfflineCount pending"
                            draftCount > 0 -> "$draftCount draft${if (draftCount == 1) "" else "s"}"
                            else -> "Synced"
                        },
                        onClick = onOpenSyncAndRecovery,
                    )
                    VaultorSettingsRow(
                        icon = Icons.Default.Share,
                        title = "Share workspaces (Hosting)",
                        subtitle = "Let authorized devices connect over Wi-Fi; controlled in Hosting screen",
                        value = if (hostRunning) "On" else "Off",
                        onClick = onOpenShareWorkspaces,
                    )
                }
            }

            item {
                VaultorSettingsSection(title = "Files, Backups & History") {
                    VaultorSettingsRow(
                        icon = Icons.Default.Description,
                        title = "Linked Markdown files",
                        subtitle = "Open and explicitly save external .md documents via Android Storage Access",
                        value = if (linkedSourcesCount == 0) "None" else "$linkedSourcesCount linked",
                        onClick = onOpenLinkedMarkdown,
                    )
                    VaultorSettingsRow(
                        icon = Icons.Default.Backup,
                        title = "Import, export & backups",
                        subtitle = "Portable workspace ZIP backups, safe restore, and Markdown import",
                        onClick = onOpenBackupExport,
                    )
                    VaultorSettingsRow(
                        icon = Icons.Default.History,
                        title = "Activity log",
                        subtitle = "Recent syncs, exports, backups, and linked file saves",
                        value = if (activityCount > 0) "$activityCount" else null,
                        onClick = onOpenActivity,
                    )
                }
            }

            item {
                VaultorSettingsSection(title = "Support & About") {
                    if (BuildConfig.TEST_UPDATE_MANIFEST.isNotBlank()) {
                        VaultorSettingsRow(
                            icon = Icons.Default.Info,
                            title = "Test updates",
                            subtitle = "Check and install a verified Android test build",
                            onClick = onOpenTestUpdates,
                        )
                    }
                    VaultorSettingsRow(
                        icon = Icons.AutoMirrored.Filled.HelpOutline,
                        title = "Help & offline guide",
                        subtitle = "Keyboard shortcuts, sync conflicts, highlights, and hosting basics",
                        onClick = onOpenHelpAbout,
                    )
                    VaultorSettingsRow(
                        icon = Icons.Default.Info,
                        title = "About Vaultor Android Next",
                        subtitle = "v${BuildConfig.VERSION_NAME} (${BuildConfig.VERSION_CODE}) · Isolated .next experimental build",
                        onClick = onOpenHelpAbout,
                    )
                }
            }
        }
    }
}

@Composable
private fun ThemeSwatchCard(
    label: String,
    previewBg: Color,
    previewSurface: Color,
    previewAccent: Color,
    selected: Boolean,
    reduceMotion: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val c = LocalVaultorColors.current
    Column(
        modifier = modifier
            .clip(RoundedCornerShape(12.dp))
            .background(if (selected) c.accentContainer else c.subtleSurface)
            .border(
                width = if (selected) 2.dp else 1.dp,
                color = if (selected) c.accent else c.divider,
                shape = RoundedCornerShape(12.dp),
            )
            .semantics { this.selected = selected }
            .clickable(onClick = onClick)
            .padding(10.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .height(44.dp)
                .clip(RoundedCornerShape(8.dp))
                .background(previewBg)
                .border(1.dp, c.controlOutline, RoundedCornerShape(8.dp))
                .padding(6.dp),
        ) {
            Box(
                modifier = Modifier
                    .fillMaxWidth(0.7f)
                    .height(14.dp)
                    .clip(RoundedCornerShape(4.dp))
                    .background(previewSurface),
            )
            Box(
                modifier = Modifier
                    .align(Alignment.BottomEnd)
                    .size(12.dp)
                    .clip(CircleShape)
                    .background(previewAccent),
            )
        }
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
            ThemeSelectionCheck(selected, reduceMotion, c.accent)
            Text(
                text = label,
                style = MaterialTheme.typography.labelLarge,
                fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Medium,
                color = if (selected) c.onAccentContainer else c.primaryText,
            )
        }
    }
}

@Composable
private fun ThemeSelectionCheck(selected: Boolean, reduceMotion: Boolean, tint: Color) {
    Box(Modifier.size(15.dp), contentAlignment = Alignment.Center) {
        AnimatedVisibility(
            visible = selected,
            enter = if (reduceMotion) EnterTransition.None else
                fadeIn(tween(180)) + scaleIn(tween(180), initialScale = 0.6f),
            exit = if (reduceMotion) ExitTransition.None else fadeOut(tween(110)),
        ) {
            Icon(Icons.Default.Check, contentDescription = null, tint = tint, modifier = Modifier.size(15.dp))
        }
    }
}
