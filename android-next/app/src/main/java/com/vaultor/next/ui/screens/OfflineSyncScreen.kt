package com.vaultor.next.ui.screens

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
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
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.ChevronRight
import androidx.compose.material.icons.filled.CloudDone
import androidx.compose.material.icons.filled.Save
import androidx.compose.material.icons.filled.Sync
import androidx.compose.material.icons.filled.Warning
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.key
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.vaultor.next.gateway.DraftSummary
import com.vaultor.next.gateway.HostProfileStore
import com.vaultor.next.gateway.HostedWorkspaceGateway
import com.vaultor.next.gateway.WorkspaceDescriptor
import com.vaultor.next.gateway.SaveOutcome
import com.vaultor.next.offline.OfflineSyncStore
import com.vaultor.next.offline.PendingSyncOp
import com.vaultor.next.ui.components.StatusTone
import com.vaultor.next.ui.components.VaultorConfirmationDialog
import com.vaultor.next.ui.components.VaultorDestinationHeader
import com.vaultor.next.ui.components.VaultorEmptyState
import com.vaultor.next.ui.components.VaultorSettingsSection
import com.vaultor.next.ui.components.VaultorStatusBadge
import com.vaultor.next.ui.components.formatVaultorRelativeTime
import com.vaultor.next.ui.theme.LocalVaultorColors
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.time.Instant
import java.util.UUID

/**
 * Sync & recovery destination (SCR-15 / UI-R4):
 * - Human status summary ("N changes saved on this device" vs "All changes synced").
 * - Separates Conflicts, Queued offline writes, and Protected recovery drafts.
 * - Opens dedicated ConflictReviewScreen instead of inline pink button rows.
 */
