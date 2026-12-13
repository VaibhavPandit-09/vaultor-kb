package com.vaultor.next.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.QrCode2
import androidx.compose.material.icons.filled.VerifiedUser
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.vaultor.next.gateway.*
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * Dedicated destination for out-of-band fingerprint/QR host enrollment, TLS verification,
 * address updates, and managing Keystore-sealed host credentials.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun HostConnectScreen(
    hostedGateway: HostedWorkspaceGateway,
    profileStore: HostProfileStore,
    savedHosts: List<PairedHostProfile>,
    onHostsChanged: (List<PairedHostProfile>) -> Unit,
    onPaired: (PairedHostProfile, List<WorkspaceDescriptor>) -> Unit,
    onBack: () -> Unit,
) {
    BackHandler(onBack = onBack)
    val scope = rememberCoroutineScope()

    var mode by remember { mutableStateOf("manual") } // "manual" | "qr"
    var url by remember { mutableStateOf("https://192.168.") }
    var expectedFingerprint by remember { mutableStateOf("") }
    var qrPayload by remember { mutableStateOf("") }
    var label by remember { mutableStateOf("Vaultor Android Next") }

    var candidateProbe by remember { mutableStateOf<CandidateHostProbe?>(null) }
    var pending by remember { mutableStateOf<PendingPairing?>(null) }
    var busy by remember { mutableStateOf(false) }
    var errorMsg by remember { mutableStateOf<String?>(null) }
    var statusMsg by remember { mutableStateOf<String?>(null) }

    var editAddressTarget by remember { mutableStateOf<PairedHostProfile?>(null) }
    var editAddressValue by remember { mutableStateOf("") }

    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text("Connect & Manage Hosts") },
                navigationIcon = {
                    IconButton(onClick = onBack) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Back")
                    }
                },
            )
        },
    ) { padding ->
        LazyColumn(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding),
            contentPadding = PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            item {
                Text(
                    "Trust requires verifying the host's SHA-256 CA fingerprint out-of-band (from desktop Settings -> Hosting or a Pairing QR). Probes discover candidate identities without granting trust.",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }

            if (pending == null) {
                item {
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        FilterChip(
                            selected = mode == "manual",
                            onClick = { mode = "manual"; errorMsg = null },
                            label = { Text("Manual + Fingerprint") },
                            leadingIcon = { Icon(Icons.Default.VerifiedUser, null, Modifier.size(16.dp)) },
                        )
                        FilterChip(
                            selected = mode == "qr",
                            onClick = { mode = "qr"; errorMsg = null },
                            label = { Text("Pairing QR Payload") },
                            leadingIcon = { Icon(Icons.Default.QrCode2, null, Modifier.size(16.dp)) },
                        )
                    }
                }

                item {
                    OutlinedTextField(
                        value = label,
                        onValueChange = { label = it },
                        label = { Text("This device label") },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth(),
                    )
                }

                if (mode == "qr") {
                    item {
                        OutlinedTextField(
                            value = qrPayload,
                            onValueChange = { qrPayload = it },
                            label = { Text("Paste vaultor-next:{...} QR payload") },
                            minLines = 3,
                            modifier = Modifier.fillMaxWidth().testTag("qr_payload_input"),
                        )
                        Spacer(Modifier.height(8.dp))
                        Button(
                            enabled = !busy && qrPayload.isNotBlank(),
                            onClick = {
                                errorMsg = null
                                statusMsg = null
                                busy = true
                                scope.launch {
                                    runCatching {
                                        withContext(Dispatchers.IO) { hostedGateway.enrollFromPairingQr(qrPayload, label) }
                                    }.onSuccess {
                                        pending = it
                                    }.onFailure {
                                        errorMsg = it.message ?: "QR enrollment failed"
                                    }
                                    busy = false
                                }
                            },
                        ) {
                            Text(if (busy) "Connecting..." else "Verify QR & Request Pairing")
                        }
                    }
                } else {
                    item {
                        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            OutlinedTextField(
                                value = url,
                                onValueChange = { url = it; candidateProbe = null },
                                label = { Text("Host HTTPS URL (https://ip:port)") },
                                singleLine = true,
                                modifier = Modifier.fillMaxWidth().testTag("host_url_input"),
                            )
                            OutlinedTextField(
                                value = expectedFingerprint,
                                onValueChange = { expectedFingerprint = it },
                                label = { Text("Verified 64-char CA SHA-256 fingerprint") },
                                supportingText = { Text("Compare against Vaultor Desktop Settings -> Hosting") },
                                textStyle = LocalTextStyle.current.copy(fontFamily = FontFamily.Monospace),
                                modifier = Modifier.fillMaxWidth().testTag("host_fp_input"),
                            )
                            val probe = candidateProbe
                            if (probe != null) {
                                Surface(
                                    color = MaterialTheme.colorScheme.surfaceContainerHigh,
                                    shape = MaterialTheme.shapes.small,
                                    modifier = Modifier.fillMaxWidth(),
                                ) {
                                    Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                        Text(
                                            "Untrusted candidate host discovered",
                                            style = MaterialTheme.typography.labelMedium,
                                            color = MaterialTheme.colorScheme.error,
                                        )
                                        Text("Candidate Host ID: ${probe.candidateHostId}", style = MaterialTheme.typography.bodySmall)
                                        Text(
                                            "Candidate SHA-256: ${probe.candidateFingerprint}",
                                            style = MaterialTheme.typography.bodySmall,
                                            fontFamily = FontFamily.Monospace,
                                        )
                                        Text(
                                            "Confirm this exact digest on Windows before copying or entering it above.",
                                            style = MaterialTheme.typography.labelSmall,
                                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                                        )
                                    }
                                }
                            }
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                OutlinedButton(
                                    enabled = !busy,
                                    onClick = {
                                        errorMsg = null
                                        statusMsg = null
                                        busy = true
                                        scope.launch {
                                            runCatching {
                                                withContext(Dispatchers.IO) { hostedGateway.probeCandidateHost(url) }
                                            }.onSuccess {
                                                candidateProbe = it
                                            }.onFailure {
                                                errorMsg = it.message ?: "Candidate probe failed"
                                            }
                                            busy = false
                                        }
                                    },
                                ) {
                                    Text("Probe Candidate")
                                }
                                Button(
                                    enabled = !busy && expectedFingerprint.isNotBlank(),
                                    onClick = {
                                        errorMsg = null
                                        statusMsg = null
                                        busy = true
                                        scope.launch {
                                            runCatching {
                                                withContext(Dispatchers.IO) {
                                                    hostedGateway.enrollWithVerifiedFingerprint(url, expectedFingerprint, label)
                                                }
                                            }.onSuccess {
                                                pending = it
                                            }.onFailure {
                                                errorMsg = it.message ?: "Verified enrollment failed"
                                            }
                                            busy = false
                                        }
                                    },
                                ) {
                                    Text(if (busy) "Starting..." else "Request Pairing")
                                }
                            }
                        }
                    }
                }
            } else {
                val p = pending!!
                item {
                    Surface(
                        color = MaterialTheme.colorScheme.surfaceContainerHigh,
                        shape = MaterialTheme.shapes.medium,
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            Text("Approve pairing code on host:", style = MaterialTheme.typography.titleSmall)
                            Text(p.code, style = MaterialTheme.typography.headlineMedium, fontWeight = FontWeight.Bold)
                            Text(
                                "Pinned CA: ${p.fingerprint.take(16)}…",
                                style = MaterialTheme.typography.labelSmall,
                                fontFamily = FontFamily.Monospace,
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
                                                    val approved = hostedGateway.pollPairing(p, label)
                                                        ?: error("Still waiting for host approval")
                                                    profileStore.upsert(approved)
                                                    val wss = hostedGateway.listHostWorkspaces(approved)
                                                    approved to wss
                                                }
                                            }.onSuccess { (approved, wss) ->
                                                pending = null
                                                onHostsChanged(profileStore.list())
                                                onPaired(approved, wss)
                                            }.onFailure {
                                                errorMsg = it.message ?: "Pairing check failed"
                                            }
                                            busy = false
                                        }
                                    },
                                ) {
                                    Text(if (busy) "Checking..." else "Check Host Approval")
                                }
                                OutlinedButton(onClick = { pending = null; errorMsg = null }) {
                                    Text("Cancel")
                                }
                            }
                        }
                    }
                }
            }

            if (errorMsg != null) {
                item {
                    Text(errorMsg!!, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall)
                }
            }
            if (statusMsg != null) {
                item {
                    Text(statusMsg!!, color = MaterialTheme.colorScheme.primary, style = MaterialTheme.typography.bodySmall)
                }
            }

            item {
                HorizontalDivider(Modifier.padding(vertical = 4.dp))
                Text("Keystore-Protected Paired Hosts (${savedHosts.size})", style = MaterialTheme.typography.titleMedium)
            }

            if (savedHosts.isEmpty()) {
                item {
                    Text(
                        "No paired desktop or peer hosts saved yet.",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            } else {
                items(savedHosts, key = { it.hostId }) { host ->
                    Column(Modifier.fillMaxWidth().padding(vertical = 6.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                            Column(Modifier.weight(1f)) {
                                Text(host.label, style = MaterialTheme.typography.titleSmall)
                                Text(host.baseUrl, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                Text(
                                    "CA ${host.fingerprint.take(16)}… · Keystore encrypted",
                                    style = MaterialTheme.typography.labelSmall,
                                    fontFamily = FontFamily.Monospace,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                            }
                            Row {
                                TextButton(onClick = {
                                    editAddressTarget = host
                                    editAddressValue = host.baseUrl
                                }) { Text("Change URL") }
                                IconButton(onClick = {
                                    profileStore.remove(host.hostId)
                                    onHostsChanged(profileStore.list())
                                    statusMsg = "Removed ${host.label}"
                                }) {
                                    Icon(Icons.Default.Delete, contentDescription = "Forget host")
                                }
                            }
                        }
                        HorizontalDivider()
                    }
                }
            }
        }
    }

    val editing = editAddressTarget
    if (editing != null) {
        AlertDialog(
            onDismissRequest = { editAddressTarget = null },
            title = { Text("Update Host Address") },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text(
                        "The new address must present the same pinned CA (${editing.fingerprint.take(12)}…), matching SAN, and matching hostId.",
                        style = MaterialTheme.typography.bodySmall,
                    )
                    OutlinedTextField(
                        value = editAddressValue,
                        onValueChange = { editAddressValue = it },
                        label = { Text("New HTTPS address") },
                        singleLine = true,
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
                        }.onFailure {
                            editAddressTarget = null
                            errorMsg = it.message ?: "Address verification failed"
                        }
                    }
                }) { Text("Verify & Save") }
            },
            dismissButton = { TextButton(onClick = { editAddressTarget = null }) { Text("Cancel") } },
        )
    }
}
