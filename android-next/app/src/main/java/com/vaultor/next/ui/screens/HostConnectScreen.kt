package com.vaultor.next.ui.screens

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.AddLink
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.Computer
import androidx.compose.material.icons.filled.DeleteOutline
import androidx.compose.material.icons.filled.ContentPaste
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.VerifiedUser
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Tab
import androidx.compose.material3.TabRow
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.vaultor.next.gateway.CandidateHostProbe
import com.vaultor.next.gateway.HostConnectionSecurityException
import com.vaultor.next.gateway.HostProfileStore
import com.vaultor.next.gateway.HostedWorkspaceGateway
import com.vaultor.next.gateway.PairedHostProfile
import com.vaultor.next.gateway.PairingRequestEndedException
import com.vaultor.next.gateway.PendingPairing
import com.vaultor.next.gateway.WorkspaceDescriptor
import com.vaultor.next.offline.PendingSyncOp
import com.vaultor.next.ui.components.StatusTone
import com.vaultor.next.ui.components.VaultorConfirmationDialog
import com.vaultor.next.ui.components.VaultorDestinationHeader
import com.vaultor.next.ui.components.VaultorEmptyState
import com.vaultor.next.ui.components.VaultorSettingsSection
import com.vaultor.next.ui.components.VaultorStatusBadge
import com.vaultor.next.ui.theme.LocalVaultorColors
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

private fun formatGroupedFingerprint(fp: String): String =
    fp.uppercase().chunked(4).chunked(4).joinToString("\n") { it.joinToString(" ") }

/**
 * Redesigned Connections destination (SCR-14 / UI-R4):
 * Separates connected-host management from guided verified enrollment (QR or Manual + FP),
 * keeps device pairing distinct from per-workspace grants, and warns before removing a host
 * that has pending offline edits.
 */
