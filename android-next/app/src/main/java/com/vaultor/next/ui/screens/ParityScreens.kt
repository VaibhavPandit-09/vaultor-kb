package com.vaultor.next.ui.screens

import android.net.Uri
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Backup
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.CloudOff
import androidx.compose.material.icons.filled.DeleteOutline
import androidx.compose.material.icons.filled.Description
import androidx.compose.material.icons.filled.Download
import androidx.compose.material.icons.filled.FolderOpen
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material.icons.filled.Save
import androidx.compose.material.icons.filled.UploadFile
import androidx.compose.material3.Button
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Switch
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
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.vaultor.next.BuildConfig
import com.vaultor.next.gateway.WorkspaceDescriptor
import com.vaultor.next.gateway.WorkspaceGateway
import com.vaultor.next.gateway.WritingDataSnapshot
import com.vaultor.next.linked.SafProbe
import com.vaultor.next.storage.ActivityEntry
import com.vaultor.next.storage.ActivityStatus
import com.vaultor.next.storage.LinkedMarkdownSource
import com.vaultor.next.storage.LinkedMarkdownStore
import com.vaultor.next.storage.MarkdownCodec
import com.vaultor.next.storage.SafTextHelper
import com.vaultor.next.ui.components.StatusTone
import com.vaultor.next.ui.components.VaultorConfirmationDialog
import com.vaultor.next.ui.components.VaultorDestinationHeader
import com.vaultor.next.ui.components.VaultorEmptyState
import com.vaultor.next.ui.components.VaultorSettingsRow
import com.vaultor.next.ui.components.VaultorSettingsSection
import com.vaultor.next.ui.components.VaultorStatusBadge
import com.vaultor.next.ui.components.formatVaultorRelativeTime
import com.vaultor.next.ui.theme.LocalVaultorColors
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.time.Instant

/**
 * First-run concise onboarding (SCR-19 / UI-R2 §6.1).
 */
@Composable
fun OnboardingScreen(
    onStartLocal: () -> Unit,
    onConnectHost: () -> Unit,
) {
    val c = LocalVaultorColors.current
    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(c.canvas)
            .statusBarsPadding()
            .navigationBarsPadding()
            .padding(24.dp),
        verticalArrangement = Arrangement.Center,
    ) {
        Icon(Icons.Default.Lock, contentDescription = null, tint = c.accent)
        Spacer(Modifier.height(14.dp))
        Text(
            "Welcome to Vaultor",
            style = MaterialTheme.typography.headlineSmall,
            color = c.primaryText,
        )
        Spacer(Modifier.height(8.dp))
        Text(
            "Your notes stay local in private SQLite storage on this device by default. You can also pair securely with a desktop or mobile host using a verified CA fingerprint.",
            style = MaterialTheme.typography.bodyMedium,
            color = c.secondaryText,
        )
        Spacer(Modifier.height(24.dp))
        Button(
            onClick = onStartLocal,
            modifier = Modifier.fillMaxWidth().testTag("onboarding_start_local"),
        ) {
            Text("Continue on this device")
        }
        Spacer(Modifier.height(10.dp))
        OutlinedButton(
            onClick = onConnectHost,
            modifier = Modifier.fillMaxWidth().testTag("onboarding_connect_host"),
        ) {
            Text("Connect to an existing Vaultor host")
        }
    }
}

