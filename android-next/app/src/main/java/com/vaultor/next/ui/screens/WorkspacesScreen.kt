package com.vaultor.next.ui.screens

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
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
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.Cloud
import androidx.compose.material.icons.filled.CloudOff
import androidx.compose.material.icons.filled.Devices
import androidx.compose.material.icons.filled.Folder
import androidx.compose.material.icons.filled.Link
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Shield
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.unit.dp
import com.vaultor.next.gateway.PairedHostProfile
import com.vaultor.next.gateway.WorkspaceDescriptor
import com.vaultor.next.ui.components.StatusTone
import com.vaultor.next.ui.components.VaultorDestinationHeader
import com.vaultor.next.ui.components.VaultorSearchBar
import com.vaultor.next.ui.components.VaultorStatusBadge
import com.vaultor.next.ui.theme.LocalVaultorColors

@Composable
fun WorkspacesScreen(
    activeWorkspace: WorkspaceDescriptor,
    localWorkspaces: List<WorkspaceDescriptor>,
    hostedWorkspaces: List<WorkspaceDescriptor>,
    savedHosts: List<PairedHostProfile>,
    hostedRefreshBusy: Boolean,
    hostedRefreshError: String?,
    pendingOfflineByWorkspace: Map<String, Int>,
    switchingTargetName: String?,
    switchError: String?,
    showOnboardingCard: Boolean,
    onDismissOnboarding: () -> Unit,
    onSelectWorkspace: (WorkspaceDescriptor) -> Unit,
    onCreateLocalWorkspace: (String) -> Unit,
    onRefreshHosts: () -> Unit,
    onConnectHost: () -> Unit,
    onBack: () -> Unit,
) {
    BackHandler(onBack = onBack)
    val c = LocalVaultorColors.current
    var query by remember { mutableStateOf("") }
    var showCreateDialog by remember { mutableStateOf(false) }

    val totalCount = localWorkspaces.size + hostedWorkspaces.size
    val filteredLocal = remember(localWorkspaces, query) {
        if (query.isBlank()) localWorkspaces else localWorkspaces.filter { it.name.contains(query, ignoreCase = true) }
    }
    val filteredHosted = remember(hostedWorkspaces, query) {
        if (query.isBlank()) hostedWorkspaces else hostedWorkspaces.filter { it.name.contains(query, ignoreCase = true) }
    }
    val hostById = remember(savedHosts) { savedHosts.associateBy { it.hostId } }
    val hostedGroups = remember(filteredHosted) { filteredHosted.groupBy { it.hostId } }

    Scaffold(
        containerColor = c.canvas,
        topBar = {
            VaultorDestinationHeader(
                title = "Workspaces",
                navigationIcon = {
                    IconButton(onClick = onBack) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Back", tint = c.primaryText)
                    }
                },
                actions = {
                    if (savedHosts.isNotEmpty()) {
                        IconButton(onClick = onRefreshHosts, enabled = !hostedRefreshBusy) {
                            if (hostedRefreshBusy) {
                                CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp, color = c.accent)
                            } else {
                                Icon(Icons.Default.Refresh, contentDescription = "Refresh hosted workspaces", tint = c.primaryText)
                            }
                        }
                    }
                    IconButton(onClick = { showCreateDialog = true }) {
                        Icon(Icons.Default.Add, contentDescription = "Create local workspace", tint = c.accent)
                    }
                },
            )
        },
    ) { padding ->
        LazyColumn(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
                .navigationBarsPadding(),
            contentPadding = PaddingValues(bottom = 24.dp),
        ) {
            if (showOnboardingCard) {
                item(key = "ws:onboarding") {
                    Surface(
                        color = c.subtleSurface,
                        shape = RoundedCornerShape(12.dp),
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 16.dp, vertical = 8.dp),
                    ) {
                        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                Icon(Icons.Default.Shield, contentDescription = null, tint = c.accent, modifier = Modifier.size(20.dp))
                                Text("Welcome to Vaultor", style = MaterialTheme.typography.titleMedium, color = c.primaryText)
                            }
                            Text(
                                "On-device workspaces remain stored privately on Android. Pair a desktop Vaultor host anytime with a pairing code or a verified fingerprint.",
                                style = MaterialTheme.typography.bodySmall,
                                color = c.secondaryText,
                            )
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                Button(onClick = {
                                    onDismissOnboarding()
                                    showCreateDialog = true
                                }) { Text("Create local workspace") }
                                OutlinedButton(onClick = {
                                    onDismissOnboarding()
                                    onConnectHost()
                                }) { Text("Connect host") }
                            }
                            TextButton(onClick = onDismissOnboarding) {
                                Text("Continue with ${activeWorkspace.name}")
                            }
                        }
                    }
                }
            }

            if (switchingTargetName != null) {
                item(key = "ws:switching") {
                    VaultorStatusBadge(
                        label = "Switching to $switchingTargetName… preserving active work",
                        tone = StatusTone.Accent,
                        modifier = Modifier.padding(horizontal = 16.dp, vertical = 6.dp),
                    )
                }
            }
            if (!switchError.isNullOrBlank()) {
                item(key = "ws:switch_err") {
                    VaultorStatusBadge(
                        label = switchError,
                        tone = StatusTone.Error,
                        modifier = Modifier.padding(horizontal = 16.dp, vertical = 6.dp),
                    )
                }
            }

            if (totalCount > 5 || query.isNotEmpty()) {
                item(key = "ws:search") {
                    VaultorSearchBar(
                        query = query,
                        onQueryChange = { query = it },
                        placeholder = "Filter workspaces",
                        modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp),
                    )
                }
            }

            item(key = "ws:hdr_local") {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 16.dp, vertical = 8.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text("On this device", style = MaterialTheme.typography.titleSmall, color = c.accent)
                    TextButton(onClick = { showCreateDialog = true }) {
                        Text("Create workspace")
                    }
                }
            }

            items(filteredLocal, key = { "local:${it.id}" }) { ws ->
                WorkspaceRowItem(
                    ws = ws,
                    isActive = ws.id == activeWorkspace.id,
                    subtitle = "Private on-device SQLite workspace",
                    statusLabel = if (ws.id == activeWorkspace.id) "Active" else "On device",
                    statusTone = if (ws.id == activeWorkspace.id) StatusTone.Success else StatusTone.Neutral,
                    pendingCount = 0,
                    onClick = { onSelectWorkspace(ws) },
                )
            }

            item(key = "ws:hdr_hosted") {
                Spacer(Modifier.height(8.dp))
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 16.dp, vertical = 8.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text("Shared with me", style = MaterialTheme.typography.titleSmall, color = c.accent)
                    TextButton(onClick = onConnectHost) {
                        Text("Connect to host")
                    }
                }
            }

            if (!hostedRefreshError.isNullOrBlank()) {
                item(key = "ws:host_err") {
                    Row(
                        modifier = Modifier.padding(horizontal = 16.dp, vertical = 4.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        VaultorStatusBadge(
                            label = hostedRefreshError,
                            tone = StatusTone.Warning,
                            onClick = onRefreshHosts,
                        )
                    }
                }
            }

            if (filteredHosted.isEmpty()) {
                item(key = "ws:hosted_empty") {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clickable(onClick = onConnectHost)
                            .padding(horizontal = 16.dp, vertical = 14.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Icon(Icons.Default.Devices, contentDescription = null, tint = c.secondaryText, modifier = Modifier.size(20.dp))
                        Spacer(Modifier.width(12.dp))
                        Column(Modifier.weight(1f)) {
                            Text(
                                if (savedHosts.isEmpty()) "No connected desktop hosts" else "No shared workspaces loaded yet",
                                style = MaterialTheme.typography.bodyMedium,
                                color = c.primaryText,
                            )
                            Text(
                                if (savedHosts.isEmpty()) "Pair with a code or verify the host fingerprint manually." else "Tap refresh above or manage host workspace grants.",
                                style = MaterialTheme.typography.bodySmall,
                                color = c.secondaryText,
                            )
                        }
                    }
                    HorizontalDivider(color = c.divider, thickness = 0.75.dp)
                }
            } else {
                hostedGroups.forEach { (hostId, list) ->
                    val hostLabel = hostById[hostId]?.label ?: hostById[hostId]?.baseUrl ?: "Paired Host"
                    item(key = "ws:hostgrp:$hostId") {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .background(c.subtleSurface)
                                .padding(horizontal = 16.dp, vertical = 6.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Icon(Icons.Default.Link, contentDescription = null, tint = c.secondaryText, modifier = Modifier.size(15.dp))
                            Spacer(Modifier.width(6.dp))
                            Text(hostLabel, style = MaterialTheme.typography.labelMedium, color = c.secondaryText)
                        }
                    }
                    items(list, key = { "hosted:${it.id}" }) { ws ->
                        val pending = pendingOfflineByWorkspace[ws.id] ?: 0
                        val offlineWarn = !hostedRefreshError.isNullOrBlank()
                        val badgeText = when {
                            pending > 0 -> "$pending pending"
                            offlineWarn -> "Cached offline"
                            ws.canWrite -> "Read/Write"
                            else -> "Read only"
                        }
                        val tone = when {
                            pending > 0 -> StatusTone.Warning
                            offlineWarn -> StatusTone.Neutral
                            ws.id == activeWorkspace.id -> StatusTone.Success
                            else -> StatusTone.Accent
                        }
                        WorkspaceRowItem(
                            ws = ws,
                            isActive = ws.id == activeWorkspace.id,
                            subtitle = if (ws.hostUrl.isNotBlank()) ws.hostUrl else hostLabel,
                            statusLabel = badgeText,
                            statusTone = tone,
                            pendingCount = pending,
                            onClick = { onSelectWorkspace(ws) },
                        )
                    }
                }
            }
        }
    }

    if (showCreateDialog) {
        var name by remember { mutableStateOf("") }
        val clean = name.trim().replace(Regex("[\\\\/:*?\"<>|]"), "-")
        val isDup = clean.isNotEmpty() && localWorkspaces.any { it.name.equals(clean, ignoreCase = true) }
        AlertDialog(
            onDismissRequest = { showCreateDialog = false },
            containerColor = c.overlaySurface,
            title = { Text("Create local workspace", style = MaterialTheme.typography.titleMedium, color = c.primaryText) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedTextField(
                        value = name,
                        onValueChange = { name = it },
                        label = { Text("Workspace name") },
                        singleLine = true,
                        isError = isDup,
                        supportingText = {
                            if (isDup) Text("A local workspace named \"$clean\" already exists.")
                            else Text("Stored privately inside on-device app storage.")
                        },
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
            },
            confirmButton = {
                Button(
                    enabled = clean.isNotEmpty() && !isDup,
                    onClick = {
                        onCreateLocalWorkspace(clean)
                        showCreateDialog = false
                    },
                ) { Text("Create") }
            },
            dismissButton = {
                TextButton(onClick = { showCreateDialog = false }) { Text("Cancel") }
            },
        )
    }
}

