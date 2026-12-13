package com.vaultor.next.ui.components

import androidx.compose.animation.animateColorAsState
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.ArrowDropDown
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.ChevronRight
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material.icons.filled.Search
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.vaultor.next.ui.theme.LocalVaultorColors
import com.vaultor.next.ui.theme.VaultorTokens
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter

enum class StatusTone { Neutral, Accent, Success, Warning, Error }

val CANONICAL_HIGHLIGHT_COLORS = listOf(
    Triple("yellow", "Yellow", Color(0xFFFDE68A)),
    Triple("green", "Green", Color(0xFFBBF7D0)),
    Triple("blue", "Blue", Color(0xFFBFDBFE)),
    Triple("red", "Red", Color(0xFFFECACA)),
    Triple("orange", "Orange", Color(0xFFFED7AA)),
    Triple("purple", "Purple", Color(0xFFE9D5FF)),
    Triple("pink", "Pink", Color(0xFFFBCFE8)),
    Triple("gray", "Gray", Color(0xFFE5E7EB)),
)

val CANONICAL_TEXT_COLORS_LIGHT = listOf(
    Triple("yellow", "Amber", Color(0xFF854D0E)),
    Triple("green", "Green", Color(0xFF166534)),
    Triple("blue", "Blue", Color(0xFF1D4ED8)),
    Triple("red", "Red", Color(0xFFB91C1C)),
    Triple("orange", "Orange", Color(0xFF9A3412)),
    Triple("purple", "Purple", Color(0xFF7E22CE)),
    Triple("pink", "Pink", Color(0xFF9D174D)),
    Triple("gray", "Slate", Color(0xFF4B5563)),
)

fun highlightSwatchColor(id: String): Color =
    CANONICAL_HIGHLIGHT_COLORS.firstOrNull { it.first == id }?.third ?: Color(0xFFFDE68A)

fun textSwatchColor(id: String, isDark: Boolean): Color =
    if (isDark) highlightSwatchColor(id)
    else CANONICAL_TEXT_COLORS_LIGHT.firstOrNull { it.first == id }?.third ?: Color(0xFF1D4ED8)

fun formatVaultorRelativeTime(rawIso: String?): String {
    if (rawIso.isNullOrBlank()) return ""
    return runCatching {
        val instant = Instant.parse(rawIso.trim())
        val zone = ZoneId.systemDefault()
        val zdt = instant.atZone(zone)
        val today = LocalDate.now(zone)
        val date = zdt.toLocalDate()
        val timePart = zdt.format(DateTimeFormatter.ofPattern("HH:mm"))
        when (date) {
            today -> "Today · $timePart"
            today.minusDays(1) -> "Yesterday · $timePart"
            else -> if (date.year == today.year) {
                zdt.format(DateTimeFormatter.ofPattern("MMM d"))
            } else {
                zdt.format(DateTimeFormatter.ofPattern("MMM d, yyyy"))
            }
        }
    }.getOrDefault("")
}