/**
 * Writing Preferences & Dictionary management (SCR-24 / UI-R4).
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun WritingSettingsScreen(
    liveEnabled: Boolean,
    onLiveEnabledChange: (Boolean) -> Unit,
    mode: String,
    dialect: String,
    onUpdatePrefs: (mode: String, dialect: String) -> Unit,
    gateway: WorkspaceGateway,
    activeWorkspace: WorkspaceDescriptor,
    onBack: () -> Unit,
) {
    BackHandler(onBack = onBack)
    val c = LocalVaultorColors.current
    val scope = rememberCoroutineScope()
    var snap by remember { mutableStateOf(WritingDataSnapshot()) }
    var newWord by remember { mutableStateOf("") }
    var status by remember { mutableStateOf<String?>(null) }

    LaunchedEffect(activeWorkspace.id) {
        runCatching {
            withContext(Dispatchers.IO) { gateway.loadWritingData(null) }
        }.onSuccess { snap = it }
    }

    val modes = listOf(
        "spellingOnly" to "Spelling only",
        "essential" to "Essential",
        "enhanced" to "Enhanced",
    )
    val dialects = listOf(
        "american" to "English (US)",
        "british" to "English (UK)",
        "australian" to "English (AU)",
        "canadian" to "English (CA)",
        "indian" to "English (India)",
    )

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(c.canvas)
            .navigationBarsPadding(),
    ) {
        VaultorDestinationHeader(
            title = "Writing preferences",
            workspaceName = activeWorkspace.name,
            statusLabel = "On device",
            statusTone = StatusTone.Success,
            navigationIcon = {
                IconButton(onClick = onBack) {
                    Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Back", tint = c.primaryText)
                }
            },
        )

        LazyColumn(
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            if (status != null) {
                item {
                    Box(Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp)).background(c.accentContainer).padding(12.dp)) {
                        Text(status!!, style = MaterialTheme.typography.bodySmall, color = c.onAccentContainer)
                    }
                }
            }

            item {
                VaultorSettingsSection(title = "Checking behavior") {
                    VaultorSettingsRow(
                        icon = Icons.Default.Description,
                        title = "Live underlines while typing",
                        subtitle = "Off by default for distraction-free writing; manual Review note is always available",
                        trailing = {
                            Switch(checked = liveEnabled, onCheckedChange = onLiveEnabledChange)
                        },
                    )
                    Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text("Checking depth", style = MaterialTheme.typography.titleSmall, color = c.primaryText)
                        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                            modes.forEach { (wire, label) ->
                                FilterChip(
                                    selected = mode == wire,
                                    onClick = {
                                        onUpdatePrefs(wire, dialect)
                                        scope.launch {
                                            runCatching {
                                                withContext(Dispatchers.IO) {
                                                    gateway.updateWritingConfig(null, wire, dialect, snap.disabledRules)
                                                }
                                            }
                                        }
                                    },
                                    label = { Text(label) },
                                )
                            }
                        }

                        Spacer(Modifier.height(6.dp))
                        Text("English dialect", style = MaterialTheme.typography.titleSmall, color = c.primaryText)
                        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                            dialects.forEach { (wire, label) ->
                                FilterChip(
                                    selected = dialect == wire,
                                    onClick = {
                                        onUpdatePrefs(mode, wire)
                                        scope.launch {
                                            runCatching {
                                                withContext(Dispatchers.IO) {
                                                    gateway.updateWritingConfig(null, mode, wire, snap.disabledRules)
                                                }
                                            }
                                        }
                                    },
                                    label = { Text(label) },
                                )
                            }
                        }
                    }
                }
            }

            item {
                VaultorSettingsSection(title = "Workspace dictionary (${snap.words.size})") {
                    Row(
                        modifier = Modifier.fillMaxWidth().padding(16.dp),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        OutlinedTextField(
                            value = newWord,
                            onValueChange = { newWord = it },
                            label = { Text("Add accepted word") },
                            singleLine = true,
                            modifier = Modifier.weight(1f),
                        )
                        Button(
                            enabled = newWord.isNotBlank() && activeWorkspace.canWrite,
                            onClick = {
                                val word = newWord.trim()
                                scope.launch {
                                    runCatching {
                                        withContext(Dispatchers.IO) {
                                            gateway.addDictionaryWord(word)
                                            gateway.loadWritingData(null)
                                        }
                                    }.onSuccess { updated ->
                                        snap = updated
                                        newWord = ""
                                        status = "Added \"$word\" to workspace dictionary."
                                    }.onFailure { status = it.message }
                                }
                            },
                        ) {
                            Icon(Icons.Default.Add, contentDescription = null)
                            Spacer(Modifier.width(4.dp))
                            Text("Add")
                        }
                    }
                    if (snap.words.isEmpty()) {
                        Text(
                            "No custom words added yet. Words added from inline suggestions or here are remembered per workspace.",
                            style = MaterialTheme.typography.bodySmall,
                            color = c.secondaryText,
                            modifier = Modifier.padding(horizontal = 16.dp, vertical = 10.dp),
                        )
                    } else {
                        snap.words.forEachIndexed { idx, w ->
                            Row(
                                modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.SpaceBetween,
                            ) {
                                Text(w, style = MaterialTheme.typography.bodyLarge, color = c.primaryText)
                                IconButton(onClick = {
                                    scope.launch {
                                        runCatching {
                                            withContext(Dispatchers.IO) {
                                                gateway.removeDictionaryWord(w)
                                                gateway.loadWritingData(null)
                                            }
                                        }.onSuccess { snap = it }
                                    }
                                }) {
                                    Icon(Icons.Default.Close, contentDescription = "Remove $w", tint = c.secondaryText)
                                }
                            }
                            if (idx < snap.words.lastIndex) HorizontalDivider(color = c.divider, thickness = 0.5.dp)
                        }
                    }
                }
            }
        }
    }
}

/**
 * Linked Markdown SAF workflow (SCR-21):
 * Inspects provider authority, supports explicit Save (never converts SAF documents to silent autosave),
 * detects external edits before writing, and supports importing into the active workspace.
 */
