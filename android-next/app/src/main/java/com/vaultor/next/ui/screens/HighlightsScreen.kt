package com.vaultor.next.ui.screens

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Bookmark
import androidx.compose.material.icons.filled.ContentCopy
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.ArrowDropDown
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material.icons.filled.OpenInNew
import androidx.compose.material.icons.filled.Palette
import androidx.compose.material.icons.filled.SearchOff
import androidx.compose.material3.Button
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FilterChipDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.vaultor.next.gateway.HighlightHit
import com.vaultor.next.gateway.HighlightListResult
import com.vaultor.next.gateway.WorkspaceGateway
import com.vaultor.next.ui.components.CANONICAL_HIGHLIGHT_COLORS
import com.vaultor.next.ui.components.StatusTone
import com.vaultor.next.ui.components.VaultorColorPaletteGrid
import com.vaultor.next.ui.components.VaultorConfirmationDialog
import com.vaultor.next.ui.components.VaultorDestinationHeader
import com.vaultor.next.ui.components.VaultorEmptyState
import com.vaultor.next.ui.components.VaultorSearchBar
import com.vaultor.next.ui.components.VaultorSheet
import com.vaultor.next.ui.components.VaultorStatusBadge
import com.vaultor.next.ui.components.highlightSwatchColor
import com.vaultor.next.ui.theme.LocalVaultorColors
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

enum class HighlightGrouping(val label: String) {
    ByNote("Group by Note"),
    ByColor("Group by Color"),
    Flat("All excerpts"),
}

