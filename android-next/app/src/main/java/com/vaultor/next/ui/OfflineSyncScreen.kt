package com.vaultor.next.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.CloudDone
import androidx.compose.material.icons.filled.Sync
import androidx.compose.material.icons.filled.Warning
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.vaultor.next.gateway.*
import com.vaultor.next.offline.OfflineSyncStore
import com.vaultor.next.offline.PendingSyncOp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject

/**
 * Dedicated screen for managing Keystore-encrypted offline pending operations,
 * replaying idempotent edits on reconnect, and resolving revision or protected-draft conflicts.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun OfflineSyncScreen(
    hostedGateway: HostedWorkspaceGateway,
    profileStore: HostProfileStore,
    offlineStore: OfflineSyncStore,
    onBack: () -> Unit,
    onSyncedNote: () -> Unit,
) {
    BackHandler(onBack = onBack)
    val scope = rememberCoroutineScope()
    var pendingOps by remember { mutableStateOf(offlineStore.listPending()) }
    var busy by remember { mutableStateOf(false) }
    var statusText by remember { mutableStateOf<String?>(null) }

    fun refresh() {
        pendingOps = offlineStore.listPending()
    }

    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text("Offline Queue & Sync (${pendingOps.size})") },
                navigationIcon = {
                    IconButton(onClick = onBack) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Back")
                    }
                },
                actions = {
                    Button(
                        enabled = !busy && pendingOps.any { it.status == PendingSyncOp.STATUS_PENDING },
                        onClick = {
                            busy = true
                            statusText = null
                            scope.launch {
                                runCatching {
                                    withContext(Dispatchers.IO) { hostedGateway.syncPendingOperations(profileStore) }
                                }.onSuccess { (synced, conflicts) ->
                                    refresh()
                                    statusText = "Sync pass complete: $synced synced, $conflicts conflicts"
                                    onSyncedNote()
                                }.onFailure { err ->
                                    refresh()
                                    statusText = err.message ?: "Sync failed"
                                }
                                busy = false
                            }
                        },
                        modifier = Modifier.padding(end = 8.dp),
                    ) {
                        Icon(Icons.Default.Sync, contentDescription = null, Modifier.size(16.dp))
                        Spacer(Modifier.width(4.dp))
                        Text(if (busy) "Syncing..." else "Sync Now")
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
            if (statusText != null) {
                item {
                    Text(statusText!!, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.primary)
                }
            }
            if (pendingOps.isEmpty()) {
                item {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Icon(Icons.Default.CloudDone, contentDescription = null, tint = MaterialTheme.colorScheme.primary)
                        Text("All hosted edits are synced. Offline queue is empty.")
                    }
                }
            } else {
                items(pendingOps, key = { it.operationId }) { op ->
                    val isConflict = op.status != PendingSyncOp.STATUS_PENDING
                    Surface(
                        color = if (isConflict) MaterialTheme.colorScheme.errorContainer else MaterialTheme.colorScheme.surfaceContainerHigh,
                        shape = MaterialTheme.shapes.medium,
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                if (isConflict) {
                                    Icon(Icons.Default.Warning, contentDescription = null, tint = MaterialTheme.colorScheme.error)
                                }
                                Text(op.title, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold)
                            }
                            Text(
                                "Base rev ${op.baseRevision} · Op ${op.operationId.take(8)}… · Keystore encrypted",
                                style = MaterialTheme.typography.labelSmall,
                            )
                            if (op.errorMessage != null) {
                                Text(op.errorMessage, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
                            }
                            Text(
                                "Local preview: ${extractPlainPreview(op.content)}",
                                style = MaterialTheme.typography.bodySmall,
                            )
                            if (op.conflictContent != null) {
                                HorizontalDivider()
                                Text(
                                    "Host (${op.conflictTitle ?: op.title}, rev ${op.conflictRevision ?: "?"}): ${extractPlainPreview(op.conflictContent)}",
                                    style = MaterialTheme.typography.bodySmall,
                                )
                            }
                            if (isConflict) {
                                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                    if (op.status == PendingSyncOp.STATUS_CONFLICT_REVISION && op.conflictRevision != null) {
                                        Button(
                                            enabled = !busy,
                                            onClick = {
                                                busy = true
                                                scope.launch {
                                                    runCatching {
                                                        withContext(Dispatchers.IO) {
                                                            offlineStore.prepareOverwriteRetry(op.operationId, op.conflictRevision)
                                                            hostedGateway.syncPendingOperations(profileStore)
                                                        }
                                                    }.onSuccess { (s, c) ->
                                                        refresh()
                                                        statusText = "Resolved overwrite ($s synced, $c conflicts)"
                                                        onSyncedNote()
                                                    }.onFailure { statusText = it.message }
                                                    busy = false
                                                }
                                            },
                                        ) { Text("Overwrite Host") }
                                    }
                                    OutlinedButton(
                                        enabled = !busy,
                                        onClick = {
                                            busy = true
                                            scope.launch {
                                                runCatching {
                                                    withContext(Dispatchers.IO) {
                                                        val p = profileStore.list().firstOrNull { it.hostId == op.hostId }
                                                            ?: error("Host profile missing")
                                                        hostedGateway.attachProfile(p)
                                                        hostedGateway.openWorkspace(
                                                            WorkspaceDescriptor(
                                                                id = "hosted:${p.hostId}:${op.workspaceId}",
                                                                name = p.label,
                                                                isHosted = true,
                                                                hostId = p.hostId,
                                                                hostUrl = p.baseUrl,
                                                                hostFingerprint = p.fingerprint,
                                                            ),
                                                        )
                                                        val copy = hostedGateway.createNote("${op.title} (Offline Copy)", null)
                                                        hostedGateway.saveNote(
                                                            copy.id,
                                                            copy.revision,
                                                            java.util.UUID.randomUUID().toString(),
                                                            1L,
                                                            java.util.UUID.randomUUID().toString(),
                                                            copy.title,
                                                            op.content,
                                                        )
                                                        offlineStore.removeOp(op.operationId)
                                                    }
                                                }.onSuccess {
                                                    refresh()
                                                    statusText = "Saved offline copy to host & cleared conflict"
                                                    onSyncedNote()
                                                }.onFailure { statusText = it.message }
                                                busy = false
                                            }
                                        },
                                    ) { Text("Save as Copy") }
                                    TextButton(
                                        onClick = {
                                            offlineStore.removeOp(op.operationId)
                                            refresh()
                                            statusText = "Discarded offline pending edit"
                                        },
                                    ) { Text("Keep Host") }
                                }
                            } else {
                                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                    TextButton(
                                        onClick = {
                                            offlineStore.removeOp(op.operationId)
                                            refresh()
                                        },
                                    ) { Text("Discard Queued Edit") }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

private fun extractPlainPreview(doc: JSONObject): String {
    val sb = StringBuilder()
    fun walk(node: JSONObject) {
        if (sb.length >= 180) return
        if (node.optString("type") == "text") {
            sb.append(node.optString("text"))
            return
        }
        val arr = node.optJSONArray("content") ?: return
        for (i in 0 until arr.length()) {
            walk(arr.getJSONObject(i))
            if (sb.isNotEmpty() && sb.last() != ' ') sb.append(' ')
        }
    }
    walk(doc)
    return sb.toString().trim().ifEmpty { "(Empty document)" }.take(180)
}