@Composable
fun OfflineSyncScreen(
    hostedGateway: HostedWorkspaceGateway,
    profileStore: HostProfileStore,
    offlineStore: OfflineSyncStore,
    drafts: List<DraftSummary>,
    onReviewConflict: (PendingSyncOp) -> Unit,
    onOpenDraftNote: (String) -> Unit,
    onSyncedNote: (String) -> Unit,
    onBack: () -> Unit,
) {
    BackHandler(onBack = onBack)
    val c = LocalVaultorColors.current
    val scope = rememberCoroutineScope()
    var pendingOps by remember { mutableStateOf(offlineStore.listPending()) }
    var busy by remember { mutableStateOf(false) }
    var statusText by remember { mutableStateOf<String?>(null) }
    var discardTarget by remember { mutableStateOf<PendingSyncOp?>(null) }

    fun refresh() {
        pendingOps = offlineStore.listPending()
    }

    val conflicts = pendingOps.filter { it.status != PendingSyncOp.STATUS_PENDING }
    val waiting = pendingOps.filter { it.status == PendingSyncOp.STATUS_PENDING }
    val hostsById = profileStore.list().associateBy { it.hostId }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(c.canvas)
            .navigationBarsPadding(),
    ) {
        VaultorDestinationHeader(
            title = "Sync & recovery",
            statusLabel = when {
                conflicts.isNotEmpty() -> "${conflicts.size} conflict${if (conflicts.size == 1) "" else "s"} to review"
                waiting.isNotEmpty() -> "${waiting.size} waiting to sync"
                else -> "All changes synced"
            },
            statusTone = when {
                conflicts.isNotEmpty() -> StatusTone.Error
                waiting.isNotEmpty() -> StatusTone.Warning
                else -> StatusTone.Success
            },
            navigationIcon = {
                IconButton(onClick = onBack) {
                    Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Back", tint = c.primaryText)
                }
            },
            actions = {
                if (waiting.isNotEmpty()) {
                    OutlinedButton(
                        enabled = !busy,
                        onClick = {
                            busy = true
                            statusText = null
                            scope.launch {
                                runCatching {
                                    withContext(Dispatchers.IO) { hostedGateway.syncPendingOperationsDetailed(profileStore) }
                                }.onSuccess { rep ->
                                    refresh()
                                    val msg = if (rep.firstFailureMessage != null && rep.synced == 0 && rep.conflicts == 0) {
                                        rep.firstFailureMessage
                                    } else {
                                        "Sync complete: ${rep.synced} synced, ${rep.conflicts} conflict${if (rep.conflicts == 1) "" else "s"}." +
                                            (rep.firstFailureMessage?.let { " ($it)" } ?: "")
                                    }
                                    statusText = msg
                                    onSyncedNote(msg)
                                }.onFailure { err ->
                                    refresh()
                                    statusText = err.message ?: "Host still unreachable — changes remain safely on device."
                                }
                                busy = false
                            }
                        },
                    ) {
                        Icon(Icons.Default.Sync, contentDescription = null)
                        Spacer(Modifier.width(4.dp))
                        Text(if (busy) "Syncing…" else "Sync now")
                    }
                }
            },
        )

        LazyColumn(
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            if (statusText != null) {
                item {
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(10.dp))
                            .background(c.accentContainer)
                            .padding(12.dp),
                    ) {
                        Text(statusText!!, style = MaterialTheme.typography.bodySmall, color = c.onAccentContainer)
                    }
                }
            }

            if (conflicts.isNotEmpty()) {
                item {
                    VaultorSettingsSection(title = "Needs review (${conflicts.size})") {
                        conflicts.forEachIndexed { idx, op ->
                            val hostLabel = hostsById[op.hostId]?.label ?: "Remote host"
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clickable { onReviewConflict(op) }
                                    .padding(16.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Icon(Icons.Default.Warning, contentDescription = null, tint = c.error)
                                Spacer(Modifier.width(12.dp))
                                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                                    Text(op.title.ifBlank { "Untitled" }, style = MaterialTheme.typography.titleMedium, color = c.primaryText)
                                    Text(
                                        "$hostLabel · Edited ${formatVaultorRelativeTime(Instant.ofEpochMilli(op.updatedAtMs).toString())}",
                                        style = MaterialTheme.typography.bodySmall,
                                        color = c.secondaryText,
                                    )
                                    Text(
                                        if (op.status == PendingSyncOp.STATUS_CONFLICT_DRAFT) "Host has an active protected draft"
                                        else "Changed on host while offline — compare & resolve",
                                        style = MaterialTheme.typography.bodySmall,
                                        color = c.error,
                                    )
                                }
                                Icon(Icons.Default.ChevronRight, contentDescription = null, tint = c.secondaryText)
                            }
                            if (idx < conflicts.lastIndex) HorizontalDivider(color = c.divider, thickness = 0.5.dp)
                        }
                    }
                }
            }

            if (waiting.isNotEmpty()) {
                item {
                    VaultorSettingsSection(title = "Saved on device · waiting to sync (${waiting.size})") {
                        waiting.forEachIndexed { idx, op ->
                            val hostLabel = hostsById[op.hostId]?.label ?: "Remote host"
                            Column(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(16.dp),
                                verticalArrangement = Arrangement.spacedBy(6.dp),
                            ) {
                                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                                    Text(op.title.ifBlank { "Untitled" }, style = MaterialTheme.typography.titleMedium, color = c.primaryText, modifier = Modifier.weight(1f))
                                    VaultorStatusBadge(label = "Waiting", tone = StatusTone.Warning)
                                }
                                Text(
                                    "$hostLabel · ${formatVaultorRelativeTime(Instant.ofEpochMilli(op.updatedAtMs).toString())}",
                                    style = MaterialTheme.typography.bodySmall,
                                    color = c.secondaryText,
                                )
                                Text(
                                    extractPlainTextPreview(op.content),
                                    style = MaterialTheme.typography.bodySmall,
                                    color = c.secondaryText,
                                )
                                Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                                    TextButton(onClick = { discardTarget = op }) {
                                        Text("Discard queued edit", color = c.error)
                                    }
                                }
                            }
                            if (idx < waiting.lastIndex) HorizontalDivider(color = c.divider, thickness = 0.5.dp)
                        }
                    }
                }
            }

            if (drafts.isNotEmpty()) {
                item {
                    VaultorSettingsSection(title = "Protected drafts in active workspace (${drafts.size})") {
                        drafts.forEachIndexed { idx, draft ->
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clickable { onOpenDraftNote(draft.id) }
                                    .padding(16.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Icon(Icons.Default.Save, contentDescription = null, tint = c.accent)
                                Spacer(Modifier.width(12.dp))
                                Column(Modifier.weight(1f)) {
                                    Text(draft.title.ifBlank { "Untitled" }, style = MaterialTheme.typography.titleMedium, color = c.primaryText)
                                    Text("Unsaved local edits preserved on device", style = MaterialTheme.typography.bodySmall, color = c.secondaryText)
                                }
                                Icon(Icons.Default.ChevronRight, contentDescription = null, tint = c.secondaryText)
                            }
                            if (idx < drafts.lastIndex) HorizontalDivider(color = c.divider, thickness = 0.5.dp)
                        }
                    }
                }
            }

            if (pendingOps.isEmpty() && drafts.isEmpty()) {
                item {
                    VaultorEmptyState(
                        icon = Icons.Default.CloudDone,
                        title = "All changes synced",
                        message = "Local edits are stored safely on this device and any pending remote updates have already finished syncing.",
                    )
                }
            }
        }
    }

    val discarding = discardTarget
    if (discarding != null) {
        VaultorConfirmationDialog(
            title = "Discard queued edit?",
            message = "This removes only your unsent offline copy of \"${discarding.title}\". The version currently stored on the host will be kept.",
            confirmLabel = "Discard queued copy",
            destructive = true,
            onConfirm = {
                offlineStore.removeOp(discarding.operationId)
                discardTarget = null
                refresh()
                statusText = "Discarded queued copy of ${discarding.title}."
            },
            onDismiss = { discardTarget = null },
        )
    }
}