@Composable
fun HighlightsScreen(
    gateway: WorkspaceGateway,
    workspaceKey: String,
    canWrite: Boolean,
    scopedNoteId: String? = null,
    onOpenHighlight: (HighlightHit) -> Unit,
    onBrowseLibrary: () -> Unit = {},
    onOpenColorMeanings: () -> Unit = {},
    refreshNonce: Int = 0,
) {
    val c = LocalVaultorColors.current
    val context = LocalContext.current
    val scope = rememberCoroutineScope()

    var query by remember(workspaceKey, scopedNoteId) { mutableStateOf("") }
    var selectedColor by remember(workspaceKey, scopedNoteId) { mutableStateOf<String?>(null) }
    var grouping by remember(workspaceKey, scopedNoteId) { mutableStateOf(HighlightGrouping.ByNote) }
    var data by remember(workspaceKey, scopedNoteId) { mutableStateOf(HighlightListResult(emptyList(), emptyList(), emptyMap())) }
    var loading by remember(workspaceKey, scopedNoteId) { mutableStateOf(false) }
    var errorMsg by remember(workspaceKey, scopedNoteId) { mutableStateOf<String?>(null) }
    var statusNotice by remember(workspaceKey, scopedNoteId) { mutableStateOf<String?>(null) }
    var recolorTarget by remember(workspaceKey, scopedNoteId) { mutableStateOf<HighlightHit?>(null) }
    var removeTarget by remember(workspaceKey, scopedNoteId) { mutableStateOf<HighlightHit?>(null) }

    var retry by remember(workspaceKey, scopedNoteId) { mutableStateOf(0) }

    LaunchedEffect(workspaceKey, query, selectedColor, scopedNoteId, refreshNonce, retry) {
        val requestedQuery = query
        val requestedColors = listOfNotNull(selectedColor)
        loading = true
        errorMsg = null
        try {
            data = withContext(Dispatchers.IO) {
                gateway.queryHighlights(requestedQuery, requestedColors, scopedNoteId)
            }
        } catch (ce: CancellationException) {
            throw ce
        } catch (_: Exception) {
            data = HighlightListResult(emptyList(), emptyList(), emptyMap())
            errorMsg = "Unable to load highlights. Tap to retry."
        } finally {
            loading = false
        }
    }

    val totalCount = remember(data.facets, data.items) {
        data.facets.sumOf { it.count }.takeIf { it > 0 } ?: data.items.size
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(c.canvas),
    ) {
        VaultorSearchBar(
            query = query,
            onQueryChange = { query = it },
            placeholder = "Search highlighted text",
            modifier = Modifier.padding(horizontal = 16.dp, vertical = 6.dp),
            trailingContent = {
                TextButton(
                    onClick = onOpenColorMeanings,
                    contentPadding = PaddingValues(horizontal = 8.dp),
                ) {
                    Text("Color meanings", style = MaterialTheme.typography.labelMedium)
                }
            },
        )

        Row(
            modifier = Modifier
                .fillMaxWidth()
                .horizontalScroll(rememberScrollState())
                .padding(horizontal = 16.dp, vertical = 4.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            FilterChip(
                selected = selectedColor == null,
                onClick = { selectedColor = null },
                colors = FilterChipDefaults.filterChipColors(
                    selectedContainerColor = c.accentContainer,
                    selectedLabelColor = c.onAccentContainer,
                ),
                label = { Text("All ($totalCount)") },
            )
            data.facets.forEach { f ->
                val aliasOrName = f.alias?.takeIf { it.isNotBlank() }
                    ?: f.color.replaceFirstChar { it.uppercase() }
                val swatch = highlightSwatchColor(f.color)
                FilterChip(
                    selected = selectedColor == f.color,
                    onClick = { selectedColor = if (selectedColor == f.color) null else f.color },
                    colors = FilterChipDefaults.filterChipColors(
                        selectedContainerColor = c.accentContainer,
                        selectedLabelColor = c.onAccentContainer,
                    ),
                    leadingIcon = {
                        Box(
                            Modifier
                                .size(11.dp)
                                .clip(CircleShape)
                                .background(swatch)
                                .border(0.75.dp, c.controlOutline, CircleShape),
                        )
                    },
                    label = { Text("$aliasOrName (${f.count})") },
                )
            }
        }

        var groupingMenuOpen by remember(workspaceKey) { mutableStateOf(false) }
        Box(Modifier.padding(horizontal = 16.dp, vertical = 4.dp)) {
            TextButton(onClick = { groupingMenuOpen = true }) {
                Text(grouping.label, style = MaterialTheme.typography.labelMedium)
                Icon(Icons.Default.ArrowDropDown, contentDescription = "Choose highlight grouping")
            }
            DropdownMenu(
                expanded = groupingMenuOpen,
                onDismissRequest = { groupingMenuOpen = false },
                containerColor = c.overlaySurface,
            ) {
                HighlightGrouping.entries.forEach { mode ->
                    DropdownMenuItem(
                        text = { Text(mode.label) },
                        onClick = {
                            grouping = mode
                            groupingMenuOpen = false
                        },
                    )
                }
            }
        }

        if (loading) {
            LinearProgressIndicator(
                modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 2.dp),
                color = c.accent,
            )
        }
        if (!errorMsg.isNullOrBlank()) {
            VaultorStatusBadge(
                label = errorMsg!!,
                tone = StatusTone.Error,
                modifier = Modifier.padding(horizontal = 16.dp, vertical = 4.dp),
                onClick = { retry++ },
            )
        }
        if (!statusNotice.isNullOrBlank()) {
            VaultorStatusBadge(
                label = statusNotice!!,
                tone = StatusTone.Success,
                modifier = Modifier.padding(horizontal = 16.dp, vertical = 4.dp),
            )
        }

        LazyColumn(
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(bottom = 24.dp),
        ) {
            if (data.items.isEmpty() && !loading) {
                item(key = "hl:empty") {
                    if (query.isNotBlank() || selectedColor != null) {
                        VaultorEmptyState(
                            icon = Icons.Default.SearchOff,
                            title = "No matching highlights",
                            message = "Try clearing the color filter or search query.",
                            primaryLabel = "Clear filters",
                            onPrimaryClick = { query = ""; selectedColor = null },
                        )
                    } else {
                        VaultorEmptyState(
                            icon = Icons.Default.Bookmark,
                            title = "No highlights yet",
                            message = "Select text in any note and apply a highlight color to index passages here.",
                            primaryLabel = "Browse library",
                            onPrimaryClick = onBrowseLibrary,
                        )
                    }
                }
            } else {
                when (grouping) {
                    HighlightGrouping.ByNote -> {
                        val grouped = data.items.groupBy { it.resourceId }
                        grouped.forEach { (resId, list) ->
                            val title = list.firstOrNull()?.resourceTitle ?: "Note"
                            item(key = "hl:grp:note:$resId") {
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .background(c.subtleSurface)
                                        .padding(horizontal = 16.dp, vertical = 7.dp),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Text(
                                        text = title,
                                        style = MaterialTheme.typography.titleSmall,
                                        color = c.primaryText,
                                        modifier = Modifier.weight(1f),
                                    )
                                    VaultorStatusBadge(label = "${list.size}")
                                }
                            }
                            items(list, key = { "hl:note:$resId:${it.highlightId}:${it.occurrenceIdx}:${it.blockPath}" }) { hit ->
                                HighlightExcerptRow(
                                    hit = hit,
                                    alias = data.aliases[hit.color],
                                    canWrite = canWrite,
                                    showNoteTitle = false,
                                    onOpen = { onOpenHighlight(hit) },
                                    onCopy = {
                                        val cm = context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
                                        cm?.setPrimaryClip(ClipData.newPlainText("Highlight excerpt", hit.excerpt))
                                        statusNotice = "Excerpt copied"
                                    },
                                    onRecolor = { recolorTarget = hit },
                                    onRemove = { removeTarget = hit },
                                )
                            }
                        }
                    }
                    HighlightGrouping.ByColor -> {
                        val grouped = data.items.groupBy { it.color }
                        grouped.forEach { (colorId, list) ->
                            val label = data.aliases[colorId]?.takeIf { it.isNotBlank() }
                                ?: colorId.replaceFirstChar { it.uppercase() }
                            item(key = "hl:grp:col:$colorId") {
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .background(c.subtleSurface)
                                        .padding(horizontal = 16.dp, vertical = 7.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Box(
                                        Modifier
                                            .size(12.dp)
                                            .clip(CircleShape)
                                            .background(highlightSwatchColor(colorId))
                                            .border(0.75.dp, c.controlOutline, CircleShape),
                                    )
                                    Spacer(Modifier.width(8.dp))
                                    Text(label, style = MaterialTheme.typography.titleSmall, color = c.primaryText, modifier = Modifier.weight(1f))
                                    VaultorStatusBadge(label = "${list.size}")
                                }
                            }
                            items(list, key = { "hl:col:$colorId:${it.resourceId}:${it.highlightId}:${it.occurrenceIdx}" }) { hit ->
                                HighlightExcerptRow(
                                    hit = hit,
                                    alias = data.aliases[hit.color],
                                    canWrite = canWrite,
                                    showNoteTitle = true,
                                    onOpen = { onOpenHighlight(hit) },
                                    onCopy = {
                                        val cm = context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
                                        cm?.setPrimaryClip(ClipData.newPlainText("Highlight excerpt", hit.excerpt))
                                        statusNotice = "Excerpt copied"
                                    },
                                    onRecolor = { recolorTarget = hit },
                                    onRemove = { removeTarget = hit },
                                )
                            }
                        }
                    }
                    HighlightGrouping.Flat -> {
                        items(data.items, key = { "hl:flat:${it.resourceId}:${it.highlightId}:${it.occurrenceIdx}" }) { hit ->
                            HighlightExcerptRow(
                                hit = hit,
                                alias = data.aliases[hit.color],
                                canWrite = canWrite,
                                showNoteTitle = true,
                                onOpen = { onOpenHighlight(hit) },
                                onCopy = {
                                    val cm = context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
                                    cm?.setPrimaryClip(ClipData.newPlainText("Highlight excerpt", hit.excerpt))
                                    statusNotice = "Excerpt copied"
                                },
                                onRecolor = { recolorTarget = hit },
                                onRemove = { removeTarget = hit },
                            )
                        }
                    }
                }
            }
        }
    }

    val rc = recolorTarget
    if (rc != null) {
        VaultorSheet(onDismissRequest = { recolorTarget = null }, title = "Recolor highlight") {
            VaultorColorPaletteGrid(
                isHighlight = true,
                selectedColorId = rc.color,
                aliases = data.aliases,
                onSelect = { nextColor ->
                    scope.launch {
                        runCatching {
                            withContext(Dispatchers.IO) {
                                gateway.recolorHighlight(rc.resourceId, rc.revision, rc.highlightId, nextColor)
                            }
                        }.onSuccess {
                            recolorTarget = null
                            retry++
                        }.onFailure { err ->
                            recolorTarget = null
                            errorMsg = err.message ?: "Unable to recolor highlight"
                        }
                    }
                },
                onRemove = {
                    val rem = rc
                    recolorTarget = null
                    removeTarget = rem
                },
            )
        }
    }

    val rm = removeTarget
    if (rm != null) {
        VaultorConfirmationDialog(
            title = "Remove highlight mark?",
            message = "This removes the highlight formatting from \"${rm.resourceTitle}\" without changing any note text.",
            confirmLabel = "Remove highlight",
            destructive = true,
            onConfirm = {
                scope.launch {
                    runCatching {
                        withContext(Dispatchers.IO) {
                            gateway.removeHighlight(rm.resourceId, rm.revision, rm.highlightId)
                        }
                    }.onSuccess {
                        removeTarget = null
                        statusNotice = "Highlight removed"
                        retry++
                    }.onFailure { err ->
                        removeTarget = null
                        errorMsg = err.message ?: "Unable to remove highlight"
                    }
                }
            },
            onDismiss = { removeTarget = null },
        )
    }
}