@Composable
fun HostConnectScreen(
    hostedGateway: HostedWorkspaceGateway,
    profileStore: HostProfileStore,
    savedHosts: List<PairedHostProfile>,
    cachedWorkspaces: List<WorkspaceDescriptor>,
    pendingOps: List<PendingSyncOp>,
    onHostsChanged: (List<PairedHostProfile>) -> Unit,
    onWorkspacesDiscovered: (PairedHostProfile, List<WorkspaceDescriptor>) -> Unit,
    onSelectWorkspace: (WorkspaceDescriptor) -> Unit,
    onBack: () -> Unit,
) {
    BackHandler(onBack = onBack)
    val c = LocalVaultorColors.current
    val scope = rememberCoroutineScope()

    var showPairingFlow by remember { mutableStateOf(false) }
    var methodTab by remember { mutableIntStateOf(0) } // 0 = QR payload, 1 = Manual address + FP
    var qrInput by remember { mutableStateOf("") }
    var urlInput by remember { mutableStateOf("https://10.0.2.2:") }
    var expectedFingerprint by remember { mutableStateOf("") }
    var deviceLabel by remember { mutableStateOf("Vaultor Android") }
    var candidate by remember { mutableStateOf<CandidateHostProbe?>(null) }
    var pending by remember { mutableStateOf<PendingPairing?>(null) }
    var pairedSummary by remember { mutableStateOf<Pair<PairedHostProfile, List<WorkspaceDescriptor>>?>(null) }
    var busy by remember { mutableStateOf(false) }
    var errorMsg by remember { mutableStateOf<String?>(null) }
    var statusMsg by remember { mutableStateOf<String?>(null) }

    var editAddressTarget by remember { mutableStateOf<PairedHostProfile?>(null) }
    var editAddressValue by remember { mutableStateOf("") }
    var removeConfirmTarget by remember { mutableStateOf<PairedHostProfile?>(null) }

    fun friendlySecurityError(t: Throwable): String = when (t) {
        is HostConnectionSecurityException ->
            t.message ?: "Host identity does not match. Verify the CA fingerprint on the host."
        else -> t.message ?: "Could not reach host"
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(c.canvas)
            .navigationBarsPadding(),
    ) {
        VaultorDestinationHeader(
            title = "Connections",
            statusLabel = if (savedHosts.isEmpty()) "No hosts paired" else "${savedHosts.size} paired",
            statusTone = if (savedHosts.isEmpty()) StatusTone.Neutral else StatusTone.Success,
            navigationIcon = {
                IconButton(onClick = onBack) {
                    Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Back", tint = c.primaryText)
                }
            },
            actions = {
                if (!showPairingFlow) {
                    IconButton(
                        onClick = {
                            errorMsg = null
                            statusMsg = null
                            pairedSummary = null
                            showPairingFlow = true
                        },
                        modifier = Modifier.testTag("btn_start_pair"),
                    ) {
                        Icon(Icons.Default.AddLink, contentDescription = "Connect device", tint = c.accent)
                    }
                }
            },
        )

        LazyColumn(
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            if (errorMsg != null) {
                item {
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(12.dp))
                            .background(c.errorContainer)
                            .padding(14.dp),
                    ) {
                        Text(errorMsg!!, style = MaterialTheme.typography.bodySmall, color = c.error)
                    }
                }
            }
            if (statusMsg != null) {
                item {
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(12.dp))
                            .background(c.successContainer)
                            .padding(14.dp),
                    ) {
                        Text(statusMsg!!, style = MaterialTheme.typography.bodySmall, color = c.success)
                    }
                }
            }

            if (pairedSummary != null) {
                val (host, spaces) = pairedSummary!!
                item {
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(14.dp))
                            .background(c.contentSurface)
                            .border(1.dp, c.success, RoundedCornerShape(14.dp))
                            .padding(16.dp),
                        verticalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            Icon(Icons.Default.CheckCircle, contentDescription = null, tint = c.success)
                            Text("Connected to ${host.label}", style = MaterialTheme.typography.titleMedium, color = c.primaryText)
                        }
                        if (spaces.isEmpty()) {
                            Text(
                                "This device is paired, but no workspaces have been granted to it yet. Grant workspace access on ${host.label}.",
                                style = MaterialTheme.typography.bodySmall,
                                color = c.secondaryText,
                            )
                        } else {
                            Text(
                                "Select a shared workspace to open:",
                                style = MaterialTheme.typography.bodySmall,
                                color = c.secondaryText,
                            )
                            spaces.forEach { ws ->
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .clip(RoundedCornerShape(10.dp))
                                        .background(c.subtleSurface)
                                        .clickable { onSelectWorkspace(ws) }
                                        .padding(12.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                ) {
                                    Text(ws.name, style = MaterialTheme.typography.titleSmall, color = c.primaryText)
                                    VaultorStatusBadge(
                                        label = if (ws.canWrite) "Can edit" else "Read only",
                                        tone = if (ws.canWrite) StatusTone.Accent else StatusTone.Neutral,
                                    )
                                }
                            }
                        }
                        Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                            TextButton(onClick = { pairedSummary = null; showPairingFlow = false }) { Text("Done") }
                        }
                    }
                }
            }

            if (showPairingFlow) {
                item {
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(14.dp))
                            .background(c.contentSurface)
                            .border(1.dp, c.divider, RoundedCornerShape(14.dp))
                            .padding(16.dp),
                        verticalArrangement = Arrangement.spacedBy(12.dp),
                    ) {
                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                            Text("Connect to a Vaultor host", style = MaterialTheme.typography.titleMedium, color = c.primaryText)
                            TextButton(onClick = { showPairingFlow = false; pending = null; errorMsg = null }) {
                                Text("Close")
                            }
                        }

                        if (pending != null) {
                            val p = pending!!
                            Text("Verify matching 6-digit code on the host", style = MaterialTheme.typography.titleSmall, color = c.primaryText)
                            Box(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clip(RoundedCornerShape(12.dp))
                                    .background(c.accentContainer)
                                    .padding(vertical = 18.dp),
                                contentAlignment = Alignment.Center,
                            ) {
                                Text(
                                    text = p.code,
                                    style = MaterialTheme.typography.headlineMedium,
                                    fontWeight = FontWeight.Bold,
                                    fontFamily = FontFamily.Monospace,
                                    color = c.onAccentContainer,
                                )
                            }
                            Text(
                                "Pinned CA: ${p.fingerprint.take(16)}…",
                                style = MaterialTheme.typography.labelSmall,
                                fontFamily = FontFamily.Monospace,
                                color = c.secondaryText,
                            )
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                Button(
                                    enabled = !busy,
                                    onClick = {
                                        errorMsg = null
                                        busy = true
                                        scope.launch {
                                            runCatching {
                                                withContext(Dispatchers.IO) {
                                                    val approved = hostedGateway.pollPairing(p, deviceLabel)
                                                        ?: error("Still waiting for approval on host")
                                                    profileStore.upsert(approved)
                                                    val wss = runCatching { hostedGateway.listHostWorkspaces(approved) }.getOrDefault(emptyList())
                                                    approved to wss
                                                }
                                            }.onSuccess { (approved, wss) ->
                                                pending = null
                                                showPairingFlow = false
                                                pairedSummary = approved to wss
                                                onHostsChanged(profileStore.list())
                                                onWorkspacesDiscovered(approved, wss)
                                                statusMsg = "Paired ${approved.label} (${wss.size} shared workspace${if (wss.size == 1) "" else "s"})."
                                            }.onFailure { err ->
                                                if (err is PairingRequestEndedException && pending == p) {
                                                    pending = null
                                                }
                                                errorMsg = friendlySecurityError(err)
                                            }
                                            busy = false
                                        }
                                    },
                                ) {
                                    Text(if (busy) "Checking…" else "Confirm approval")
                                }
                                OutlinedButton(onClick = { pending = null; errorMsg = null }) {
                                    Text("Cancel")
                                }
                            }
                        } else {
                            OutlinedTextField(
                                value = deviceLabel,
                                onValueChange = { deviceLabel = it },
                                label = { Text("Name for this device") },
                                singleLine = true,
                                modifier = Modifier.fillMaxWidth(),
                            )

                            TabRow(selectedTabIndex = methodTab, containerColor = c.contentSurface) {
                                Tab(
                                    selected = methodTab == 0,
                                    onClick = { methodTab = 0; errorMsg = null },
                                    text = { Text("Paste code") },
                                    icon = { Icon(Icons.Default.ContentPaste, null) },
                                )
                                Tab(
                                    selected = methodTab == 1,
                                    onClick = { methodTab = 1; errorMsg = null },
                                    text = { Text("Manual entry") },
                                    icon = { Icon(Icons.Default.VerifiedUser, null) },
                                )
                            }

                            if (methodTab == 0) {
                                Text(
                                    "Copy the pairing code from your host’s Share Workspaces screen and paste it here. The code carries the host address and CA fingerprint.",
                                    style = MaterialTheme.typography.bodySmall,
                                    color = c.secondaryText,
                                )
                                OutlinedTextField(
                                    value = qrInput,
                                    onValueChange = { qrInput = it },
                                    label = { Text("Pairing code") },
                                    minLines = 2,
                                    maxLines = 4,
                                    modifier = Modifier.fillMaxWidth(),
                                )
                                Button(
                                    enabled = !busy && qrInput.isNotBlank(),
                                    onClick = {
                                        errorMsg = null
                                        busy = true
                                        scope.launch {
                                            runCatching {
                                                withContext(Dispatchers.IO) {
                                                    hostedGateway.enrollFromPairingQr(qrInput, deviceLabel)
                                                }
                                            }.onSuccess {
                                                pending = it
                                            }.onFailure { err ->
                                                errorMsg = friendlySecurityError(err)
                                            }
                                            busy = false
                                        }
                                    },
                                ) {
                                    Text(if (busy) "Starting…" else "Pair with code")
                                }
                            } else {
                                Text(
                                    "Probing discovers a candidate endpoint only. Never trust a host unless its fingerprint matches your host display.",
                                    style = MaterialTheme.typography.bodySmall,
                                    color = c.secondaryText,
                                )
                                OutlinedTextField(
                                    value = urlInput,
                                    onValueChange = { urlInput = it },
                                    label = { Text("Host HTTPS address") },
                                    singleLine = true,
                                    modifier = Modifier.fillMaxWidth(),
                                )
                                if (candidate != null) {
                                    Column(
                                        modifier = Modifier
                                            .fillMaxWidth()
                                            .clip(RoundedCornerShape(10.dp))
                                            .background(c.warningContainer)
                                            .padding(12.dp),
                                        verticalArrangement = Arrangement.spacedBy(4.dp),
                                    ) {
                                        Text(
                                            "Unverified candidate responded",
                                            style = MaterialTheme.typography.labelLarge,
                                            color = c.warning,
                                        )
                                        Text(
                                            formatGroupedFingerprint(candidate!!.candidateFingerprint),
                                            style = MaterialTheme.typography.labelSmall,
                                            fontFamily = FontFamily.Monospace,
                                            color = c.primaryText,
                                        )
                                    }
                                }
                                OutlinedTextField(
                                    value = expectedFingerprint,
                                    onValueChange = { expectedFingerprint = it },
                                    label = { Text("Verified CA SHA-256 fingerprint") },
                                    singleLine = true,
                                    modifier = Modifier.fillMaxWidth(),
                                )
                                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                    OutlinedButton(
                                        enabled = !busy,
                                        onClick = {
                                            errorMsg = null
                                            busy = true
                                            scope.launch {
                                                runCatching {
                                                    withContext(Dispatchers.IO) { hostedGateway.probeCandidateHost(urlInput) }
                                                }.onSuccess {
                                                    candidate = it
                                                }.onFailure { err ->
                                                    errorMsg = friendlySecurityError(err)
                                                }
                                                busy = false
                                            }
                                        },
                                    ) {
                                        Text("Probe candidate")
                                    }
                                    Button(
                                        enabled = !busy && expectedFingerprint.isNotBlank(),
                                        onClick = {
                                            errorMsg = null
                                            busy = true
                                            scope.launch {
                                                runCatching {
                                                    withContext(Dispatchers.IO) {
                                                        hostedGateway.enrollWithVerifiedFingerprint(
                                                            baseUrl = urlInput,
                                                            expectedFingerprint = expectedFingerprint,
                                                            label = deviceLabel,
                                                        )
                                                    }
                                                }.onSuccess {
                                                    pending = it
                                                }.onFailure { err ->
                                                    errorMsg = friendlySecurityError(err)
                                                }
                                                busy = false
                                            }
                                        },
                                    ) {
                                        Text(if (busy) "Starting…" else "Request pairing")
                                    }
                                }
                            }
                        }
                    }
                }
            }

            if (savedHosts.isEmpty() && !showPairingFlow) {
                item {
                    VaultorEmptyState(
                        icon = Icons.Default.Computer,
                        title = "No paired devices yet",
                        message = "Connect to Vaultor on your computer or another Android device to browse and edit shared workspaces with pinned TLS verification.",
                        primaryLabel = "Connect a device",
                        onPrimaryClick = { showPairingFlow = true },
                    )
                }
            } else if (savedHosts.isNotEmpty()) {
                item {
                    VaultorSettingsSection(title = "Paired devices") {
                        savedHosts.forEachIndexed { idx, host ->
                            val hostSpaces = cachedWorkspaces.filter { it.hostId == host.hostId }
                            val hostPending = pendingOps.count { it.hostId == host.hostId }
                            Column(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(16.dp),
                                verticalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                                    Icon(Icons.Default.Computer, contentDescription = null, tint = c.accent)
                                    Column(Modifier.weight(1f)) {
                                        Text(host.label, style = MaterialTheme.typography.titleMedium, color = c.primaryText)
                                        Text(host.baseUrl, style = MaterialTheme.typography.bodySmall, color = c.secondaryText)
                                    }
                                    VaultorStatusBadge(
                                        label = "${hostSpaces.size} workspace${if (hostSpaces.size == 1) "" else "s"}",
                                        tone = if (hostSpaces.isNotEmpty()) StatusTone.Accent else StatusTone.Neutral,
                                    )
                                }
                                Text(
                                    "Pinned CA ${host.fingerprint.take(16)}…",
                                    style = MaterialTheme.typography.labelSmall,
                                    fontFamily = FontFamily.Monospace,
                                    color = c.secondaryText,
                                )
                                if (hostPending > 0) {
                                    VaultorStatusBadge(
                                        label = "$hostPending pending offline change${if (hostPending == 1) "" else "s"}",
                                        tone = StatusTone.Warning,
                                    )
                                }
                                FlowRow(
                                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                                    verticalArrangement = Arrangement.spacedBy(4.dp),
                                ) {
                                    OutlinedButton(
                                        enabled = !busy,
                                        onClick = {
                                            errorMsg = null
                                            busy = true
                                            scope.launch {
                                                runCatching {
                                                    withContext(Dispatchers.IO) { hostedGateway.listHostWorkspaces(host) }
                                                }.onSuccess { wss ->
                                                    onWorkspacesDiscovered(host, wss)
                                                    statusMsg = if (wss.isEmpty()) {
                                                        "Connected to ${host.label}; no workspaces granted yet."
                                                    } else {
                                                        "Refreshed ${wss.size} shared workspace(s) on ${host.label}."
                                                    }
                                                }.onFailure { err ->
                                                    errorMsg = friendlySecurityError(err)
                                                }
                                                busy = false
                                            }
                                        },
                                    ) {
                                        Icon(Icons.Default.Refresh, contentDescription = null)
                                        Spacer(Modifier.width(4.dp))
                                        Text("Refresh", maxLines = 1, softWrap = false)
                                    }
                                    TextButton(onClick = {
                                        editAddressTarget = host
                                        editAddressValue = host.baseUrl
                                    }) {
                                        Text("Change URL", maxLines = 1, softWrap = false)
                                    }
                                    TextButton(onClick = { removeConfirmTarget = host }) {
                                        Icon(Icons.Default.DeleteOutline, contentDescription = null, tint = c.error)
                                        Spacer(Modifier.width(4.dp))
                                        Text("Disconnect", color = c.error, maxLines = 1, softWrap = false)
                                    }
                                }
                            }
                            if (idx < savedHosts.lastIndex) {
                                HorizontalDivider(color = c.divider, thickness = 0.5.dp)
                            }
                        }
                    }
                }
            }
        }
    }

    val editing = editAddressTarget
    if (editing != null) {
        AlertDialog(
            onDismissRequest = { editAddressTarget = null },
            containerColor = c.overlaySurface,
            title = { Text("Update host address", style = MaterialTheme.typography.titleMedium) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(
                        "The new endpoint must verify cleanly against the pinned CA (${editing.fingerprint.take(12)}…) and matching host ID.",
                        style = MaterialTheme.typography.bodySmall,
                        color = c.secondaryText,
                    )
                    OutlinedTextField(
                        value = editAddressValue,
                        onValueChange = { editAddressValue = it },
                        label = { Text("HTTPS address") },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
            },
            confirmButton = {
                Button(onClick = {
                    errorMsg = null
                    scope.launch {
                        runCatching {
                            withContext(Dispatchers.IO) {
                                hostedGateway.updateHostAddress(editing, editAddressValue, profileStore)
                            }
                        }.onSuccess { updated ->
                            editAddressTarget = null
                            onHostsChanged(profileStore.list())
                            statusMsg = "Verified & updated address to ${updated.baseUrl}"
                        }.onFailure { err ->
                            editAddressTarget = null
                            errorMsg = friendlySecurityError(err)
                        }
                    }
                }) { Text("Verify & save") }
            },
            dismissButton = { TextButton(onClick = { editAddressTarget = null }) { Text("Cancel") } },
        )
    }

    val disconnecting = removeConfirmTarget
    if (disconnecting != null) {
        val pendingCount = pendingOps.count { it.hostId == disconnecting.hostId }
        val warning = if (pendingCount > 0) {
            "Disconnecting forgets credentials for ${disconnecting.label}. There are $pendingCount unsynced offline edit(s) queued — keeping queued records locally avoids losing your text, or clear them under Sync & recovery."
        } else {
            "Disconnecting removes ${disconnecting.label} and its Keystore-protected token from this device. You can pair again later."
        }
        VaultorConfirmationDialog(
            title = "Disconnect ${disconnecting.label}?",
            message = warning,
            confirmLabel = "Disconnect",
            destructive = true,
            onConfirm = {
                profileStore.remove(disconnecting.hostId)
                onHostsChanged(profileStore.list())
                statusMsg = "Disconnected ${disconnecting.label}"
                removeConfirmTarget = null
            },
            onDismiss = { removeConfirmTarget = null },
        )
    }
}