@Composable
fun LinkedMarkdownScreen(
    linkedStore: LinkedMarkdownStore,
    onPickMarkdownFile: ((Uri?) -> Unit) -> Unit,
    onImportMarkdownIntoWorkspace: (title: String, markdown: String) -> Unit,
    onRecordActivity: (category: String, title: String, detail: String, status: ActivityStatus) -> Unit,
    onBack: () -> Unit,
) {
    BackHandler(onBack = onBack)
    val context = LocalContext.current
    val c = LocalVaultorColors.current
    val scope = rememberCoroutineScope()

    var sources by remember { mutableStateOf(linkedStore.listSources()) }
    var activeUri by remember { mutableStateOf<String?>(null) }
    var activeSource by remember { mutableStateOf<LinkedMarkdownSource?>(null) }
    var markdownText by remember { mutableStateOf("") }
    var loadedSha by remember { mutableStateOf("") }
    var dirty by remember { mutableStateOf(false) }
    var statusMsg by remember { mutableStateOf<String?>(null) }
    var externalConflictContent by remember { mutableStateOf<Pair<String, String>?>(null) } // newSha to externalMarkdown

    fun openUri(uriStr: String) {
        scope.launch {
            runCatching {
                withContext(Dispatchers.IO) { SafTextHelper.readMarkdownText(context, Uri.parse(uriStr)) }
            }.onSuccess { (inspection, text) ->
                val src = LinkedMarkdownSource(
                    uri = inspection.uri,
                    displayName = inspection.displayName,
                    supportsWrite = inspection.supportsSafeExplicitSave,
                    lastSha256 = inspection.sha256,
                    lastModified = inspection.lastModified,
                    lastOpenedMs = System.currentTimeMillis(),
                    refusalReason = inspection.refusalReason,
                )
                linkedStore.upsert(src)
                sources = linkedStore.listSources()
                activeUri = src.uri
                activeSource = src
                markdownText = text
                loadedSha = src.lastSha256
                dirty = false
                externalConflictContent = null
                statusMsg = null
            }.onFailure { err ->
                statusMsg = err.message ?: "Unable to read linked file"
            }
        }
    }

    fun explicitSave(forceExpectedSha: String = loadedSha) {
        val src = activeSource ?: return
        scope.launch {
            runCatching {
                withContext(Dispatchers.IO) {
                    SafProbe.writeChecked(
                        context = context,
                        uri = Uri.parse(src.uri),
                        expectedSha256 = forceExpectedSha,
                        newBytes = markdownText.toByteArray(Charsets.UTF_8),
                    )
                }
            }.onSuccess { updated ->
                val savedSrc = src.copy(lastSha256 = updated.sha256, lastModified = updated.lastModified)
                linkedStore.upsert(savedSrc)
                sources = linkedStore.listSources()
                activeSource = savedSrc
                loadedSha = updated.sha256
                dirty = false
                externalConflictContent = null
                statusMsg = "Saved changes explicitly to ${src.displayName}."
                onRecordActivity("Linked Save", src.displayName, "Saved ${updated.sizeBytes} bytes to external document.", ActivityStatus.Success)
            }.onFailure { err ->
                val msg = err.message ?: "Save refused"
                if (msg.contains("revision conflict", ignoreCase = true)) {
                    runCatching {
                        withContext(Dispatchers.IO) { SafTextHelper.readMarkdownText(context, Uri.parse(src.uri)) }
                    }.onSuccess { (latest, latestText) ->
                        externalConflictContent = latest.sha256 to latestText
                        statusMsg = "The external file changed since you opened it. Compare below before overwriting."
                    }
                } else {
                    statusMsg = msg
                    onRecordActivity("Linked Save", src.displayName, msg, ActivityStatus.Failed)
                }
            }
        }
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(c.canvas)
            .navigationBarsPadding()
            .imePadding(),
    ) {
        VaultorDestinationHeader(
            title = if (activeSource != null) activeSource!!.displayName else "Linked Markdown",
            statusLabel = when {
                activeSource == null -> "${sources.size} linked"
                !activeSource!!.supportsWrite -> "Read only"
                dirty -> "Unsaved changes"
                else -> "Explicit Save"
            },
            statusTone = when {
                activeSource == null -> StatusTone.Neutral
                !activeSource!!.supportsWrite -> StatusTone.Warning
                dirty -> StatusTone.Accent
                else -> StatusTone.Success
            },
            navigationIcon = {
                IconButton(onClick = {
                    if (activeSource != null) {
                        activeSource = null
                        activeUri = null
                    } else {
                        onBack()
                    }
                }) {
                    Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Back", tint = c.primaryText)
                }
            },
            actions = {
                if (activeSource == null) {
                    OutlinedButton(onClick = {
                        onPickMarkdownFile { picked ->
                            if (picked != null) openUri(picked.toString())
                        }
                    }) {
                        Icon(Icons.Default.FolderOpen, null)
                        Spacer(Modifier.width(4.dp))
                        Text("Open .md")
                    }
                } else if (activeSource!!.supportsWrite) {
                    Button(enabled = dirty, onClick = { explicitSave() }) {
                        Icon(Icons.Default.Save, null)
                        Spacer(Modifier.width(4.dp))
                        Text("Save to file")
                    }
                }
            },
        )

        if (statusMsg != null) {
            Box(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp).clip(RoundedCornerShape(10.dp)).background(c.accentContainer).padding(12.dp)) {
                Text(statusMsg!!, style = MaterialTheme.typography.bodySmall, color = c.onAccentContainer)
            }
        }

        val current = activeSource
        if (current == null) {
            if (sources.isEmpty()) {
                Box(Modifier.fillMaxSize().padding(16.dp)) {
                    VaultorEmptyState(
                        icon = Icons.Default.Description,
                        title = "No linked Markdown files",
                        message = "Open an external .md document via Android's document picker. Changes to linked files only write back when you tap Save to file.",
                        primaryLabel = "Open external .md file",
                        onPrimaryClick = {
                            onPickMarkdownFile { picked ->
                                if (picked != null) openUri(picked.toString())
                            }
                        },
                    )
                }
            } else {
                LazyColumn(
                    modifier = Modifier.fillMaxSize(),
                    contentPadding = PaddingValues(16.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    items(sources, key = { it.uri }) { src ->
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(12.dp))
                                .background(c.contentSurface)
                                .border(1.dp, c.divider, RoundedCornerShape(12.dp))
                                .clickable { openUri(src.uri) }
                                .padding(14.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Icon(Icons.Default.Description, null, tint = c.accent)
                            Spacer(Modifier.width(12.dp))
                            Column(Modifier.weight(1f)) {
                                Text(src.displayName, style = MaterialTheme.typography.titleMedium, color = c.primaryText)
                                Text(
                                    if (src.supportsWrite) "Editable with explicit Save" else (src.refusalReason ?: "Read only"),
                                    style = MaterialTheme.typography.bodySmall,
                                    color = c.secondaryText,
                                )
                            }
                            IconButton(onClick = {
                                linkedStore.remove(src.uri)
                                sources = linkedStore.listSources()
                            }) {
                                Icon(Icons.Default.DeleteOutline, contentDescription = "Unlink", tint = c.secondaryText)
                            }
                        }
                    }
                }
            }
        } else {
            Column(
                modifier = Modifier
                    .fillMaxSize()
                    .verticalScroll(rememberScrollState())
                    .padding(16.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                val extConflict = externalConflictContent
                if (extConflict != null) {
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(12.dp))
                            .background(c.errorContainer)
                            .padding(14.dp),
                        verticalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Text("External file changed", style = MaterialTheme.typography.titleSmall, color = c.error)
                        Text(extConflict.second.take(260), style = MaterialTheme.typography.bodySmall, fontFamily = FontFamily.Monospace, color = c.primaryText)
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            Button(onClick = { explicitSave(forceExpectedSha = extConflict.first) }) {
                                Text("Overwrite external file")
                            }
                            OutlinedButton(onClick = {
                                markdownText = extConflict.second
                                loadedSha = extConflict.first
                                dirty = false
                                externalConflictContent = null
                            }) {
                                Text("Reload external")
                            }
                        }
                    }
                }

                if (!current.supportsWrite && current.refusalReason != null) {
                    Text(current.refusalReason, style = MaterialTheme.typography.bodySmall, color = c.warning)
                }

                OutlinedTextField(
                    value = markdownText,
                    onValueChange = {
                        markdownText = it
                        dirty = true
                    },
                    readOnly = !current.supportsWrite,
                    textStyle = MaterialTheme.typography.bodyMedium.copy(fontFamily = FontFamily.Monospace),
                    modifier = Modifier.fillMaxWidth(),
                    minLines = 12,
                )

                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedButton(onClick = {
                        onImportMarkdownIntoWorkspace(current.displayName.removeSuffix(".md"), markdownText)
                    }) {
                        Text("Save copy to workspace")
                    }
                }
            }
        }
    }
}