@Composable
private fun HighlightExcerptRow(
    hit: HighlightHit,
    alias: String?,
    canWrite: Boolean,
    showNoteTitle: Boolean,
    onOpen: () -> Unit,
    onCopy: () -> Unit,
    onRecolor: () -> Unit,
    onRemove: () -> Unit,
) {
    val c = LocalVaultorColors.current
    val swatch = highlightSwatchColor(hit.color)
    val label = alias?.takeIf { it.isNotBlank() } ?: hit.color.replaceFirstChar { it.uppercase() }
    var menuOpen by remember(hit.highlightId, hit.occurrenceIdx) { mutableStateOf(false) }

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .background(c.contentSurface)
            .clickable(onClick = onOpen),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(start = 16.dp, end = 6.dp, top = 12.dp, bottom = 12.dp),
            verticalAlignment = Alignment.Top,
        ) {
            Box(
                modifier = Modifier
                    .width(4.dp)
                    .height(48.dp)
                    .clip(RoundedCornerShape(2.dp))
                    .background(swatch),
            )
            Spacer(Modifier.width(12.dp))
            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                Text(
                    text = hit.excerpt,
                    style = MaterialTheme.typography.bodyLarge,
                    color = c.primaryText,
                    modifier = Modifier
                        .clip(RoundedCornerShape(6.dp))
                        .background(swatch.copy(alpha = if (c.isDark) 0.16f else 0.35f))
                        .padding(horizontal = 8.dp, vertical = 4.dp),
                )
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        text = label,
                        style = MaterialTheme.typography.labelMedium,
                        color = c.secondaryText,
                        fontWeight = FontWeight.Medium,
                    )
                    if (showNoteTitle) {
                        Text("· ${hit.resourceTitle}", style = MaterialTheme.typography.bodySmall, color = c.secondaryText)
                    }
                }
            }
            Box {
                IconButton(onClick = { menuOpen = true }) {
                    Icon(Icons.Default.MoreVert, contentDescription = "Highlight actions", tint = c.secondaryText)
                }
                DropdownMenu(
                    expanded = menuOpen,
                    onDismissRequest = { menuOpen = false },
                    containerColor = c.overlaySurface,
                ) {
                    DropdownMenuItem(
                        text = { Text("Open in note") },
                        leadingIcon = { Icon(Icons.Default.OpenInNew, null) },
                        onClick = { menuOpen = false; onOpen() },
                    )
                    DropdownMenuItem(
                        text = { Text("Copy excerpt") },
                        leadingIcon = { Icon(Icons.Default.ContentCopy, null) },
                        onClick = { menuOpen = false; onCopy() },
                    )
                    if (canWrite) {
                        DropdownMenuItem(
                            text = { Text("Recolor") },
                            leadingIcon = { Icon(Icons.Default.Palette, null) },
                            onClick = { menuOpen = false; onRecolor() },
                        )
                        DropdownMenuItem(
                            text = { Text("Remove highlight", color = c.error) },
                            leadingIcon = { Icon(Icons.Default.Delete, null, tint = c.error) },
                            onClick = { menuOpen = false; onRemove() },
                        )
                    }
                }
            }
        }
        HorizontalDivider(color = c.divider, thickness = 0.75.dp)
    }
}