/**
 * Dedicated side-by-side / selectable conflict comparison route (§6.10).
 * Defaults to the non-destructive "Save mine as a copy" choice.
 */
@Composable
fun ConflictReviewScreen(
    op: PendingSyncOp,
    hostLabel: String,
    hostedGateway: HostedWorkspaceGateway,
    profileStore: HostProfileStore,
    offlineStore: OfflineSyncStore,
    onResolved: (String) -> Unit,
    onBack: () -> Unit,
) {
    BackHandler(onBack = onBack)
    val c = LocalVaultorColors.current
    val scope = rememberCoroutineScope()
    var busy by remember { mutableStateOf(false) }
    var errorMsg by remember { mutableStateOf<String?>(null) }
    var showKeepHostConfirm by remember { mutableStateOf(false) }
    var showReplaceConfirm by remember { mutableStateOf(false) }
    var showTechnical by remember { mutableStateOf(false) }

    var viewingHost by remember(op.operationId) { mutableStateOf(false) }
    val mineText = remember(op.content) { extractFullReadableText(op.content) }
    val hostText = remember(op.conflictContent) {
        op.conflictContent?.let(::extractFullReadableText) ?: "The host version is unavailable for comparison."
    }
    val mineScroll = key(op.operationId, "mine") { rememberScrollState() }
    val hostScroll = key(op.operationId, "host") { rememberScrollState() }
    val wideScroll = key(op.operationId, "side-by-side") { rememberScrollState() }

    val canOverwrite = op.status == PendingSyncOp.STATUS_CONFLICT_REVISION && op.conflictRevision != null

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(c.canvas)
            .navigationBarsPadding(),
    ) {
        VaultorDestinationHeader(
            title = "Compare conflict",
            workspaceName = "${op.title.ifBlank { "Untitled" }} · $hostLabel",
            statusLabel = "Needs review",
            statusTone = StatusTone.Error,
            navigationIcon = {
                IconButton(onClick = onBack) {
                    Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Back", tint = c.primaryText)
                }
            },
            actions = {
                TextButton(onClick = { showTechnical = !showTechnical }) {
                    Text(if (showTechnical) "Hide details" else "Details")
                }
            },
        )

        BoxWithConstraints(
            modifier = Modifier
                .weight(1f)
                .fillMaxWidth(),
        ) {
            val sideBySide = maxWidth >= 840.dp
            Column(Modifier.fillMaxSize().padding(horizontal = 16.dp)) {
                if (!sideBySide) {
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        FilterChip(
                            selected = !viewingHost,
                            onClick = { viewingHost = false },
                            label = { Text("Your edits") },
                            modifier = Modifier.weight(1f),
                        )
                        FilterChip(
                            selected = viewingHost,
                            onClick = { viewingHost = true },
                            label = { Text("Host version") },
                            modifier = Modifier.weight(1f),
                        )
                    }
                }
                val scroll = when {
                    sideBySide -> wideScroll
                    viewingHost -> hostScroll
                    else -> mineScroll
                }
                Column(
                    modifier = Modifier.weight(1f).fillMaxWidth().verticalScroll(scroll).padding(vertical = 12.dp),
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    if (errorMsg != null) {
                        Box(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(10.dp))
                                .background(c.errorContainer)
                                .padding(12.dp),
                        ) {
                            Text(errorMsg!!, style = MaterialTheme.typography.bodySmall, color = c.error)
                        }
                    }
                    if (showTechnical) {
                        Text(
                            "Base rev ${op.baseRevision} · Host rev ${op.conflictRevision ?: "protected draft"} · Edited ${formatVaultorRelativeTime(Instant.ofEpochMilli(op.updatedAtMs).toString())}",
                            style = MaterialTheme.typography.labelSmall,
                            color = c.secondaryText,
                        )
                    }

                    if (sideBySide) {
                        Row(horizontalArrangement = Arrangement.spacedBy(12.dp), modifier = Modifier.fillMaxWidth()) {
                            ConflictVersionCard(
                                heading = "Your changes (on this device)",
                                title = op.title,
                                body = mineText,
                                accentBorder = c.accent,
                                modifier = Modifier.weight(1f),
                            )
                            ConflictVersionCard(
                                heading = "Host version ($hostLabel)",
                                title = op.conflictTitle ?: op.title,
                                body = hostText,
                                accentBorder = c.warning,
                                modifier = Modifier.weight(1f),
                            )
                        }
                    } else if (viewingHost) {
                        ConflictVersionCard(
                            heading = "Host version ($hostLabel)",
                            title = op.conflictTitle ?: op.title,
                            body = hostText,
                            accentBorder = c.warning,
                            modifier = Modifier.fillMaxWidth(),
                        )
                    } else {
                        ConflictVersionCard(
                            heading = "Your changes (on this device)",
                            title = op.title,
                            body = mineText,
                            accentBorder = c.accent,
                            modifier = Modifier.fillMaxWidth(),
                        )
                    }
                }
            }
        }

        HorizontalDivider(color = c.divider)
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .background(c.contentSurface)
                .padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Button(
                enabled = !busy,
                onClick = {
                    busy = true
                    errorMsg = null
                    scope.launch {
                        runCatching {
                            withContext(Dispatchers.IO) {
                                val p = profileStore.list().firstOrNull { it.hostId == op.hostId }
                                    ?: error("Host profile missing — reconnect $hostLabel first")
                                val copyGateway = HostedWorkspaceGateway()
                                try {
                                    copyGateway.attachProfile(p)
                                    copyGateway.openWorkspace(
                                        WorkspaceDescriptor(
                                            id = "hosted:${p.hostId}:${op.workspaceId}",
                                            name = p.label,
                                            isHosted = true,
                                            hostId = p.hostId,
                                            hostUrl = p.baseUrl,
                                            hostFingerprint = p.fingerprint,
                                        ),
                                    )
                                    // Different receipt IDs keep create and save independently replayable.
                                    val createId = UUID.nameUUIDFromBytes("conflict-copy:create:${op.operationId}".toByteArray()).toString()
                                    val saveId = UUID.nameUUIDFromBytes("conflict-copy:save:${op.operationId}".toByteArray()).toString()
                                    val copy = copyGateway.createNote("${op.title} (Offline Copy)", null, createId)
                                    val saved = copyGateway.saveNote(
                                        copy.id,
                                        copy.revision,
                                        UUID.randomUUID().toString(),
                                        1L,
                                        saveId,
                                        copy.title,
                                        op.content,
                                    )
                                    check(saved is SaveOutcome.Saved) {
                                        "Could not save your edits to the host copy. Your edits are still on this device."
                                    }
                                } finally {
                                    copyGateway.close()
                                }
                                offlineStore.removeOp(op.operationId)
                            }
                        }.onSuccess {
                            onResolved("Saved your edits as \"${op.title} (Offline Copy)\" and kept the host version untouched.")
                        }.onFailure { err ->
                            errorMsg = err.message ?: "Unable to save copy to host"
                        }
                        busy = false
                    }
                },
                modifier = Modifier.fillMaxWidth(),
            ) {
                Text(if (busy) "Working…" else "Save a copy on the host")
            }

            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedButton(
                    enabled = !busy,
                    onClick = { showKeepHostConfirm = true },
                    modifier = Modifier.weight(1f),
                ) {
                    Text("Keep host version")
                }
                if (canOverwrite) {
                    OutlinedButton(
                        enabled = !busy,
                        onClick = { showReplaceConfirm = true },
                        colors = ButtonDefaults.outlinedButtonColors(contentColor = c.error),
                        modifier = Modifier.weight(1f),
                    ) {
                        Text("Replace host version")
                    }
                }
            }
        }
    }

    if (showKeepHostConfirm) {
        VaultorConfirmationDialog(
            title = "Keep host version?",
            message = "This permanently discards your offline edits to \"${op.title}\" on this device.",
            confirmLabel = "Keep host version",
            destructive = true,
            onConfirm = {
                offlineStore.removeOp(op.operationId)
                showKeepHostConfirm = false
                onResolved("Kept the host version of \"${op.title}\".")
            },
            onDismiss = { showKeepHostConfirm = false },
        )
    }

    if (showReplaceConfirm && op.conflictRevision != null) {
        VaultorConfirmationDialog(
            title = "Replace host version?",
            message = "This replaces \"${op.conflictTitle ?: op.title}\" on $hostLabel with your offline copy. Any newer edits on the host since you went offline will be overwritten.",
            confirmLabel = "Replace host version",
            destructive = true,
            onConfirm = {
                showReplaceConfirm = false
                busy = true
                scope.launch {
                    runCatching {
                        withContext(Dispatchers.IO) {
                            offlineStore.prepareOverwriteRetry(op.operationId, op.conflictRevision)
                            hostedGateway.syncPendingOperations(profileStore)
                        }
                    }.onSuccess { (synced, conflictCount) ->
                        if (conflictCount == 0 && synced > 0) {
                            onResolved("Replaced host version with your offline edits.")
                        } else {
                            errorMsg = "The host changed again while resolving. Refresh and compare again."
                        }
                    }.onFailure { err ->
                        errorMsg = err.message ?: "Replace failed"
                    }
                    busy = false
                }
            },
            onDismiss = { showReplaceConfirm = false },
        )
    }
}