/**
 * Import, Export & Backups screen (SCR-22).
 */
@Composable
fun BackupExportScreen(
    activeWorkspace: WorkspaceDescriptor,
    onExportBackup: () -> Unit,
    onRestoreBackup: () -> Unit,
    onImportMarkdown: () -> Unit,
    onBack: () -> Unit,
) {
    BackHandler(onBack = onBack)
    val c = LocalVaultorColors.current

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(c.canvas)
            .navigationBarsPadding(),
    ) {
        VaultorDestinationHeader(
            title = "Import, export & backups",
            workspaceName = activeWorkspace.name,
            statusLabel = if (activeWorkspace.isHosted) "Hosted" else "On device",
            statusTone = if (activeWorkspace.isHosted) StatusTone.Accent else StatusTone.Neutral,
            navigationIcon = {
                IconButton(onClick = onBack) {
                    Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Back", tint = c.primaryText)
                }
            },
        )

        LazyColumn(
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(vertical = 12.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            item {
                VaultorSettingsSection(title = "Portable workspace backups") {
                    VaultorSettingsRow(
                        icon = Icons.Default.Backup,
                        title = "Export workspace backup (ZIP)",
                        subtitle = if (activeWorkspace.isHosted) {
                            "Switch to a local workspace to export a portable ZIP backup"
                        } else {
                            "Saves note text, formatting, collections, tags, and note pins from \"${activeWorkspace.name}\"; excludes attached file and image bytes"
                        },
                        onClick = if (activeWorkspace.isHosted) null else onExportBackup,
                    )
                    VaultorSettingsRow(
                        icon = Icons.Default.Download,
                        title = "Restore backup as new workspace",
                        subtitle = "Creates a new local workspace. Your current workspace stays open.",
                        onClick = onRestoreBackup,
                    )
                }
            }
            item {
                VaultorSettingsSection(title = "Markdown documents") {
                    VaultorSettingsRow(
                        icon = Icons.Default.UploadFile,
                        title = "Import Markdown note (.md)",
                        subtitle = "Reads an external .md file as a new rich-text note in \"${activeWorkspace.name}\"",
                        onClick = if (activeWorkspace.canWrite) onImportMarkdown else null,
                    )
                }
            }
        }
    }
}

