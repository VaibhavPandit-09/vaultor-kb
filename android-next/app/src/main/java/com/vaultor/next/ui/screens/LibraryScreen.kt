package com.vaultor.next.ui.screens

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
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.NoteAdd
import androidx.compose.material.icons.filled.Article
import androidx.compose.material.icons.filled.ChevronRight
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.DeleteForever
import androidx.compose.material.icons.filled.Description
import androidx.compose.material.icons.filled.FilterList
import androidx.compose.material.icons.filled.Folder
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material.icons.filled.RestoreFromTrash
import androidx.compose.material.icons.filled.SearchOff
import androidx.compose.material.icons.filled.Star
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Checkbox
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FilterChipDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.ui.platform.testTag
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.unit.dp
import com.vaultor.next.gateway.CollectionSummary
import com.vaultor.next.gateway.DraftSummary
import com.vaultor.next.gateway.LibraryView
import com.vaultor.next.gateway.NoteSummary
import com.vaultor.next.gateway.ResourceFilter
import com.vaultor.next.gateway.TagSummary
import com.vaultor.next.gateway.WorkspaceDescriptor
import com.vaultor.next.ui.components.StatusTone
import com.vaultor.next.ui.components.VaultorConfirmationDialog
import com.vaultor.next.ui.components.VaultorEmptyState
import com.vaultor.next.ui.components.VaultorResourceRow
import com.vaultor.next.ui.components.VaultorSearchBar
import com.vaultor.next.ui.components.VaultorSheet
import com.vaultor.next.ui.components.VaultorStatusBadge
import com.vaultor.next.ui.components.formatVaultorRelativeTime
import com.vaultor.next.ui.theme.LocalVaultorColors

enum class LibrarySort(val label: String) {
    Updated("Recently updated"),
    Title("Title A-Z"),
}

