package com.vaultor.next.ui.screens

import android.content.ClipData
import android.content.ClipboardManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.ServiceConnection
import android.net.Uri
import android.os.IBinder
import android.provider.Settings
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.ContentCopy
import androidx.compose.material.icons.filled.ExpandLess
import androidx.compose.material.icons.filled.ExpandMore
import androidx.compose.material.icons.filled.NotificationsOff
import androidx.compose.material.icons.filled.Devices
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Checkbox
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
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
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.vaultor.next.gateway.WorkspaceDescriptor
import com.vaultor.next.hosting.VaultorHostService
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
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

/**
 * Single authoritative Android Hosting screen ("Share workspaces", SCR-16/17).
 * Uses real VaultorHostService state, explicit per-workspace selection, Keystore CA pinning,
 * mDNS discovery, pairing approval, device revocation, and notification permission guidance.
 */
@Composable
fun VaultorHostScreen(
    localWorkspaces: List<WorkspaceDescriptor>,
    activeWorkspace: WorkspaceDescriptor,
    notificationPermissionGranted: Boolean,
    notificationPermissionRequested: Boolean,
    onRequestNotificationPermission: () -> Unit,
    onBack: () -> Unit,
) {
    BackHandler(onBack = onBack)
    val context = LocalContext.current
    val c = LocalVaultorColors.current
    val scope = rememberCoroutineScope()

    var service by remember { mutableStateOf<VaultorHostService?>(null) }
    var hostStatus by remember { mutableStateOf<JSONObject?>(null) }
    var transitionLabel by remember { mutableStateOf<String?>(null) }
    var qrPayload by remember { mutableStateOf<String?>(null) }
    var pendingRequests by remember { mutableStateOf<List<JSONObject>>(emptyList()) }
    var devices by remember { mutableStateOf<List<JSONObject>>(emptyList()) }
    var statusBanner by remember { mutableStateOf<String?>(null) }
    var showAdvanced by remember { mutableStateOf(false) }
    var confirmStop by remember { mutableStateOf(false) }
    var revokeTarget by remember { mutableStateOf<Pair<String, String>?>(null) }

    var selectedFolders by remember(localWorkspaces, activeWorkspace) {
        val defaultFolder = if (!activeWorkspace.isHosted && activeWorkspace.localFolder.isNotBlank()) {
            activeWorkspace.localFolder
        } else {
            localWorkspaces.firstOrNull()?.localFolder ?: "Personal"
        }
        mutableStateOf(setOf(defaultFolder))
    }

    fun refreshOwnerState(svc: VaultorHostService? = service) {
        if (svc == null) return
        if (svc.currentStatus == null) {
            hostStatus = null
            qrPayload = null
            pendingRequests = emptyList()
            devices = emptyList()
            return
        }
        scope.launch {
            runCatching {
                withContext(Dispatchers.IO) {
                    val pendingArr = svc.ownerCommand("pending").optJSONArray("ok") ?: JSONArray()
                    val devArr = svc.ownerCommand("devices").optJSONArray("ok") ?: JSONArray()
                    Pair(
                        List(pendingArr.length()) { pendingArr.getJSONObject(it) },
                        List(devArr.length()) { devArr.getJSONObject(it) },
                    )
                }
            }.onSuccess { (pList, dList) ->
                pendingRequests = pList
                devices = dList
                hostStatus = svc.currentStatus
                qrPayload = svc.pairingQrPayload()
            }
        }
    }

    DisposableEffect(Unit) {
        val conn = object : ServiceConnection {
            override fun onServiceConnected(name: ComponentName?, binder: IBinder?) {
                val svc = (binder as VaultorHostService.LocalBinder).service()
                service = svc
                hostStatus = svc.currentStatus
                qrPayload = svc.pairingQrPayload()
                refreshOwnerState(svc)
            }

            override fun onServiceDisconnected(name: ComponentName?) {
                service = null
            }
        }
        context.bindService(Intent(context, VaultorHostService::class.java), conn, Context.BIND_AUTO_CREATE)
        onDispose {
            runCatching { context.unbindService(conn) }
        }
    }

    fun copyToClipboard(label: String, text: String) {
        val cm = context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
        cm?.setPrimaryClip(ClipData.newPlainText(label, text))
        statusBanner = "$label copied to clipboard"
    }

    val running = hostStatus != null

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(c.canvas)
            .navigationBarsPadding(),
    ) {
        VaultorDestinationHeader(
            title = "Share workspaces",
            statusLabel = transitionLabel ?: if (running) "Hosting on · ${selectedFolders.size} shared" else "Hosting off",
            statusTone = if (running) StatusTone.Success else StatusTone.Neutral,
            navigationIcon = {
                IconButton(onClick = onBack) {
                    Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Back", tint = c.primaryText)
                }
            },
            actions = {
                if (running) {
                    IconButton(onClick = { refreshOwnerState() }) {
                        Icon(Icons.Default.Refresh, contentDescription = "Refresh requests", tint = c.primaryText)
                    }
                }
            },
        )

        LazyColumn(
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            if (!notificationPermissionGranted) {
                item {
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(12.dp))
                            .background(c.warningContainer)
                            .padding(14.dp),
                        verticalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            Icon(Icons.Default.NotificationsOff, contentDescription = null, tint = c.warning)
                            Text("Hosting notification suppressed", style = MaterialTheme.typography.titleSmall, color = c.primaryText)
                        }
                        Text(
                            "Android requires notification permission to display the persistent hosting status notification. You can still start hosting, or allow notifications so you always see when clients can connect.",
                            style = MaterialTheme.typography.bodySmall,
                            color = c.secondaryText,
                        )
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            OutlinedButton(onClick = {
                                if (!notificationPermissionRequested) {
                                    onRequestNotificationPermission()
                                } else {
                                    runCatching {
                                        val i = Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                                            .putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
                                        context.startActivity(i)
                                    }
                                }
                            }) {
                                Text(if (!notificationPermissionRequested) "Allow notifications" else "Open notification settings")
                            }
                        }
                    }
                }
            }

            item {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(14.dp))
                        .background(c.contentSurface)
                        .border(1.dp, c.divider, RoundedCornerShape(14.dp))
                        .padding(16.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                        Column(Modifier.weight(1f)) {
                            Text(if (running) "Sharing on your local network" else "Local network hosting is off", style = MaterialTheme.typography.titleMedium, color = c.primaryText)
                            Text(
                                "Other paired Vaultor devices can edit selected workspaces while this device stays awake on Wi-Fi.",
                                style = MaterialTheme.typography.bodySmall,
                                color = c.secondaryText,
                            )
                        }
                    }
                    if (!running) {
                        Button(
                            enabled = selectedFolders.isNotEmpty() && service != null && transitionLabel == null,
                            onClick = {
                                val svc = service ?: return@Button
                                transitionLabel = "Starting…"
                                statusBanner = null
                                val intent = Intent(context, VaultorHostService::class.java)
                                context.startForegroundService(intent)
                                val chosenPaths = localWorkspaces
                                    .filter { it.localFolder in selectedFolders }
                                    .map { File(context.filesDir, "workspaces/${it.localFolder}").absolutePath }
                                val primaryPath = chosenPaths.firstOrNull()
                                    ?: File(context.filesDir, "workspaces/Personal").absolutePath
                                scope.launch {
                                    runCatching {
                                        withContext(Dispatchers.IO) {
                                            svc.startHosting(primaryPath, svc.defaultBindAddress(), chosenPaths)
                                        }
                                    }.onSuccess {
                                        hostStatus = it
                                        qrPayload = svc.pairingQrPayload()
                                        refreshOwnerState(svc)
                                        transitionLabel = null
                                    }.onFailure { err ->
                                        transitionLabel = null
                                        statusBanner = err.message ?: "Unable to start hosting"
                                    }
                                }
                            },
                            modifier = Modifier.fillMaxWidth(),
                        ) {
                            Text(transitionLabel ?: "Start hosting (${selectedFolders.size} selected)")
                        }
                    } else {
                        OutlinedButton(
                            onClick = {
                                if (devices.isNotEmpty()) confirmStop = true
                                else {
                                    transitionLabel = "Stopping…"
                                    context.startService(Intent(context, VaultorHostService::class.java).apply {
                                        action = VaultorHostService.ACTION_STOP
                                    })
                                    hostStatus = null
                                    qrPayload = null
                                    pendingRequests = emptyList()
                                    devices = emptyList()
                                    transitionLabel = null
                                }
                            },
                            colors = ButtonDefaults.outlinedButtonColors(contentColor = c.error),
                            modifier = Modifier.fillMaxWidth(),
                        ) {
                            Text("Stop hosting")
                        }
                    }
                }
            }

            if (statusBanner != null) {
                item {
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(10.dp))
                            .background(c.accentContainer)
                            .padding(12.dp),
                    ) {
                        Text(statusBanner!!, style = MaterialTheme.typography.bodySmall, color = c.onAccentContainer)
                    }
                }
            }

            item {
                VaultorSettingsSection(title = "Workspaces available to share") {
                    localWorkspaces.forEachIndexed { idx, ws ->
                        val checked = ws.localFolder in selectedFolders
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clickable(enabled = !running) {
                                    selectedFolders = if (checked && selectedFolders.size > 1) {
                                        selectedFolders - ws.localFolder
                                    } else {
                                        selectedFolders + ws.localFolder
                                    }
                                }
                                .padding(horizontal = 16.dp, vertical = 10.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Checkbox(
                                checked = checked,
                                enabled = !running,
                                onCheckedChange = {
                                    selectedFolders = if (checked && selectedFolders.size > 1) {
                                        selectedFolders - ws.localFolder
                                    } else {
                                        selectedFolders + ws.localFolder
                                    }
                                },
                            )
                            Spacer(Modifier.width(8.dp))
                            Column(Modifier.weight(1f)) {
                                Text(ws.name, style = MaterialTheme.typography.bodyLarge, color = c.primaryText)
                                Text(
                                    if (checked) "Included when hosting starts" else "Kept private on this device",
                                    style = MaterialTheme.typography.bodySmall,
                                    color = c.secondaryText,
                                )
                            }
                        }
                        if (idx < localWorkspaces.lastIndex) HorizontalDivider(color = c.divider, thickness = 0.5.dp)
                    }
                }
            }

            val st = hostStatus
            if (st != null) {
                val advUrl = st.optString("advertisedUrl").ifBlank { "https://${st.getString("address")}" }
                val fp = st.getString("fingerprint")
                item {
                    VaultorSettingsSection(title = "Pairing details") {
                        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                            Text("Share this pairing code with a Vaultor client on the same Wi-Fi network.", style = MaterialTheme.typography.bodySmall, color = c.secondaryText)
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                if (qrPayload != null) {
                                    Button(onClick = { copyToClipboard("Pairing code", qrPayload!!) }) {
                                        Icon(Icons.Default.ContentCopy, null)
                                        Spacer(Modifier.width(6.dp))
                                        Text("Copy pairing code")
                                    }
                                }
                                OutlinedButton(onClick = { copyToClipboard("CA Fingerprint", fp) }) {
                                    Text("Copy fingerprint")
                                }
                            }
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clickable { showAdvanced = !showAdvanced }
                                    .padding(vertical = 4.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.SpaceBetween,
                            ) {
                                Text("Advanced connection details", style = MaterialTheme.typography.labelLarge, color = c.accent)
                                Icon(if (showAdvanced) Icons.Default.ExpandLess else Icons.Default.ExpandMore, null, tint = c.accent)
                            }
                            if (showAdvanced) {
                                Text("Endpoint: $advUrl", style = MaterialTheme.typography.bodySmall, fontFamily = FontFamily.Monospace, color = c.secondaryText)
                                Text("mDNS service: ${VaultorHostService.NSD_TYPE}", style = MaterialTheme.typography.bodySmall, fontFamily = FontFamily.Monospace, color = c.secondaryText)
                                Text("CA SHA-256: $fp", style = MaterialTheme.typography.labelSmall, fontFamily = FontFamily.Monospace, color = c.secondaryText)
                                Text(
                                    "Background hosting note: Android may throttle sockets if battery optimization restricts background sync while locked.",
                                    style = MaterialTheme.typography.labelSmall,
                                    color = c.secondaryText,
                                )
                            }
                        }
                    }
                }

                item {
                    Text("Pending pairing requests (${pendingRequests.size})", style = MaterialTheme.typography.titleMedium, color = c.primaryText)
                }
                if (pendingRequests.isEmpty()) {
                    item {
                        Text(
                            "No devices waiting for approval. Start pairing on your computer and paste the pairing code or enter the host address and fingerprint.",
                            style = MaterialTheme.typography.bodySmall,
                            color = c.secondaryText,
                        )
                    }
                } else {
                    items(pendingRequests, key = { it.getString("id") }) { req ->
                        val pid = req.getString("id")
                        val code = req.optString("code")
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(12.dp))
                                .background(c.contentSurface)
                                .border(1.dp, c.accent, RoundedCornerShape(12.dp))
                                .padding(14.dp),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Column(Modifier.weight(1f)) {
                                Text(req.optString("label", "Vaultor client"), style = MaterialTheme.typography.titleSmall, color = c.primaryText)
                                Text("Code: $code", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold, fontFamily = FontFamily.Monospace, color = c.accent)
                            }
                            Row {
                                Button(onClick = {
                                    scope.launch {
                                        withContext(Dispatchers.IO) { service?.ownerCommand("approve $pid $code") }
                                        refreshOwnerState()
                                    }
                                }) { Text("Approve") }
                                Spacer(Modifier.width(6.dp))
                                TextButton(onClick = {
                                    scope.launch {
                                        withContext(Dispatchers.IO) { service?.ownerCommand("reject $pid $code") }
                                        refreshOwnerState()
                                    }
                                }) { Text("Reject") }
                            }
                        }
                    }
                }

                item {
                    Text("Authorized clients (${devices.size})", style = MaterialTheme.typography.titleMedium, color = c.primaryText)
                }
                if (devices.isEmpty()) {
                    item {
                        VaultorEmptyState(
                            icon = Icons.Default.Devices,
                            title = "No connected clients yet",
                            message = "Once you approve a device with a matching 6-digit code, it appears here with individual revoke controls.",
                        )
                    }
                } else {
                    items(devices, key = { it.getString("id") }) { dev ->
                        val devId = dev.getString("id")
                        val devName = dev.optString("name", devId.take(8))
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(12.dp))
                                .background(c.contentSurface)
                                .padding(14.dp),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Column(Modifier.weight(1f)) {
                                Text(devName, style = MaterialTheme.typography.titleSmall, color = c.primaryText)
                                VaultorStatusBadge(
                                    label = if (dev.optBoolean("granted", true)) "Authorized" else "Revoked",
                                    tone = if (dev.optBoolean("granted", true)) StatusTone.Success else StatusTone.Neutral,
                                )
                            }
                            TextButton(onClick = { revokeTarget = devId to devName }) {
                                Text("Revoke", color = c.error)
                            }
                        }
                    }
                }
            }
        }
    }

    if (confirmStop) {
        VaultorConfirmationDialog(
            title = "Stop hosting?",
            message = "Connected clients will no longer be able to read or save edits to shared workspaces until you start hosting again.",
            confirmLabel = "Stop hosting",
            destructive = true,
            onConfirm = {
                confirmStop = false
                context.startService(Intent(context, VaultorHostService::class.java).apply {
                    action = VaultorHostService.ACTION_STOP
                })
                hostStatus = null
                qrPayload = null
                pendingRequests = emptyList()
                devices = emptyList()
            },
            onDismiss = { confirmStop = false },
        )
    }

    val rev = revokeTarget
    if (rev != null) {
        VaultorConfirmationDialog(
            title = "Revoke ${rev.second}?",
            message = "This immediately invalidates ${rev.second}'s bearer credential across all shared workspaces.",
            confirmLabel = "Revoke access",
            destructive = true,
            onConfirm = {
                revokeTarget = null
                scope.launch {
                    withContext(Dispatchers.IO) { service?.ownerCommand("revoke ${rev.first}") }
                    refreshOwnerState()
                }
            },
            onDismiss = { revokeTarget = null },
        )
    }
}
