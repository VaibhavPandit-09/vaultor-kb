package com.vaultor.next.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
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
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.NoteAdd
import androidx.compose.material.icons.filled.Article
import androidx.compose.material.icons.filled.ChevronRight
import androidx.compose.material.icons.filled.Folder
import androidx.compose.material.icons.filled.Star
import androidx.compose.material.icons.filled.SyncProblem
import androidx.compose.material.icons.filled.Warning
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.vaultor.next.gateway.CollectionSummary
import com.vaultor.next.gateway.DraftSummary
import com.vaultor.next.gateway.LibraryView
import com.vaultor.next.gateway.NoteSummary
import com.vaultor.next.gateway.WorkspaceDescriptor
import com.vaultor.next.ui.components.StatusTone
import com.vaultor.next.ui.components.VaultorEmptyState
import com.vaultor.next.ui.components.VaultorResourceRow
import com.vaultor.next.ui.components.VaultorStatusBadge
import com.vaultor.next.ui.components.formatVaultorRelativeTime
import com.vaultor.next.ui.theme.LocalVaultorColors

@Composable
fun HomeScreen(
    workspace: WorkspaceDescriptor,
    notes: List<NoteSummary>,
    collections: List<CollectionSummary>,
    drafts: List<DraftSummary>,
    pendingOfflineCount: Int,
    onCreateNote: () -> Unit,
    onOpenNote: (String) -> Unit,
    onBrowseLibrary: (LibraryView) -> Unit,
    onSelectCollection: (String) -> Unit,
    onOpenOfflineSync: () -> Unit,
) {
    val c = LocalVaultorColors.current
    val wsKey = workspace.id
    val continueNote = notes.firstOrNull()
    val pinnedNotes = notes.filter { it.pinned }.take(4)
    val recentNotes = notes.drop(if (continueNote != null) 1 else 0).take(10)
    val topCollections = collections.sortedByDescending { it.pinned }.take(4)

    if (notes.isEmpty() && drafts.isEmpty() && pendingOfflineCount == 0) {
        Column(
            modifier = Modifier
                .fillMaxSize()
                .background(c.canvas),
            verticalArrangement = Arrangement.Center,
        ) {
            VaultorEmptyState(
                icon = Icons.AutoMirrored.Filled.NoteAdd,
                title = "Your workspace is ready",
                message = "Create your first note in ${workspace.name}, or open Library to organize collections and tags.",
                primaryLabel = "New note",
                onPrimaryClick = onCreateNote,
                secondaryLabel = "Browse library",
                onSecondaryClick = { onBrowseLibrary(LibraryView.All) },
            )
        }
        return
    }

    LazyColumn(
        modifier = Modifier
            .fillMaxSize()
            .background(c.canvas),
        contentPadding = PaddingValues(bottom = 24.dp),
    ) {
        if (drafts.isNotEmpty() || pendingOfflineCount > 0) {
            item(key = "hdr:attention:$wsKey") {
                SectionHeader(title = "Needs attention")
            }
            if (pendingOfflineCount > 0) {
                item(key = "attn:offline:$wsKey") {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .background(c.warningContainer.copy(alpha = 0.55f))
                            .clickable(onClick = onOpenOfflineSync)
                            .defaultMinSize(minHeight = 56.dp)
                            .padding(horizontal = 16.dp, vertical = 10.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Icon(Icons.Default.SyncProblem, contentDescription = null, tint = c.warning, modifier = Modifier.size(20.dp))
                        Spacer(Modifier.width(12.dp))
                        Column(Modifier.weight(1f)) {
                            Text(
                                "$pendingOfflineCount offline ${if (pendingOfflineCount == 1) "change" else "changes"} waiting to sync",
                                style = MaterialTheme.typography.bodyLarge,
                                color = c.primaryText,
                            )
                            Text("Review queue & conflicts", style = MaterialTheme.typography.bodySmall, color = c.secondaryText)
                        }
                        Icon(Icons.Default.ChevronRight, contentDescription = null, tint = c.secondaryText)
                    }
                    HorizontalDivider(color = c.divider, thickness = 0.75.dp)
                }
            }
            items(drafts, key = { "attn:draft:$wsKey:${it.id}:${it.sequence}" }) { d ->
                VaultorResourceRow(
                    title = d.title.ifBlank { "Untitled recovered draft" },
                    subtitle = "Protected draft · ${formatVaultorRelativeTime(d.updatedAt).ifBlank { "Recover now" }}",
                    leadingIcon = Icons.Default.Warning,
                    badges = listOf("Needs review"),
                    onClick = { onOpenNote(d.id) },
                )
            }
        }

        if (continueNote != null) {
            item(key = "hdr:continue:$wsKey") {
                SectionHeader(title = "Continue")
            }
            item(key = "cont:note:$wsKey:${continueNote.id}") {
                VaultorResourceRow(
                    title = continueNote.title,
                    subtitle = formatVaultorRelativeTime(continueNote.updatedAt).ifBlank { "Last active note" },
                    leadingIcon = Icons.Default.Article,
                    badges = if (continueNote.pinned) listOf("Pinned") else emptyList(),
                    onClick = { onOpenNote(continueNote.id) },
                )
            }
        }

        if (pinnedNotes.isNotEmpty()) {
            item(key = "hdr:pinned:$wsKey") {
                SectionHeader(
                    title = "Pinned",
                    actionLabel = "All pinned",
                    onAction = { onBrowseLibrary(LibraryView.Pinned) },
                )
            }
            items(pinnedNotes, key = { "pin:note:$wsKey:${it.id}" }) { n ->
                VaultorResourceRow(
                    title = n.title,
                    subtitle = formatVaultorRelativeTime(n.updatedAt),
                    leadingIcon = Icons.Default.Star,
                    onClick = { onOpenNote(n.id) },
                )
            }
        }

        if (recentNotes.isNotEmpty()) {
            item(key = "hdr:recent:$wsKey") {
                SectionHeader(
                    title = "Recent",
                    actionLabel = "Browse library",
                    onAction = { onBrowseLibrary(LibraryView.All) },
                )
            }
            items(recentNotes, key = { "recent:note:$wsKey:${it.id}" }) { n ->
                VaultorResourceRow(
                    title = n.title,
                    subtitle = formatVaultorRelativeTime(n.updatedAt),
                    leadingIcon = Icons.Default.Article,
                    onClick = { onOpenNote(n.id) },
                )
            }
        }

        if (topCollections.isNotEmpty()) {
            item(key = "hdr:cols:$wsKey") {
                SectionHeader(
                    title = "Collections",
                    actionLabel = "See all",
                    onAction = { onBrowseLibrary(LibraryView.All) },
                )
            }
            items(topCollections, key = { "col:$wsKey:${it.id}" }) { col ->
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .background(c.contentSurface)
                        .clickable { onSelectCollection(col.id) },
                ) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .defaultMinSize(minHeight = 52.dp)
                            .padding(horizontal = 16.dp, vertical = 10.dp),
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
        }
    }
}

@Composable
private fun SectionHeader(
    title: String,
    actionLabel: String? = null,
    onAction: (() -> Unit)? = null,
) {
    val c = LocalVaultorColors.current
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(start = 16.dp, end = 8.dp, top = 14.dp, bottom = 4.dp),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(title, style = MaterialTheme.typography.titleSmall, color = c.accent)
        if (actionLabel != null && onAction != null) {
            TextButton(onClick = onAction) {
                Text(actionLabel)
            }
        }
    }
}