@Composable
fun LibraryScreen(
    workspace: WorkspaceDescriptor,
    filter: ResourceFilter,
    notes: List<NoteSummary>,
    collections: List<CollectionSummary>,
    tags: List<TagSummary>,
    drafts: List<DraftSummary>,
    selectedIds: Set<String>,
    onFilterChange: (ResourceFilter) -> Unit,
    onToggleSelect: (String) -> Unit,
    onClearSelection: () -> Unit,
    onBulkPin: (Set<String>, Boolean) -> Unit,
    onBulkTrash: (Set<String>, Boolean) -> Unit,
    onOpenNote: (String) -> Unit,
    onCreateNote: (collectionId: String?) -> Unit,
    onRenameNote: (NoteSummary, String) -> Unit,
    onTogglePinNote: (NoteSummary) -> Unit,
    onSetNoteTrash: (NoteSummary, Boolean) -> Unit,
    onPurgeNote: (NoteSummary) -> Unit,
    onOpenNoteOrganize: (NoteSummary) -> Unit,
    onExportNote: (NoteSummary) -> Unit,
    onCreateCollection: (name: String, parentId: String?) -> Unit,
    onCreateTag: (name: String, color: String) -> Unit,
    canWrite: Boolean,
    newCollectionNonce: Int = 0,
    newTagNonce: Int = 0,
) {
    val c = LocalVaultorColors.current
    var sortMode by remember { mutableStateOf(LibrarySort.Updated) }
    var showFilterSheet by remember { mutableStateOf(false) }
    var showNewCollection by remember { mutableStateOf(false) }
    var showNewTag by remember { mutableStateOf(false) }
    LaunchedEffect(newCollectionNonce) { if (newCollectionNonce > 0) showNewCollection = true }
    LaunchedEffect(newTagNonce) { if (newTagNonce > 0) showNewTag = true }
    var renameTarget by remember { mutableStateOf<NoteSummary?>(null) }
    var purgeTarget by remember { mutableStateOf<NoteSummary?>(null) }

    val draftIds = remember(drafts) { drafts.map { it.id }.toSet() }
    val colMap = remember(collections) { collections.associateBy { it.id } }

    // Navigate up collection hierarchy when Back is pressed inside a nested collection
    BackHandler(enabled = filter.collectionId != null && selectedIds.isEmpty()) {
        val parent = colMap[filter.collectionId]?.parentId
        onFilterChange(filter.copy(collectionId = parent))
    }
    BackHandler(enabled = selectedIds.isNotEmpty()) {
        onClearSelection()
    }

    val breadcrumb = remember(filter.collectionId, colMap) {
        buildList {
            var cur = filter.collectionId
            var guard = 0
            while (cur != null && guard++ < 12) {
                val col = colMap[cur] ?: break
                add(0, col)
                cur = col.parentId
            }
        }
    }

    val childCollections = remember(collections, filter.collectionId, filter.view, filter.query) {
        if (filter.query.isNotBlank() || filter.view == LibraryView.Trash) emptyList()
        else collections.filter { it.parentId == filter.collectionId }.sortedBy { it.name.lowercase() }
    }

    val sortedNotes = remember(notes, sortMode) {
        when (sortMode) {
            LibrarySort.Updated -> notes
            LibrarySort.Title -> notes.sortedBy { it.title.lowercase() }
        }
    }

    val activeFilterCount = (if (filter.tagId != null) 1 else 0) +
        (if (filter.collectionId != null) 1 else 0) +
        (if (filter.view != LibraryView.All) 1 else 0)

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(c.canvas),
    ) {
        if (selectedIds.isNotEmpty()) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .background(c.accentContainer)
                    .padding(horizontal = 12.dp, vertical = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                IconButton(onClick = onClearSelection) {
                    Icon(Icons.Default.Close, contentDescription = "Clear selection", tint = c.onAccentContainer)
                }
                Text(
                    "${selectedIds.size} selected",
                    style = MaterialTheme.typography.titleMedium,
                    color = c.onAccentContainer,
                    modifier = Modifier.weight(1f),
                )
                if (canWrite) {
                    if (filter.view == LibraryView.Trash) {
                        TextButton(onClick = { onBulkTrash(selectedIds, false) }) { Text("Restore") }
                    } else {
                        IconButton(onClick = { onBulkPin(selectedIds, true) }) {
                            Icon(Icons.Default.Star, contentDescription = "Pin selected", tint = c.onAccentContainer)
                        }
                        IconButton(onClick = { onBulkTrash(selectedIds, true) }) {
                            Icon(Icons.Default.Delete, contentDescription = "Move selected to Trash", tint = c.error)
                        }
                    }
                }
            }
        }

        VaultorSearchBar(
            query = filter.query,
            onQueryChange = { onFilterChange(filter.copy(query = it)) },
            placeholder = "Search notes and files",
            modifier = Modifier.padding(horizontal = 16.dp, vertical = 6.dp),
            trailingContent = {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    modifier = Modifier
                        .clip(RoundedCornerShape(8.dp))
                        .clickable { showFilterSheet = true }
                        .padding(horizontal = 8.dp, vertical = 6.dp),
                ) {
                    Icon(Icons.Default.FilterList, contentDescription = "Filters", tint = if (activeFilterCount > 0) c.accent else c.secondaryText, modifier = Modifier.size(18.dp))
                    if (activeFilterCount > 0) {
                        Spacer(Modifier.width(4.dp))
                        Text("$activeFilterCount", style = MaterialTheme.typography.labelMedium, color = c.accent)
                    }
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
            listOf(LibraryView.All, LibraryView.Pinned, LibraryView.Recent).forEach { mode ->
                val sel = filter.view == mode && filter.collectionId == null && filter.tagId == null
                FilterChip(
                    selected = sel,
                    onClick = { onFilterChange(ResourceFilter(query = filter.query, view = mode)) },
                    colors = FilterChipDefaults.filterChipColors(
                        selectedContainerColor = c.accentContainer,
                        selectedLabelColor = c.onAccentContainer,
                    ),
                    label = { Text(mode.label) },
                )
            }
            if (filter.view == LibraryView.Trash) {
                FilterChip(
                    selected = true,
                    onClick = { onFilterChange(filter.copy(view = LibraryView.All)) },
                    colors = FilterChipDefaults.filterChipColors(
                        selectedContainerColor = c.errorContainer,
                        selectedLabelColor = c.error,
                    ),
                    label = { Text("Trash") },
                )
            }
            if (filter.tagId != null) {
                val activeTag = tags.firstOrNull { it.id == filter.tagId }
                if (activeTag != null) {
                    FilterChip(
                        selected = true,
                        onClick = { onFilterChange(filter.copy(tagId = null)) },
                        colors = FilterChipDefaults.filterChipColors(
                            selectedContainerColor = c.accentContainer,
                            selectedLabelColor = c.onAccentContainer,
                        ),
                        label = { Text("#${activeTag.name} ×") },
                    )
                }
            }
            if (canWrite) {
                OutlinedButton(
                    onClick = { showNewCollection = true },
                    shape = RoundedCornerShape(8.dp),
                    contentPadding = PaddingValues(horizontal = 10.dp, vertical = 4.dp),
                    modifier = Modifier.defaultMinSize(minHeight = 36.dp),
                ) {
                    Text("+ Collection", style = MaterialTheme.typography.labelMedium)
                }
                OutlinedButton(
                    onClick = { showNewTag = true },
                    shape = RoundedCornerShape(8.dp),
                    contentPadding = PaddingValues(horizontal = 10.dp, vertical = 4.dp),
                    modifier = Modifier.defaultMinSize(minHeight = 36.dp),
                ) {
                    Text("+ Tag", style = MaterialTheme.typography.labelMedium)
                }
            }
        }

        if (breadcrumb.isNotEmpty()) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .horizontalScroll(rememberScrollState())
                    .background(c.subtleSurface)
                    .padding(horizontal = 16.dp, vertical = 6.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                Text(
                    "All",
                    style = MaterialTheme.typography.labelLarge,
                    color = c.accent,
                    modifier = Modifier.clickable { onFilterChange(filter.copy(collectionId = null)) },
                )
                breadcrumb.forEachIndexed { i, col ->
                    Text("/", style = MaterialTheme.typography.labelMedium, color = c.secondaryText)
                    val isLast = i == breadcrumb.lastIndex
                    Text(
                        col.name,
                        style = MaterialTheme.typography.labelLarge,
                        color = if (isLast) c.primaryText else c.accent,
                        modifier = if (!isLast) {
                            Modifier.clickable { onFilterChange(filter.copy(collectionId = col.id)) }
                        } else Modifier,
                    )
                }
            }
        }

        LazyColumn(
            modifier = Modifier.fillMaxSize().testTag("library_list"),
            contentPadding = PaddingValues(bottom = 24.dp),
        ) {
            items(childCollections, key = { "col:${it.id}" }) { col ->
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .background(c.contentSurface)
                        .clickable { onFilterChange(filter.copy(collectionId = col.id, view = LibraryView.All)) },
                ) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .defaultMinSize(minHeight = 52.dp)
                            .padding(horizontal = 16.dp, vertical = 8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Icon(Icons.Default.Folder, contentDescription = null, tint = c.accent, modifier = Modifier.size(20.dp))
                        Spacer(Modifier.width(12.dp))
                        Text(col.name, style = MaterialTheme.typography.bodyLarge, color = c.primaryText, modifier = Modifier.weight(1f))
                        VaultorStatusBadge(label = "${col.count}")
                        Spacer(Modifier.width(6.dp))
                        Icon(Icons.Default.ChevronRight, contentDescription = null, tint = c.secondaryText)
                    }
                    HorizontalDivider(color = c.divider, thickness = 0.75.dp)
                }
            }

            if (sortedNotes.isEmpty() && childCollections.isEmpty()) {
                item(key = "lib:empty") {
                    when {
                        filter.view == LibraryView.Trash -> VaultorEmptyState(
                            icon = Icons.Default.Delete,
                            title = "Trash is empty",
                            message = "Deleted notes stay recoverable here until purged.",
                            primaryLabel = "Back to all notes",
                            onPrimaryClick = { onFilterChange(ResourceFilter()) },
                        )
                        filter.query.isNotBlank() || activeFilterCount > 0 -> VaultorEmptyState(
                            icon = Icons.Default.SearchOff,
                            title = "No matching notes",
                            message = if (filter.query.isNotBlank()) "No notes matched \"${filter.query}\"." else "This collection or filter has no notes yet.",
                            primaryLabel = "Clear filters",
                            onPrimaryClick = { onFilterChange(ResourceFilter()) },
                            secondaryLabel = if (canWrite && filter.collectionId != null) "New note here" else null,
                            onSecondaryClick = { onCreateNote(filter.collectionId) },
                        )
                        else -> VaultorEmptyState(
                            icon = Icons.AutoMirrored.Filled.NoteAdd,
                            title = "No notes yet",
                            message = "Start capturing notes in ${workspace.name}.",
                            primaryLabel = if (canWrite) "Create first note" else null,
                            onPrimaryClick = if (canWrite) ({ onCreateNote(null) }) else null,
                        )
                    }
                }
            }

            items(sortedNotes, key = { "note:${workspace.id}:${it.id}" }) { item ->
                val isSelected = item.id in selectedIds
                val hasDraft = item.id in draftIds
                val badges = buildList {
                    if (hasDraft) add("Draft")
                    if (item.pinned) add("Pinned")
                }
                val timeStr = formatVaultorRelativeTime(item.updatedAt)
                val excerpt = item.snippet?.takeIf { filter.query.isNotBlank() }?.let { snippet ->
                    buildAnnotatedString {
                        append(snippet.text)
                        snippet.matches.forEach { range ->
                            addStyle(SpanStyle(fontWeight = FontWeight.Bold), range.first, range.last + 1)
                        }
                    }
                }
                val sub = timeStr.ifBlank { if (item.kind == "note") "Note" else item.kind }
                var menuOpen by remember(item.id) { mutableStateOf(false) }

                VaultorResourceRow(
                    title = item.title,
                    subtitle = sub,
                    excerpt = excerpt,
                    leadingIcon = if (item.kind == "note") Icons.Default.Article else Icons.Default.Description,
                    badges = badges,
                    selected = isSelected,
                    onClick = {
                        if (selectedIds.isNotEmpty()) onToggleSelect(item.id) else onOpenNote(item.id)
                    },
                    onLongClick = { onToggleSelect(item.id) },
                    overflowMenu = if (selectedIds.isNotEmpty()) null else {
                        {
                            IconButton(onClick = { menuOpen = true }) {
                                Icon(Icons.Default.MoreVert, contentDescription = "More actions for ${item.title}", tint = c.secondaryText)
                            }
                            DropdownMenu(
                                expanded = menuOpen,
                                onDismissRequest = { menuOpen = false },
                                containerColor = c.overlaySurface,
                            ) {
                                if (filter.view == LibraryView.Trash) {
                                    DropdownMenuItem(
                                        text = { Text("Restore") },
                                        leadingIcon = { Icon(Icons.Default.RestoreFromTrash, null) },
                                        onClick = { menuOpen = false; onSetNoteTrash(item, false) },
                                    )
                                    DropdownMenuItem(
                                        text = { Text("Delete permanently", color = c.error) },
                                        leadingIcon = { Icon(Icons.Default.DeleteForever, null, tint = c.error) },
                                        onClick = { menuOpen = false; purgeTarget = item },
                                    )
                                } else {
                                    if (canWrite) {
                                        DropdownMenuItem(
                                            text = { Text(if (item.pinned) "Unpin" else "Pin") },
                                            leadingIcon = { Icon(Icons.Default.Star, null) },
                                            onClick = { menuOpen = false; onTogglePinNote(item) },
                                        )
                                        DropdownMenuItem(
                                            text = { Text("Rename") },
                                            onClick = { menuOpen = false; renameTarget = item },
                                        )
                                        DropdownMenuItem(
                                            text = { Text("Collections & tags") },
                                            onClick = { menuOpen = false; onOpenNoteOrganize(item) },
                                        )
                                    }
                                    DropdownMenuItem(
                                        text = { Text("Export Markdown") },
                                        onClick = { menuOpen = false; onExportNote(item) },
                                    )
                                    if (canWrite) {
                                        DropdownMenuItem(
                                            text = { Text("Move to Trash", color = c.error) },
                                            leadingIcon = { Icon(Icons.Default.Delete, null, tint = c.error) },
                                            onClick = { menuOpen = false; onSetNoteTrash(item, true) },
                                        )
                                    }
                                }
                            }
                        }
                    },
                )
            }
        }
    }

    if (showFilterSheet) {
        VaultorSheet(onDismissRequest = { showFilterSheet = false }, title = "Filter & Sort") {
            Text("View", style = MaterialTheme.typography.titleSmall, color = c.accent)
            Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                LibraryView.entries.forEach { v ->
                    FilterChip(
                        selected = filter.view == v,
                        onClick = { onFilterChange(filter.copy(view = v)) },
                        label = { Text(v.label) },
                    )
                }
            }
            Text("Sort", style = MaterialTheme.typography.titleSmall, color = c.accent)
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                LibrarySort.entries.forEach { s ->
                    FilterChip(
                        selected = sortMode == s,
                        onClick = { sortMode = s },
                        label = { Text(s.label) },
                    )
                }
            }
            if (tags.isNotEmpty()) {
                Text("Tags", style = MaterialTheme.typography.titleSmall, color = c.accent)
                Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    tags.forEach { t ->
                        FilterChip(
                            selected = filter.tagId == t.id,
                            onClick = {
                                onFilterChange(filter.copy(tagId = if (filter.tagId == t.id) null else t.id))
                            },
                            label = { Text("#${t.name}") },
                        )
                    }
                }
            }
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                TextButton(onClick = {
                    onFilterChange(ResourceFilter())
                    showFilterSheet = false
                }) { Text("Reset all") }
                Button(onClick = { showFilterSheet = false }) { Text("Done") }
            }
        }
    }

    if (showNewCollection) {
        var colName by remember { mutableStateOf("") }
        var parentId by remember { mutableStateOf(filter.collectionId) }
        AlertDialog(
            onDismissRequest = { showNewCollection = false },
            containerColor = c.overlaySurface,
            title = { Text("New collection", style = MaterialTheme.typography.titleMedium) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedTextField(
                        value = colName,
                        onValueChange = { colName = it },
                        label = { Text("Collection name") },
                        singleLine = true,
                    )
                    if (collections.isNotEmpty()) {
                        Text("Parent collection", style = MaterialTheme.typography.labelMedium, color = c.secondaryText)
                        Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                            FilterChip(selected = parentId == null, onClick = { parentId = null }, label = { Text("Root") })
                            collections.forEach { col ->
                                FilterChip(selected = parentId == col.id, onClick = { parentId = col.id }, label = { Text(col.name) })
                            }
                        }
                    }
                }
            },
            confirmButton = {
                Button(enabled = colName.isNotBlank(), onClick = {
                    onCreateCollection(colName.trim(), parentId)
                    showNewCollection = false
                }) { Text("Create") }
            },
            dismissButton = { TextButton(onClick = { showNewCollection = false }) { Text("Cancel") } },
        )
    }

    if (showNewTag) {
        var tagName by remember { mutableStateOf("") }
        var selectedColorHex by remember { mutableStateOf("#2563EB") }
        val tagSwatches = listOf("#2563EB", "#166534", "#92400E", "#B91C1C", "#7E22CE", "#475569")
        AlertDialog(
            onDismissRequest = { showNewTag = false },
            containerColor = c.overlaySurface,
            title = { Text("New tag", style = MaterialTheme.typography.titleMedium) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    OutlinedTextField(
                        value = tagName,
                        onValueChange = { tagName = it },
                        label = { Text("Tag name") },
                        singleLine = true,
                    )
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        tagSwatches.forEach { hex ->
                            val active = selectedColorHex == hex
                            Box(
                                modifier = Modifier
                                    .size(28.dp)
                                    .clip(RoundedCornerShape(14.dp))
                                    .background(androidx.compose.ui.graphics.Color(android.graphics.Color.parseColor(hex)))
                                    .border(if (active) 2.5.dp else 1.dp, if (active) c.primaryText else c.divider, RoundedCornerShape(14.dp))
                                    .clickable { selectedColorHex = hex },
                            )
                        }
                    }
                }
            },
            confirmButton = {
                Button(enabled = tagName.isNotBlank(), onClick = {
                    onCreateTag(tagName.trim(), selectedColorHex)
                    showNewTag = false
                }) { Text("Create") }
            },
            dismissButton = { TextButton(onClick = { showNewTag = false }) { Text("Cancel") } },
        )
    }

    val rn = renameTarget
    if (rn != null) {
        var nextTitle by remember(rn.id) { mutableStateOf(rn.title) }
        AlertDialog(
            onDismissRequest = { renameTarget = null },
            containerColor = c.overlaySurface,
            title = { Text("Rename note", style = MaterialTheme.typography.titleMedium) },
            text = {
                OutlinedTextField(value = nextTitle, onValueChange = { nextTitle = it }, label = { Text("Title") }, singleLine = true)
            },
            confirmButton = {
                Button(enabled = nextTitle.isNotBlank(), onClick = {
                    onRenameNote(rn, nextTitle.trim())
                    renameTarget = null
                }) { Text("Save") }
            },
            dismissButton = { TextButton(onClick = { renameTarget = null }) { Text("Cancel") } },
        )
    }

    val pt = purgeTarget
    if (pt != null) {
        VaultorConfirmationDialog(
            title = "Delete permanently?",
            message = "\"${pt.title}\" and any managed media inside it will be permanently removed from this workspace.",
            confirmLabel = "Delete permanently",
            destructive = true,
            onConfirm = {
                onPurgeNote(pt)
                purgeTarget = null
            },
            onDismiss = { purgeTarget = null },
        )
    }
}