@Composable
fun VaultorStatusBadge(
    label: String,
    tone: StatusTone = StatusTone.Neutral,
    modifier: Modifier = Modifier,
    onClick: (() -> Unit)? = null,
) {
    val c = LocalVaultorColors.current
    val (bg, fg, dot) = when (tone) {
        StatusTone.Neutral -> Triple(c.subtleSurface, c.secondaryText, c.controlOutline)
        StatusTone.Accent -> Triple(c.accentContainer, c.onAccentContainer, c.accent)
        StatusTone.Success -> Triple(c.successContainer, c.success, c.success)
        StatusTone.Warning -> Triple(c.warningContainer, c.warning, c.warning)
        StatusTone.Error -> Triple(c.errorContainer, c.error, c.error)
    }
    Row(
        verticalAlignment = Alignment.CenterVertically,
        modifier = modifier
            .clip(RoundedCornerShape(8.dp))
            .background(bg)
            .then(
                if (onClick != null) Modifier.clickable(onClick = onClick) else Modifier,
            )
            .padding(horizontal = 8.dp, vertical = 4.dp),
    ) {
        Box(
            Modifier
                .size(7.dp)
                .clip(CircleShape)
                .background(dot),
        )
        Spacer(Modifier.width(6.dp))
        Text(
            text = label,
            style = MaterialTheme.typography.labelMedium,
            color = fg,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

/**
 * Unified destination header:
 * Row 1: Destination title (24sp semibold) + trailing crisp action icons (>=48dp targets).
 * Row 2 (optional): Workspace switch trigger + live connection/sync badge.
 */
@Composable
fun VaultorDestinationHeader(
    title: String,
    workspaceName: String? = null,
    statusLabel: String? = null,
    statusTone: StatusTone = StatusTone.Neutral,
    onWorkspaceClick: (() -> Unit)? = null,
    onStatusClick: (() -> Unit)? = null,
    navigationIcon: (@Composable () -> Unit)? = null,
    actions: @Composable RowScope.() -> Unit = {},
) {
    val c = LocalVaultorColors.current
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .background(c.canvas)
            .statusBarsPadding()
            .padding(horizontal = 16.dp, vertical = 10.dp),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            if (navigationIcon != null) {
                navigationIcon()
                Spacer(Modifier.width(4.dp))
            }
            Text(
                text = title,
                style = MaterialTheme.typography.headlineSmall,
                color = c.primaryText,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f),
            )
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(2.dp),
                content = actions,
            )
        }
        if (workspaceName != null || statusLabel != null) {
            Spacer(Modifier.height(6.dp))
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                if (workspaceName != null) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        modifier = Modifier
                            .weight(1f, fill = false)
                            .defaultMinSize(minHeight = 48.dp)
                            .clip(RoundedCornerShape(8.dp))
                            .then(
                                if (onWorkspaceClick != null) {
                                    Modifier.clickable(
                                        role = Role.Button,
                                        onClick = onWorkspaceClick,
                                    )
                                } else Modifier,
                            )
                            .padding(end = 8.dp, top = 4.dp, bottom = 4.dp),
                    ) {
                        Text(
                            text = workspaceName,
                            modifier = Modifier.weight(1f, fill = false),
                            style = MaterialTheme.typography.labelLarge,
                            color = c.accent,
                            maxLines = 2,
                            overflow = TextOverflow.Ellipsis,
                        )
                        if (onWorkspaceClick != null) {
                            Spacer(Modifier.width(2.dp))
                            Icon(
                                Icons.Default.ArrowDropDown,
                                contentDescription = "Switch workspace",
                                tint = c.accent,
                                modifier = Modifier.size(18.dp),
                            )
                        }
                    }
                }
                if (statusLabel != null) {
                    VaultorStatusBadge(
                        label = statusLabel,
                        tone = statusTone,
                        onClick = onStatusClick,
                    )
                }
            }
        }
    }
}