@Composable
private fun WorkspaceRowItem(
    ws: WorkspaceDescriptor,
    isActive: Boolean,
    subtitle: String,
    statusLabel: String,
    statusTone: StatusTone,
    pendingCount: Int,
    onClick: () -> Unit,
) {
    val c = LocalVaultorColors.current
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .background(if (isActive) c.accentContainer.copy(alpha = 0.25f) else c.contentSurface)
            .clickable(onClick = onClick),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .defaultMinSize(minHeight = 60.dp)
                .padding(horizontal = 16.dp, vertical = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Icon(
                imageVector = if (ws.isHosted) Icons.Default.Cloud else Icons.Default.Folder,
                contentDescription = null,
                tint = if (isActive) c.accent else c.secondaryText,
                modifier = Modifier.size(20.dp),
            )
            Spacer(Modifier.width(12.dp))
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(ws.name, style = MaterialTheme.typography.bodyLarge, color = c.primaryText)
                Text(subtitle, style = MaterialTheme.typography.bodySmall, color = c.secondaryText, maxLines = 1)
            }
            Spacer(Modifier.width(8.dp))
            VaultorStatusBadge(label = statusLabel, tone = statusTone)
            if (isActive) {
                Spacer(Modifier.width(8.dp))
                Icon(Icons.Default.Check, contentDescription = "Active workspace", tint = c.accent, modifier = Modifier.size(18.dp))
            }
        }
        HorizontalDivider(color = c.divider, thickness = 0.75.dp)
    }
}