@Composable
private fun ConflictVersionCard(
    heading: String,
    title: String,
    body: String,
    accentBorder: Color,
    modifier: Modifier = Modifier,
) {
    val c = LocalVaultorColors.current
    Column(
        modifier = modifier
            .clip(RoundedCornerShape(12.dp))
            .background(c.contentSurface)
            .border(1.dp, accentBorder.copy(alpha = 0.7f), RoundedCornerShape(12.dp))
            .padding(14.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Text(heading, style = MaterialTheme.typography.labelLarge, color = accentBorder, fontWeight = FontWeight.SemiBold)
        Text(title, style = MaterialTheme.typography.titleMedium, color = c.primaryText)
        HorizontalDivider(color = c.divider, thickness = 0.5.dp)
        Text(body, style = MaterialTheme.typography.bodyMedium, color = c.primaryText)
    }
}

private fun extractPlainTextPreview(doc: JSONObject): String =
    extractFullReadableText(doc).take(160)

private fun extractFullReadableText(doc: JSONObject): String {
    val sb = StringBuilder()
    fun walk(node: JSONObject) {
        when (node.optString("type")) {
            "text" -> sb.append(node.optString("text"))
            "paragraph", "heading", "blockquote" -> {
                val arr = node.optJSONArray("content")
                if (arr != null) for (i in 0 until arr.length()) walk(arr.getJSONObject(i))
                sb.append("\n")
            }
            else -> {
                val arr = node.optJSONArray("content")
                if (arr != null) for (i in 0 until arr.length()) walk(arr.getJSONObject(i))
            }
        }
    }
    walk(doc)
    return sb.toString().trim().ifEmpty { "(Empty note)" }
}
