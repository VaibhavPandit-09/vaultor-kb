package com.vaultor.next.ui

import android.content.ClipData
import android.content.ClipboardManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.ServiceConnection
import android.os.IBinder
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.ContentCopy
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.dp
import com.vaultor.next.gateway.WorkspaceDescriptor
import com.vaultor.next.hosting.VaultorHostService
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

/**
 * Dedicated Android Workspace Hosting management screen:
 * Controls foreground hosting lifecycle (off by default), displays LAN endpoint + Pairing QR,
 * approves/rejects connecting desktop/mobile clients, and manages device revocations.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun VaultorHostScreen(
    localWorkspaces: List<WorkspaceDescriptor>,
    activeWorkspace: WorkspaceDescriptor,
    onBack: () -> Unit,
) {
    BackHandler(onBack = onBack)
    val context = LocalContext.current
    val scope = rememberCoroutineScope()

    var service by remember { mutableStateOf<VaultorHostService?>(null) }
    var hostStatus by remember { mutableStateOf<JSONObject?>(null) }
    var qrPayload by remember { mutableStateOf<String?>(null) }
    var pendingRequests by remember { mutableStateOf<List<JSONObject>>(emptyList()) }
    var devices by remember { mutableStateOf<List<JSONObject>>(emptyList()) }
    var statusBanner by remember { mutableStateOf<String?>(null) }

    DisposableEffect(Unit) {
        val conn = object : ServiceConnection {
            override fun onServiceConnected(name: ComponentName?, binder: IBinder?) {
                val svc = (binder as VaultorHostService.LocalBinder).service()
                service = svc
                hostStatus = svc.currentStatus
                qrPayload = svc.pairingQrPayload()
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

    fun refreshOwnerState() {
        val svc = service ?: return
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

    fun copyToClipboard(label: String, text: String) {
        val cm = context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
        cm?.setPrimaryClip(ClipData.newPlainText(label, text))
        statusBanner = "$label copied to clipboard"
    }

    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text("Android Workspace Host") },
                navigationIcon = {
                    IconButton(onClick = onBack) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Back")
                    }
                },
            )
        },
    ) { padding ->
        LazyColumn(
            modifier = Modifier.fillMaxSize().padding(padding),
            contentPadding = PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            item {
                val running = hostStatus != null
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text(if (running) "Hosting Active (Keystore CA)" else "Hosting Stopped", style = MaterialTheme.typography.titleMedium)
                        Text(
                            "Foreground DataSync service · CA key sealed in Android Keystore · mDNS _vaultor._tcp",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                    Switch(
                        checked = running,
                        onCheckedChange = { enable ->
                            val intent = Intent(context, VaultorHostService::class.java)
                            if (enable) {
                                context.startForegroundService(intent)
                                val svc = service ?: return@Switch
                                val rootPath = activeWorkspace.localFolder.let { folder ->
                                    if (folder.isNotBlank()) File(context.filesDir, "workspaces/$folder").absolutePath
                                    else File(context.filesDir, "workspaces/Personal").absolutePath
                                }
                                val extras = localWorkspaces.map { File(context.filesDir, "workspaces/${it.localFolder}").absolutePath }
                                scope.launch {
                                    runCatching {
                                        withContext(Dispatchers.IO) { svc.startHosting(rootPath, "0.0.0.0:0", extras) }
                                    }.onSuccess {
                                        hostStatus = it
                                        qrPayload = svc.pairingQrPayload()
                                        refreshOwnerState()
                                    }.onFailure { statusBanner = it.message }
                                }
                            } else {
                                context.startService(intent.apply { action = VaultorHostService.ACTION_STOP })
                                hostStatus = null
                                qrPayload = null
                                pendingRequests = emptyList()
                                devices = emptyList()
                            }
                        },
                    )
                }
                HorizontalDivider(Modifier.padding(top = 8.dp))
            }

            val st = hostStatus
            if (st != null) {
                item {
                    val advUrl = st.optString("advertisedUrl").ifBlank { "https://${st.getString("address")}" }
                    val fp = st.getString("fingerprint")
                    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        Text("Address: $advUrl", style = MaterialTheme.typography.bodyMedium)
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.SpaceBetween, modifier = Modifier.fillMaxWidth()) {
                            Text(
                                "Fingerprint: ${fp.take(24)}…",
                                style = MaterialTheme.typography.bodySmall,
                                fontFamily = FontFamily.Monospace,
                                modifier = Modifier.weight(1f),
                            )
                            TextButton(onClick = { copyToClipboard("CA Fingerprint", fp) }) {
                                Icon(Icons.Default.ContentCopy, null, Modifier.size(16.dp))
                                Spacer(Modifier.width(4.dp))
                                Text("Copy FP")
                            }
                        }
                        if (qrPayload != null) {
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                OutlinedButton(onClick = { copyToClipboard("Pairing QR", qrPayload!!) }) {
                                    Text("Copy Pairing QR")
                                }
                                OutlinedButton(onClick = { refreshOwnerState() }) {
                                    Text("Refresh Requests")
                                }
                            }
                        }
                    }
                    HorizontalDivider(Modifier.padding(top = 8.dp))
                }
            }

            if (statusBanner != null) {
                item {
                    Text(statusBanner!!, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.primary)
                }
            }

            item {
                Text("Pending Pairing Requests (${pendingRequests.size})", style = MaterialTheme.typography.titleMedium)
            }
            items(pendingRequests, key = { it.getString("id") }) { req ->
                val pid = req.getString("id")
                val code = req.optString("code")
                Surface(color = MaterialTheme.colorScheme.surfaceContainerHigh, shape = MaterialTheme.shapes.small, modifier = Modifier.fillMaxWidth()) {
                    Row(Modifier.padding(12.dp), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                        Column(Modifier.weight(1f)) {
                            Text(req.optString("label", "Desktop Client"), style = MaterialTheme.typography.titleSmall)
                            Text("Verify code: $code", style = MaterialTheme.typography.bodyMedium)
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
                Text("Authorized Clients (${devices.size})", style = MaterialTheme.typography.titleMedium)
            }
            items(devices, key = { it.getString("id") }) { dev ->
                val devId = dev.getString("id")
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text(dev.optString("name", devId.take(8)), style = MaterialTheme.typography.titleSmall)
                        Text(if (dev.optBoolean("granted", true)) "Authorized" else "Restricted", style = MaterialTheme.typography.bodySmall)
                    }
                    TextButton(onClick = {
                        scope.launch {
                            withContext(Dispatchers.IO) { service?.ownerCommand("revoke $devId") }
                            refreshOwnerState()
                        }
                    }) { Text("Revoke", color = MaterialTheme.colorScheme.error) }
                }
                HorizontalDivider()
            }
        }
    }
}