@Composable
fun ColorMeaningsScreen(
    gateway: WorkspaceGateway,
    canWrite: Boolean,
    onBack: () -> Unit,
) {
    BackHandler(onBack = onBack)
    val c = LocalVaultorColors.current
    val scope = rememberCoroutineScope()
    var aliases by remember { mutableStateOf<Map<String, String>>(emptyMap()) }
    var editingColor by remember { mutableStateOf<Pair<String, String>?>(null) }
    var errorMsg by remember { mutableStateOf<String?>(null) }

    LaunchedEffect(Unit) {
        runCatching { withContext(Dispatchers.IO) { gateway.queryHighlights("", emptyList(), null) } }
            .onSuccess { aliases = it.aliases }
    }

    Scaffold(
        containerColor = c.canvas,
        topBar = {
            VaultorDestinationHeader(
                title = "Color meanings",
                navigationIcon = {
                    IconButton(onClick = onBack) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Back", tint = c.primaryText)
                    }
                },
            )
        },
    ) { padding ->
        LazyColumn(
            modifier = Modifier.fillMaxSize().padding(padding),
            contentPadding = PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            if (errorMsg != null) {
                item { VaultorStatusBadge(label = errorMsg!!, tone = StatusTone.Error) }
            }
            item {
                Text(
                    "Assign optional meaning labels (such as Important, Definition, or Question) per workspace. Canonical highlight color IDs remain unchanged.",
                    style = MaterialTheme.typography.bodySmall,
                    color = c.secondaryText,
                )
            }
            items(CANONICAL_HIGHLIGHT_COLORS, key = { it.first }) { (id, defaultName, swatch) ->
                val custom = aliases[id]?.takeIf { it.isNotBlank() }
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(10.dp))
                        .background(c.contentSurface)
                        .border(1.dp, c.divider, RoundedCornerShape(10.dp))
                        .defaultMinSize(minHeight = 56.dp)
                        .clickable(enabled = canWrite) { editingColor = id to (custom ?: "") }
                        .padding(horizontal = 14.dp, vertical = 10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Box(
                        Modifier
                            .size(28.dp)
                            .clip(CircleShape)
                            .background(swatch)
                            .border(1.dp, c.controlOutline, CircleShape),
                    )
                    Spacer(Modifier.width(12.dp))
                    Column(Modifier.weight(1f)) {
                        Text(custom ?: defaultName, style = MaterialTheme.typography.bodyLarge, color = c.primaryText)
                        Text(
                            if (custom != null) "Default: $defaultName ($id)" else "Canonical color: $id",
                            style = MaterialTheme.typography.bodySmall,
                            color = c.secondaryText,
                        )
                    }
                    if (canWrite) {
                        TextButton(onClick = { editingColor = id to (custom ?: "") }) {
                            Text(if (custom != null) "Edit" else "Set meaning")
                        }
                    }
                }
            }
        }
    }

    val edit = editingColor
    if (edit != null) {
        var draft by remember(edit.first) { mutableStateOf(edit.second) }
        androidx.compose.material3.AlertDialog(
            onDismissRequest = { editingColor = null },
            containerColor = c.overlaySurface,
            title = { Text("Meaning for ${edit.first}", style = MaterialTheme.typography.titleMedium) },
            text = {
                OutlinedTextField(
                    value = draft,
                    onValueChange = { draft = it },
                    label = { Text("Meaning label (leave blank to reset)") },
                    singleLine = true,
                )
            },
            confirmButton = {
                Button(onClick = {
                    scope.launch {
                        runCatching {
                            withContext(Dispatchers.IO) { gateway.setHighlightAlias(edit.first, draft.ifBlank { null }) }
                        }.onSuccess {
                            aliases = aliases.toMutableMap().apply {
                                if (draft.isBlank()) remove(edit.first) else put(edit.first, draft.trim())
                            }
                            editingColor = null
                        }.onFailure {
                            errorMsg = it.message
                            editingColor = null
                        }
                    }
                }) { Text("Save") }
            },
            dismissButton = {
                TextButton(onClick = { editingColor = null }) { Text("Cancel") }
            },
        )
    }
}