/**
 * Activity log (SCR-23).
 */
@Composable
fun ActivityScreen(
    entries: List<ActivityEntry>,
    onClear: () -> Unit,
    onBack: () -> Unit,
) {
    BackHandler(onBack = onBack)
    val c = LocalVaultorColors.current

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(c.canvas)
            .navigationBarsPadding(),
    ) {
        VaultorDestinationHeader(
            title = "Activity",
            statusLabel = if (entries.isEmpty()) "No events" else "${entries.size} events",
            navigationIcon = {
                IconButton(onClick = onBack) {
                    Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Back", tint = c.primaryText)
                }
            },
            actions = {
                if (entries.isNotEmpty()) {
                    TextButton(onClick = onClear) { Text("Clear") }
                }
            },
        )

        if (entries.isEmpty()) {
            Box(Modifier.fillMaxSize().padding(16.dp)) {
                VaultorEmptyState(
                    icon = Icons.Default.Description,
                    title = "No recent activity",
                    message = "Backups, restores, Markdown exports, linked saves, and host sync completions appear here.",
                )
            }
        } else {
            LazyColumn(
                modifier = Modifier.fillMaxSize(),
                contentPadding = PaddingValues(16.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                items(entries, key = { it.id }) { entry ->
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(12.dp))
                            .background(c.contentSurface)
                            .padding(14.dp),
                        verticalArrangement = Arrangement.spacedBy(4.dp),
                    ) {
                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                            Text("${entry.category} · ${entry.title}", style = MaterialTheme.typography.titleSmall, color = c.primaryText, modifier = Modifier.weight(1f))
                            VaultorStatusBadge(
                                label = entry.status.label,
                                tone = when (entry.status) {
                                    ActivityStatus.Success -> StatusTone.Success
                                    ActivityStatus.Warning -> StatusTone.Warning
                                    ActivityStatus.Failed -> StatusTone.Error
                                },
                            )
                        }
                        if (entry.detail.isNotBlank()) {
                            Text(entry.detail, style = MaterialTheme.typography.bodySmall, color = c.secondaryText)
                        }
                        Text(
                            formatVaultorRelativeTime(Instant.ofEpochMilli(entry.timestampMs).toString()),
                            style = MaterialTheme.typography.labelSmall,
                            color = c.secondaryText,
                        )
                    }
                }
            }
        }
    }
}