@Composable
fun VaultorSearchBar(
    query: String,
    onQueryChange: (String) -> Unit,
    placeholder: String = "Search notes and files",
    modifier: Modifier = Modifier,
    trailingContent: (@Composable () -> Unit)? = null,
) {
    val c = LocalVaultorColors.current
    Row(
        modifier = modifier
            .fillMaxWidth()
            .defaultMinSize(minHeight = 48.dp)
            .clip(RoundedCornerShape(10.dp))
            .background(c.subtleSurface)
            .border(1.dp, c.divider, RoundedCornerShape(10.dp))
            .padding(horizontal = 12.dp, vertical = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(
            imageVector = Icons.Default.Search,
            contentDescription = null,
            tint = c.secondaryText,
            modifier = Modifier.size(20.dp),
        )
        Spacer(Modifier.width(8.dp))
        Box(
            modifier = Modifier.weight(1f),
            contentAlignment = Alignment.CenterStart,
        ) {
            if (query.isEmpty()) {
                Text(
                    text = placeholder,
                    style = MaterialTheme.typography.bodyMedium,
                    color = c.secondaryText,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            BasicTextField(
                value = query,
                onValueChange = onQueryChange,
                singleLine = true,
                textStyle = MaterialTheme.typography.bodyMedium.copy(color = c.primaryText),
                cursorBrush = SolidColor(c.accent),
                modifier = Modifier.fillMaxWidth(),
            )
        }
        if (query.isNotEmpty()) {
            IconButton(
                onClick = { onQueryChange("") },
                modifier = Modifier.size(40.dp),
            ) {
                Icon(
                    imageVector = Icons.Default.Close,
                    contentDescription = "Clear search",
                    tint = c.secondaryText,
                    modifier = Modifier.size(18.dp),
                )
            }
        }
        if (trailingContent != null) {
            trailingContent()
        }
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
fun VaultorResourceRow(
    title: String,
    subtitle: String,
    modifier: Modifier = Modifier,
    leadingIcon: ImageVector? = null,
    badges: List<String> = emptyList(),
    tags: List<String> = emptyList(),
    selected: Boolean = false,
    onClick: () -> Unit,
    onLongClick: (() -> Unit)? = null,
    overflowMenu: (@Composable () -> Unit)? = null,
    excerpt: AnnotatedString? = null,
) {
    val c = LocalVaultorColors.current
    val rowBg by animateColorAsState(
        targetValue = if (selected) c.accentContainer.copy(alpha = 0.45f) else c.contentSurface,
        label = "rowBg",
    )
    Column(
        modifier = modifier
            .fillMaxWidth()
            .background(rowBg)
            .combinedClickable(
                onClick = onClick,
                onLongClick = onLongClick,
            ),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .defaultMinSize(minHeight = 60.dp)
                .padding(start = 16.dp, end = 6.dp, top = 10.dp, bottom = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            if (leadingIcon != null) {
                Icon(
                    imageVector = leadingIcon,
                    contentDescription = null,
                    tint = if (selected) c.accent else c.secondaryText,
                    modifier = Modifier.size(20.dp),
                )
                Spacer(Modifier.width(12.dp))
            }
            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                Text(
                    text = title.ifBlank { "Untitled note" },
                    style = MaterialTheme.typography.bodyLarge.copy(fontWeight = FontWeight.Medium),
                    color = c.primaryText,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
                if (excerpt != null || subtitle.isNotBlank()) {
                    Text(
                        text = excerpt ?: AnnotatedString(subtitle),
                        style = MaterialTheme.typography.bodySmall,
                        color = c.secondaryText,
                        maxLines = if (excerpt == null) 1 else 2,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
                if (badges.isNotEmpty() || tags.isNotEmpty()) {
                    val visibleTags = tags.take(2)
                    val extraCount = (tags.size - 2).coerceAtLeast(0)
                    Row(
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        modifier = Modifier.padding(top = 2.dp),
                    ) {
                        badges.forEach { b ->
                            Text(
                                text = b,
                                style = MaterialTheme.typography.labelSmall,
                                color = c.onAccentContainer,
                                modifier = Modifier
                                    .clip(RoundedCornerShape(6.dp))
                                    .background(c.accentContainer)
                                    .padding(horizontal = 6.dp, vertical = 2.dp),
                            )
                        }
                        visibleTags.forEach { t ->
                            Text(
                                text = "#$t",
                                style = MaterialTheme.typography.labelSmall,
                                color = c.secondaryText,
                                modifier = Modifier
                                    .clip(RoundedCornerShape(6.dp))
                                    .background(c.subtleSurface)
                                    .padding(horizontal = 6.dp, vertical = 2.dp),
                            )
                        }
                        if (extraCount > 0) {
                            Text(
                                text = "+$extraCount",
                                style = MaterialTheme.typography.labelSmall,
                                color = c.secondaryText,
                            )
                        }
                    }
                }
            }
            if (overflowMenu != null) {
                Box {
                    overflowMenu()
                }
            }
        }
        HorizontalDivider(color = c.divider, thickness = 0.75.dp)
    }
}

@Composable
fun VaultorEmptyState(
    icon: ImageVector,
    title: String,
    message: String,
    modifier: Modifier = Modifier,
    primaryLabel: String? = null,
    onPrimaryClick: (() -> Unit)? = null,
    secondaryLabel: String? = null,
    onSecondaryClick: (() -> Unit)? = null,
) {
    val c = LocalVaultorColors.current
    Column(
        modifier = modifier
            .fillMaxWidth()
            .padding(horizontal = 24.dp, vertical = 32.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Box(
            modifier = Modifier
                .size(48.dp)
                .clip(RoundedCornerShape(12.dp))
                .background(c.subtleSurface)
                .border(1.dp, c.divider, RoundedCornerShape(12.dp)),
            contentAlignment = Alignment.Center,
        ) {
            Icon(icon, contentDescription = null, tint = c.accent, modifier = Modifier.size(22.dp))
        }
        Text(title, style = MaterialTheme.typography.titleMedium, color = c.primaryText)
        Text(
            message,
            style = MaterialTheme.typography.bodyMedium,
            color = c.secondaryText,
        )
        if (primaryLabel != null && onPrimaryClick != null) {
            Spacer(Modifier.height(4.dp))
            Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                Button(onClick = onPrimaryClick, shape = RoundedCornerShape(10.dp)) {
                    Text(primaryLabel)
                }
                if (secondaryLabel != null && onSecondaryClick != null) {
                    OutlinedButton(onClick = onSecondaryClick, shape = RoundedCornerShape(10.dp)) {
                        Text(secondaryLabel)
                    }
                }
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun VaultorSheet(
    onDismissRequest: () -> Unit,
    title: String? = null,
    content: @Composable ColumnScope.() -> Unit,
) {
    val c = LocalVaultorColors.current
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    ModalBottomSheet(
        onDismissRequest = onDismissRequest,
        sheetState = sheetState,
        containerColor = c.overlaySurface,
        contentColor = c.primaryText,
        scrimColor = Color.Black.copy(alpha = if (c.isDark) 0.65f else 0.36f),
        shape = RoundedCornerShape(topStart = 18.dp, topEnd = 18.dp),
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .navigationBarsPadding()
                .imePadding()
                .padding(horizontal = 16.dp, vertical = 8.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            if (title != null) {
                Text(title, style = MaterialTheme.typography.titleMedium, color = c.primaryText)
            }
            content()
            Spacer(Modifier.height(8.dp))
        }
    }
}

@Composable
fun VaultorSettingsSection(
    title: String,
    modifier: Modifier = Modifier,
    content: @Composable ColumnScope.() -> Unit,
) {
    val c = LocalVaultorColors.current
    Column(modifier = modifier.fillMaxWidth()) {
        Text(
            text = title,
            style = MaterialTheme.typography.titleSmall,
            color = c.accent,
            modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp),
        )
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .background(c.contentSurface),
            content = content,
        )
        HorizontalDivider(color = c.divider, thickness = 0.75.dp)
    }
}

@Composable
fun VaultorSettingsRow(
    icon: ImageVector,
    title: String,
    subtitle: String? = null,
    value: String? = null,
    onClick: (() -> Unit)? = null,
    trailing: (@Composable () -> Unit)? = null,
) {
    val c = LocalVaultorColors.current
    Column {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .defaultMinSize(minHeight = 56.dp)
                .then(if (onClick != null) Modifier.clickable(onClick = onClick) else Modifier)
                .padding(horizontal = 16.dp, vertical = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Icon(icon, contentDescription = null, tint = c.secondaryText, modifier = Modifier.size(22.dp))
            Spacer(Modifier.width(14.dp))
            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(title, style = MaterialTheme.typography.bodyLarge, color = c.primaryText)
                if (!subtitle.isNullOrBlank()) {
                    Text(
                        subtitle,
                        style = MaterialTheme.typography.bodySmall,
                        color = c.secondaryText,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
            if (!value.isNullOrBlank()) {
                Text(
                    text = value,
                    style = MaterialTheme.typography.bodySmall,
                    color = c.secondaryText,
                    modifier = Modifier.padding(horizontal = 6.dp),
                )
            }
            if (trailing != null) {
                trailing()
            } else if (onClick != null) {
                Icon(Icons.Default.ChevronRight, contentDescription = null, tint = c.secondaryText)
            }
        }
        HorizontalDivider(
            color = c.divider,
            thickness = 0.5.dp,
            modifier = Modifier.padding(start = 52.dp),
        )
    }
}

@Composable
fun VaultorColorPaletteGrid(
    isHighlight: Boolean,
    selectedColorId: String?,
    aliases: Map<String, String> = emptyMap(),
    onSelect: (String) -> Unit,
    onRemove: () -> Unit,
) {
    val c = LocalVaultorColors.current
    val presets = if (isHighlight) CANONICAL_HIGHLIGHT_COLORS else {
        if (c.isDark) CANONICAL_HIGHLIGHT_COLORS else CANONICAL_TEXT_COLORS_LIGHT
    }
    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        presets.chunked(4).forEach { rowItems ->
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                rowItems.forEach { (id, defaultLabel, color) ->
                    val isSelected = selectedColorId == id
                    val label = aliases[id]?.takeIf { it.isNotBlank() } ?: defaultLabel
                    Column(
                        horizontalAlignment = Alignment.CenterHorizontally,
                        modifier = Modifier
                            .weight(1f)
                            .defaultMinSize(minHeight = 56.dp)
                            .clip(RoundedCornerShape(10.dp))
                            .background(if (isSelected) c.accentContainer else c.subtleSurface)
                            .border(
                                width = if (isSelected) 1.5.dp else 1.dp,
                                color = if (isSelected) c.accent else c.divider,
                                shape = RoundedCornerShape(10.dp),
                            )
                            .semantics {
                                contentDescription = "$label ${if (isHighlight) "highlight" else "text color"}"
                                selected = isSelected
                            }
                            .clickable { onSelect(id) }
                            .padding(vertical = 8.dp, horizontal = 4.dp),
                    ) {
                        Box(
                            modifier = Modifier
                                .size(28.dp)
                                .clip(CircleShape)
                                .background(color)
                                .border(1.dp, c.controlOutline, CircleShape),
                            contentAlignment = Alignment.Center,
                        ) {
                            if (isSelected) {
                                Icon(
                                    Icons.Default.Check,
                                    contentDescription = null,
                                    tint = if (isHighlight || c.isDark) Color(0xFF0F172A) else Color.White,
                                    modifier = Modifier.size(16.dp),
                                )
                            }
                        }
                        Spacer(Modifier.height(4.dp))
                        Text(
                            text = label,
                            style = MaterialTheme.typography.labelSmall,
                            color = if (isSelected) c.onAccentContainer else c.primaryText,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
            }
        }
        Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
            TextButton(onClick = onRemove) {
                Text(if (isHighlight) "Remove highlight" else "Reset text color")
            }
        }
    }
}

@Composable
fun VaultorConfirmationDialog(
    title: String,
    message: String,
    confirmLabel: String,
    destructive: Boolean = false,
    onConfirm: () -> Unit,
    onDismiss: () -> Unit,
) {
    val c = LocalVaultorColors.current
    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = c.overlaySurface,
        titleContentColor = c.primaryText,
        textContentColor = c.secondaryText,
        title = { Text(title, style = MaterialTheme.typography.titleMedium) },
        text = { Text(message, style = MaterialTheme.typography.bodyMedium) },
        confirmButton = {
            Button(
                onClick = onConfirm,
                colors = if (destructive) {
                    ButtonDefaults.buttonColors(
                        containerColor = c.error,
                        contentColor = if (c.isDark) Color(0xFF1F0609) else Color.White,
                    )
                } else {
                    ButtonDefaults.buttonColors()
                },
            ) {
                Text(confirmLabel)
            }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) { Text("Cancel") }
        },
    )
}