/**
 * Offline Help, About & Diagnostics (SCR-25).
 */
@Composable
fun HelpAboutScreen(
    onBack: () -> Unit,
) {
    BackHandler(onBack = onBack)
    val c = LocalVaultorColors.current

    val topics = remember {
        listOf(
            "Local vs Hosted Workspaces" to "Local workspaces store notes privately on this device with instant offline autosave and crash-safe drafts. Hosted workspaces use a verified connection. In Settings → Connections, paste the code copied from the host or enter its HTTPS address and verify its CA fingerprint. Compare the six-digit approval code on both devices.",
            "Appearance" to "Choose Blue, Teal, or Violet in Settings → Appearance. The app accent is independent of the Light, Dark, or OLED theme and note formatting. Reduce motion turns off the theme transition.",
            "Finding notes" to "Search Library by title or body. When a passage is available, the result shows an excerpt with matching words emphasized.",
            "Editing, Formats & Slash Commands" to "Tap anywhere in a note to start writing. Use the docked toolbar above your keyboard for formatting, 8 canonical highlight/text colors, checklists, tables, resource links (type / or use Insert), and photos.",
            "Highlights & Color Meanings" to "Every highlighted passage is indexed in the Highlights tab, grouped by note or color. Use Color meanings in the Highlights menu to give each preset swatch a workspace label such as Important or Definition.",
            "Writing Assistant (Offline Harper)" to "Live underlines are off by default so typing remains distraction-free. Tap the checkmark icon in a note header at any time to run a full offline review, jump to passages, apply corrections in a single Undo, or add custom words.",
            "Sync Queue & Conflicts" to "If a paired host goes offline while you edit, changes save safely on this device in Keystore-sealed storage. If the host changed independently, Sync & recovery lets you compare your edits and the host version, side by side on wide screens. Use Save a copy on the host to keep both versions.",
            "Linked Markdown Files" to "External .md files opened with Android's document picker never overwrite silently on background autosave — tap Save to file explicitly, with SHA-256 verification against external changes.",
        )
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(c.canvas)
            .navigationBarsPadding(),
    ) {
        VaultorDestinationHeader(
            title = "Help & about",
            navigationIcon = {
                IconButton(onClick = onBack) {
                    Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Back", tint = c.primaryText)
                }
            },
        )

        LazyColumn(
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            item {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(12.dp))
                        .background(c.contentSurface)
                        .border(1.dp, c.divider, RoundedCornerShape(12.dp))
                        .padding(16.dp),
                    verticalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    Text("Vaultor Android Next", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold, color = c.primaryText)
                    Text("Version ${BuildConfig.VERSION_NAME} (code ${BuildConfig.VERSION_CODE})", style = MaterialTheme.typography.bodySmall, color = c.secondaryText)
                    Text("Package ${BuildConfig.APPLICATION_ID} · Offline SQLite + Keystore + isolated Harper", style = MaterialTheme.typography.labelSmall, color = c.secondaryText)
                }
            }
            items(topics) { (title, body) ->
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(12.dp))
                        .background(c.contentSurface)
                        .padding(14.dp),
                    verticalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    Text(title, style = MaterialTheme.typography.titleSmall, color = c.primaryText)
                    Text(body, style = MaterialTheme.typography.bodySmall, color = c.secondaryText)
                }
            }
        }
    }
}
