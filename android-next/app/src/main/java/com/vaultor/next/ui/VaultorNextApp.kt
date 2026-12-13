package com.vaultor.next.ui

import android.content.Intent
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.LibraryBooks
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.vaultor.next.editor.EditorWebViewPool
import com.vaultor.next.gateway.*
import com.vaultor.next.haptics.VaultorNextHaptics
import com.vaultor.next.hosting.VaultorHostService
import com.vaultor.next.legacy.LegacyInspection
import com.vaultor.next.legacy.LegacyResetManager
import com.vaultor.next.ui.theme.ThemeMode
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

enum class AppTab(val label: String) {
    Home("Home"),
    Library("Library"),
    Highlights("Highlights"),
    More("More"),
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun VaultorNextApp(
    localGateway: LocalWorkspaceGateway,
    hostedGateway: HostedWorkspaceGateway,
    profileStore: HostProfileStore,
    webPool: EditorWebViewPool,
    haptics: VaultorNextHaptics,
    theme: ThemeMode,
    onThemeChange: (ThemeMode) -> Unit,
    onExportLegacyBackup: () -> Unit,
) {
    val context = LocalContext.current
    val view = LocalView.current
    val scope = rememberCoroutineScope()

    var legacyState by remember { mutableStateOf(LegacyResetManager.inspect(context)) }
    if (!legacyState.markerCompleted && legacyState.legacyArtifactsPresent) {
        LegacyConsentGate(
            inspection = legacyState,
            onExportBackup = onExportLegacyBackup,
            onConfirmFreshStart = {
                legacyState = LegacyResetManager.performConsentedFreshStart(context)
                haptics.emit(view, VaultorNextHaptics.SemanticEvent.ACTION_COMPLETE)
            },
        )
        return
    }
    LaunchedEffect(Unit) {
        LegacyResetManager.markCleanInstallIfNoLegacy(context)
    }

    var tab by remember { mutableStateOf(AppTab.Library) }
    var localWorkspaces by remember { mutableStateOf(localGateway.listLocalWorkspaces()) }
    var hostedWorkspaces by remember { mutableStateOf<List<WorkspaceDescriptor>>(emptyList()) }
    var savedHosts by remember { mutableStateOf(profileStore.list()) }
    var activeWorkspace by remember { mutableStateOf(localWorkspaces.first()) }
    var workspaceReady by remember { mutableStateOf(false) }

    var notes by remember { mutableStateOf<List<NoteSummary>>(emptyList()) }
    var collections by remember { mutableStateOf<List<CollectionSummary>>(emptyList()) }
    var tags by remember { mutableStateOf<List<TagSummary>>(emptyList()) }
    var drafts by remember { mutableStateOf<List<DraftSummary>>(emptyList()) }
    var filter by remember { mutableStateOf(ResourceFilter()) }
    var openNote by remember { mutableStateOf<OpenNoteState?>(null) }

    var showWorkspacePicker by remember { mutableStateOf(false) }
    var showNewWorkspaceDialog by remember { mutableStateOf(false) }
    var showConnectHostDialog by remember { mutableStateOf(false) }
    var showNewCollectionDialog by remember { mutableStateOf(false) }
    var showNewTagDialog by remember { mutableStateOf(false) }
    var rowActionTarget by remember { mutableStateOf<NoteSummary?>(null) }

    var hostRunning by remember { mutableStateOf(false) }
    var hapticsEnabled by remember { mutableStateOf(haptics.appHapticsEnabled) }
    var statusMessage by remember { mutableStateOf<String?>(null) }

    fun activeGateway(): WorkspaceGateway =
        if (activeWorkspace.isHosted) hostedGateway else localGateway

    suspend fun refreshCatalogAndNotes(desc: WorkspaceDescriptor, f: ResourceFilter) {
        withContext(Dispatchers.IO) {
            val gw = if (desc.isHosted) {
                val p = profileStore.list().firstOrNull { it.hostId == desc.hostId }
                    ?: error("Host profile missing for ${desc.name}")
                hostedGateway.attachProfile(p)
                hostedGateway
            } else {
                localGateway
            }
            gw.openWorkspace(desc)
            collections = gw.listCollections()
            tags = gw.listTags()
            drafts = gw.listDrafts()
            notes = gw.listNotes(f)
        }
    }

    LaunchedEffect(activeWorkspace) {
        workspaceReady = false
        runCatching {
            refreshCatalogAndNotes(activeWorkspace, filter)
            localWorkspaces = withContext(Dispatchers.IO) { localGateway.listLocalWorkspaces() }
        }.onSuccess {
            workspaceReady = true
            statusMessage = null
        }.onFailure {
            statusMessage = it.message ?: "Failed to open workspace"
            workspaceReady = true
        }
    }

    LaunchedEffect(filter) {
        if (workspaceReady) {
            runCatching {
                notes = withContext(Dispatchers.IO) { activeGateway().listNotes(filter) }
            }.onFailure {
                statusMessage = it.message
            }
        }
    }

    BoxWithConstraints(Modifier.fillMaxSize()) {
        val isWideTwoPane = maxWidth >= 840.dp
        val useNavRail = maxWidth >= 600.dp

        val activeOpen = openNote
        if (!isWideTwoPane && activeOpen != null) {
            NoteEditorScreen(
                note = activeOpen,
                theme = theme,
                pool = webPool,
                collections = collections,
                tags = tags,
                libraryNotes = notes,
                haptics = haptics,
                onBack = {
                    openNote = null
                    scope.launch {
                        runCatching {
                            notes = withContext(Dispatchers.IO) { activeGateway().listNotes(filter) }
                            drafts = withContext(Dispatchers.IO) { activeGateway().listDrafts() }
                        }
                    }
                },
                onSave = { nid, rev, tok, seq, opId, ttl, doc ->
                    withContext(Dispatchers.IO) { activeGateway().saveNote(nid, rev, tok, seq, opId, ttl, doc) }
                },
                onOpenLinkedNote = { targetId ->
                    scope.launch {
                        runCatching {
                            openNote = withContext(Dispatchers.IO) { activeGateway().readNote(targetId) }
                        }.onFailure { statusMessage = "Linked note unavailable: ${it.message}" }
                    }
                },
                onTogglePin = { n ->
                    scope.launch {
                        withContext(Dispatchers.IO) { activeGateway().setPinned(n.id, n.revision, !n.pinned) }
                        openNote = n.copy(pinned = !n.pinned)
                    }
                },
                onToggleMembership = { n, colId, member ->
                    scope.launch {
                        withContext(Dispatchers.IO) { activeGateway().setMembership(n.id, n.revision, colId, member) }
                        openNote = withContext(Dispatchers.IO) { activeGateway().readNote(n.id) }
                    }
                },
                onToggleTag = { n, tagId, assigned ->
                    scope.launch {
                        withContext(Dispatchers.IO) { activeGateway().setTag(n.id, n.revision, tagId, assigned) }
                        openNote = withContext(Dispatchers.IO) { activeGateway().readNote(n.id) }
                    }
                },
                onMoveToTrash = { n ->
                    scope.launch {
                        withContext(Dispatchers.IO) { activeGateway().setTrashed(n.id, n.revision, true) }
                        openNote = null
                        notes = withContext(Dispatchers.IO) { activeGateway().listNotes(filter) }
                        haptics.emit(view, VaultorNextHaptics.SemanticEvent.DESTRUCTIVE)
                    }
                },
                onSaveCopy = { copyTitle, copyDoc ->
                    withContext(Dispatchers.IO) {
                        val copy = activeGateway().createNote(copyTitle, null)
                        activeGateway().saveNote(
                            copy.id,
                            copy.revision,
                            java.util.UUID.randomUUID().toString(),
                            1L,
                            java.util.UUID.randomUUID().toString(),
                            copyTitle,
                            copyDoc,
                        )
                        openNote = activeGateway().readNote(copy.id)
                    }
                },
            )
            return@BoxWithConstraints
        }

        Row(Modifier.fillMaxSize()) {
            if (useNavRail) {
                NavigationRail {
                    Spacer(Modifier.height(12.dp))
                    AppTab.entries.forEach { dest ->
                        NavigationRailItem(
                            selected = tab == dest,
                            onClick = { tab = dest },
                            icon = { TabIcon(dest) },
                            label = { Text(dest.label) },
                        )
                    }
                }
            }

            Scaffold(
                modifier = if (isWideTwoPane && activeOpen != null) Modifier.weight(0.45f) else Modifier.fillMaxSize(),
                topBar = {
                    TopAppBar(
                        title = {
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                modifier = Modifier
                                    .clip(RoundedCornerShape(8.dp))
                                    .clickable { showWorkspacePicker = true }
                                    .padding(horizontal = 6.dp, vertical = 4.dp),
                            ) {
                                Text(
                                    text = activeWorkspace.name,
                                    style = MaterialTheme.typography.titleMedium,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                                Spacer(Modifier.width(4.dp))
                                Icon(Icons.Default.ArrowDropDown, contentDescription = "Switch workspace")
                            }
                        },
                        actions = {
                            AssistChip(
                                modifier = Modifier.let { if (workspaceReady) it.testTag("workspace_ready") else it },
                                onClick = { showWorkspacePicker = true },
                                label = {
                                    Text(
                                        if (activeWorkspace.isHosted) "Hosted" else "On device",
                                        style = MaterialTheme.typography.labelSmall,
                                    )
                                },
                            )
                            Spacer(Modifier.width(8.dp))
                        },
                    )
                },
                floatingActionButton = {
                    if ((tab == AppTab.Home || tab == AppTab.Library) && workspaceReady && activeWorkspace.canWrite) {
                        FloatingActionButton(
                            modifier = Modifier.testTag("fab_new_note"),
                            onClick = {
                                scope.launch {
                                    runCatching {
                                        val created = withContext(Dispatchers.IO) {
                                            activeGateway().createNote("Note ${notes.size + 1}", filter.collectionId)
                                        }
                                        openNote = created
                                    }.onFailure { statusMessage = it.message }
                                }
                            },
                        ) {
                            Icon(Icons.Default.Add, contentDescription = "New note")
                        }
                    }
                },
                bottomBar = {
                    if (!useNavRail) {
                        NavigationBar {
                            AppTab.entries.forEach { dest ->
                                NavigationBarItem(
                                    selected = tab == dest,
                                    onClick = { tab = dest },
                                    icon = { TabIcon(dest) },
                                    label = { Text(dest.label) },
                                )
                            }
                        }
                    }
                },
            ) { padding ->
                Column(Modifier.fillMaxSize().padding(padding)) {
                    if (statusMessage != null) {
                        Text(
                            text = statusMessage!!,
                            color = MaterialTheme.colorScheme.primary,
                            style = MaterialTheme.typography.bodySmall,
                            modifier = Modifier.padding(horizontal = 16.dp, vertical = 4.dp),
                        )
                    }
                    when (tab) {
                        AppTab.Home -> HomeDestination(
                            notes = notes,
                            collections = collections,
                            drafts = drafts,
                            onSelectView = { v ->
                                filter = filter.copy(view = v)
                                tab = AppTab.Library
                            },
                            onOpenNote = { id ->
                                scope.launch {
                                    runCatching {
                                        openNote = withContext(Dispatchers.IO) { activeGateway().readNote(id) }
                                    }.onFailure { statusMessage = it.message }
                                }
                            },
                            onSelectCollection = { colId ->
                                filter = ResourceFilter(collectionId = colId)
                                tab = AppTab.Library
                            },
                        )
                        AppTab.Library -> LibraryDestination(
                            filter = filter,
                            notes = notes,
                            collections = collections,
                            tags = tags,
                            onFilterChange = { filter = it },
                            onCreateCollection = { showNewCollectionDialog = true },
                            onCreateTag = { showNewTagDialog = true },
                            onOpenNote = { id ->
                                scope.launch {
                                    runCatching {
                                        openNote = withContext(Dispatchers.IO) { activeGateway().readNote(id) }
                                    }.onFailure { statusMessage = it.message }
                                }
                            },
                            onRowActions = { rowActionTarget = it },
                        )
                        AppTab.Highlights -> {
                            Column(Modifier.fillMaxSize().padding(24.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                Text("Highlights & Writing", style = MaterialTheme.typography.titleMedium)
                                Text(
                                    "Managed highlight and font color marks stay synced in SQLite; the full cross-note Highlights Browser & live Harper Writing UI arrive in A5.",
                                    style = MaterialTheme.typography.bodyMedium,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                                Button(onClick = { tab = AppTab.Library }) {
                                    Text("Browse Notes")
                                }
                            }
                        }
                        AppTab.More -> MoreDestination(
                            theme = theme,
                            onThemeChange = onThemeChange,
                            hapticsEnabled = hapticsEnabled,
                            onHapticsToggle = {
                                hapticsEnabled = it
                                haptics.appHapticsEnabled = it
                            },
                            hostRunning = hostRunning,
                            onHostToggle = { enable ->
                                val intent = Intent(context, VaultorHostService::class.java)
                                if (enable) {
                                    context.startForegroundService(intent)
                                    statusMessage = "Host foreground service active"
                                } else {
                                    context.startService(intent.apply { action = VaultorHostService.ACTION_STOP })
                                    statusMessage = "Host foreground service stopped"
                                }
                                hostRunning = enable
                            },
                            savedHosts = savedHosts,
                            drafts = drafts,
                            onNewLocalWorkspace = { showNewWorkspaceDialog = true },
                            onConnectHost = { showConnectHostDialog = true },
                            onRefreshHosts = {
                                scope.launch {
                                    runCatching {
                                        val loaded = withContext(Dispatchers.IO) {
                                            profileStore.list().flatMap { p ->
                                                hostedGateway.listHostWorkspaces(p)
                                            }
                                        }
                                        hostedWorkspaces = loaded
                                        showWorkspacePicker = true
                                    }.onFailure { statusMessage = it.message }
                                }
                            },
                        )
                    }
                }
            }

            if (isWideTwoPane && activeOpen != null) {
                VerticalDivider()
                Box(Modifier.weight(0.55f).fillMaxHeight()) {
                    NoteEditorScreen(
                        note = activeOpen,
                        theme = theme,
                        pool = webPool,
                        collections = collections,
                        tags = tags,
                        libraryNotes = notes,
                        haptics = haptics,
                        showBackButton = false,
                        onBack = { openNote = null },
                        onSave = { nid, rev, tok, seq, opId, ttl, doc ->
                            val out = withContext(Dispatchers.IO) { activeGateway().saveNote(nid, rev, tok, seq, opId, ttl, doc) }
                            notes = withContext(Dispatchers.IO) { activeGateway().listNotes(filter) }
                            out
                        },
                        onOpenLinkedNote = { targetId ->
                            scope.launch {
                                openNote = withContext(Dispatchers.IO) { activeGateway().readNote(targetId) }
                            }
                        },
                        onTogglePin = { n ->
                            scope.launch {
                                withContext(Dispatchers.IO) { activeGateway().setPinned(n.id, n.revision, !n.pinned) }
                                openNote = n.copy(pinned = !n.pinned)
                            }
                        },
                        onToggleMembership = { n, colId, member ->
                            scope.launch {
                                withContext(Dispatchers.IO) { activeGateway().setMembership(n.id, n.revision, colId, member) }
                                openNote = withContext(Dispatchers.IO) { activeGateway().readNote(n.id) }
                            }
                        },
                        onToggleTag = { n, tagId, assigned ->
                            scope.launch {
                                withContext(Dispatchers.IO) { activeGateway().setTag(n.id, n.revision, tagId, assigned) }
                                openNote = withContext(Dispatchers.IO) { activeGateway().readNote(n.id) }
                            }
                        },
                        onMoveToTrash = { n ->
                            scope.launch {
                                withContext(Dispatchers.IO) { activeGateway().setTrashed(n.id, n.revision, true) }
                                openNote = null
                                notes = withContext(Dispatchers.IO) { activeGateway().listNotes(filter) }
                            }
                        },
                        onSaveCopy = { copyTitle, copyDoc ->
                            withContext(Dispatchers.IO) {
                                val copy = activeGateway().createNote(copyTitle, null)
                                activeGateway().saveNote(
                                    copy.id,
                                    copy.revision,
                                    java.util.UUID.randomUUID().toString(),
                                    1L,
                                    java.util.UUID.randomUUID().toString(),
                                    copyTitle,
                                    copyDoc,
                                )
                                openNote = activeGateway().readNote(copy.id)
                            }
                        },
                    )
                }
            }
        }
    }

    if (showWorkspacePicker) {
        AlertDialog(
            onDismissRequest = { showWorkspacePicker = false },
            title = { Text("Workspaces") },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Text("On this device", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    localWorkspaces.forEach { ws ->
                        Row(
                            Modifier.fillMaxWidth().clickable {
                                activeWorkspace = ws
                                filter = ResourceFilter()
                                openNote = null
                                showWorkspacePicker = false
                            }.padding(vertical = 8.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            RadioButton(selected = ws.id == activeWorkspace.id, onClick = null)
                            Spacer(Modifier.width(8.dp))
                            Text(ws.name)
                        }
                    }
                    if (hostedWorkspaces.isNotEmpty()) {
                        HorizontalDivider(Modifier.padding(vertical = 4.dp))
                        Text("Hosted", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        hostedWorkspaces.forEach { ws ->
                            Row(
                                Modifier.fillMaxWidth().clickable {
                                    activeWorkspace = ws
                                    filter = ResourceFilter()
                                    openNote = null
                                    showWorkspacePicker = false
                                }.padding(vertical = 8.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                RadioButton(selected = ws.id == activeWorkspace.id, onClick = null)
                                Spacer(Modifier.width(8.dp))
                                Column {
                                    Text(ws.name)
                                    Text(
                                        if (ws.canWrite) "Read/Write" else "Read only",
                                        style = MaterialTheme.typography.labelSmall,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    )
                                }
                            }
                        }
                    }
                }
            },
            confirmButton = {
                TextButton(onClick = {
                    showWorkspacePicker = false
                    showNewWorkspaceDialog = true
                }) { Text("New Local") }
            },
            dismissButton = {
                TextButton(onClick = {
                    showWorkspacePicker = false
                    showConnectHostDialog = true
                }) { Text("Connect Host") }
            },
        )
    }

    if (showNewWorkspaceDialog) {
        var name by remember { mutableStateOf("") }
        AlertDialog(
            onDismissRequest = { showNewWorkspaceDialog = false },
            title = { Text("Create local workspace") },
            text = {
                OutlinedTextField(
                    value = name,
                    onValueChange = { name = it },
                    label = { Text("Workspace name") },
                    singleLine = true,
                )
            },
            confirmButton = {
                Button(onClick = {
                    scope.launch {
                        val created = withContext(Dispatchers.IO) { localGateway.createLocalWorkspace(name) }
                        localWorkspaces = withContext(Dispatchers.IO) { localGateway.listLocalWorkspaces() }
                        activeWorkspace = created
                        filter = ResourceFilter()
                        showNewWorkspaceDialog = false
                    }
                }) { Text("Create") }
            },
            dismissButton = { TextButton(onClick = { showNewWorkspaceDialog = false }) { Text("Cancel") } },
        )
    }

    if (showNewCollectionDialog) {
        var name by remember { mutableStateOf("") }
        AlertDialog(
            onDismissRequest = { showNewCollectionDialog = false },
            title = { Text("New collection") },
            text = {
                OutlinedTextField(value = name, onValueChange = { name = it }, label = { Text("Collection name") }, singleLine = true)
            },
            confirmButton = {
                Button(onClick = {
                    if (name.isNotBlank()) {
                        scope.launch {
                            runCatching {
                                withContext(Dispatchers.IO) { activeGateway().createCollection(name, null) }
                                collections = withContext(Dispatchers.IO) { activeGateway().listCollections() }
                            }.onFailure { statusMessage = it.message }
                            showNewCollectionDialog = false
                        }
                    }
                }) { Text("Create") }
            },
            dismissButton = { TextButton(onClick = { showNewCollectionDialog = false }) { Text("Cancel") } },
        )
    }

    if (showNewTagDialog) {
        var name by remember { mutableStateOf("") }
        AlertDialog(
            onDismissRequest = { showNewTagDialog = false },
            title = { Text("New tag") },
            text = {
                OutlinedTextField(value = name, onValueChange = { name = it }, label = { Text("Tag name") }, singleLine = true)
            },
            confirmButton = {
                Button(onClick = {
                    if (name.isNotBlank()) {
                        scope.launch {
                            runCatching {
                                withContext(Dispatchers.IO) { activeGateway().createTag(name, "#2563eb") }
                                tags = withContext(Dispatchers.IO) { activeGateway().listTags() }
                            }.onFailure { statusMessage = it.message }
                            showNewTagDialog = false
                        }
                    }
                }) { Text("Create") }
            },
            dismissButton = { TextButton(onClick = { showNewTagDialog = false }) { Text("Cancel") } },
        )
    }

    if (showConnectHostDialog) {
        ConnectHostDialog(
            hostedGateway = hostedGateway,
            profileStore = profileStore,
            onDismiss = { showConnectHostDialog = false },
            onPaired = { p, remoteWorkspaces ->
                savedHosts = profileStore.list()
                hostedWorkspaces = remoteWorkspaces
                if (remoteWorkspaces.isNotEmpty()) {
                    activeWorkspace = remoteWorkspaces.first()
                }
                statusMessage = "Connected to ${p.label}"
                showConnectHostDialog = false
            },
        )
    }

    val rowTarget = rowActionTarget
    if (rowTarget != null) {
        ModalBottomSheet(onDismissRequest = { rowActionTarget = null }) {
            Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(rowTarget.title, style = MaterialTheme.typography.titleMedium)
                if (filter.view == LibraryView.Trash) {
                    ListItem(
                        headlineContent = { Text("Restore from Trash") },
                        leadingContent = { Icon(Icons.Default.RestoreFromTrash, null) },
                        modifier = Modifier.clickable {
                            scope.launch {
                                withContext(Dispatchers.IO) { activeGateway().setTrashed(rowTarget.id, rowTarget.revision, false) }
                                notes = withContext(Dispatchers.IO) { activeGateway().listNotes(filter) }
                                rowActionTarget = null
                            }
                        },
                    )
                } else {
                    ListItem(
                        headlineContent = { Text("Move to Trash", color = MaterialTheme.colorScheme.error) },
                        leadingContent = { Icon(Icons.Default.Delete, null, tint = MaterialTheme.colorScheme.error) },
                        modifier = Modifier.clickable {
                            scope.launch {
                                withContext(Dispatchers.IO) { activeGateway().setTrashed(rowTarget.id, rowTarget.revision, true) }
                                notes = withContext(Dispatchers.IO) { activeGateway().listNotes(filter) }
                                rowActionTarget = null
                            }
                        },
                    )
                }
                Spacer(Modifier.height(12.dp))
            }
        }
    }
}

@Composable
private fun TabIcon(dest: AppTab) {
    Icon(
        when (dest) {
            AppTab.Home -> Icons.Default.Home
            AppTab.Library -> Icons.AutoMirrored.Filled.LibraryBooks
            AppTab.Highlights -> Icons.Default.Star
            AppTab.More -> Icons.Default.MoreHoriz
        },
        contentDescription = dest.label,
    )
}

@Composable
private fun HomeDestination(
    notes: List<NoteSummary>,
    collections: List<CollectionSummary>,
    drafts: List<DraftSummary>,
    onSelectView: (LibraryView) -> Unit,
    onOpenNote: (String) -> Unit,
    onSelectCollection: (String) -> Unit,
) {
    LazyColumn(
        Modifier.fillMaxSize(),
        contentPadding = PaddingValues(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        item {
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                FilterChip(selected = false, onClick = { onSelectView(LibraryView.Pinned) }, label = { Text("Pinned") })
                FilterChip(selected = false, onClick = { onSelectView(LibraryView.Recent) }, label = { Text("Recent") })
                FilterChip(selected = false, onClick = { onSelectView(LibraryView.Trash) }, label = { Text("Trash") })
            }
        }
        if (drafts.isNotEmpty()) {
            item { Text("Protected Drafts (${drafts.size})", style = MaterialTheme.typography.titleMedium) }
            items(drafts, key = { it.id }) { d ->
                ListItem(
                    headlineContent = { Text(d.title) },
                    supportingContent = { Text("Base rev ${d.baseRevision} · seq ${d.sequence}") },
                    modifier = Modifier.clickable { onOpenNote(d.id) },
                )
            }
        }
        if (collections.isNotEmpty()) {
            item { Text("Collections", style = MaterialTheme.typography.titleMedium) }
            items(collections, key = { it.id }) { col ->
                ListItem(
                    headlineContent = { Text(col.name) },
                    supportingContent = { Text("${col.count} items") },
                    modifier = Modifier.clickable { onSelectCollection(col.id) },
                )
            }
        }
        item { Text("Recent Notes", style = MaterialTheme.typography.titleMedium) }
        items(notes.take(15), key = { it.id }) { note ->
            ListItem(
                headlineContent = { Text(note.title, maxLines = 1, overflow = TextOverflow.Ellipsis) },
                supportingContent = { Text("Rev ${note.revision} · ${note.updatedAt}") },
                modifier = Modifier.clickable { onOpenNote(note.id) },
            )
            HorizontalDivider()
        }
    }
}

@Composable
private fun LibraryDestination(
    filter: ResourceFilter,
    notes: List<NoteSummary>,
    collections: List<CollectionSummary>,
    tags: List<TagSummary>,
    onFilterChange: (ResourceFilter) -> Unit,
    onCreateCollection: () -> Unit,
    onCreateTag: () -> Unit,
    onOpenNote: (String) -> Unit,
    onRowActions: (NoteSummary) -> Unit,
) {
    Column(Modifier.fillMaxSize()) {
        OutlinedTextField(
            value = filter.query,
            onValueChange = { onFilterChange(filter.copy(query = it)) },
            placeholder = { Text("Search notes (FTS5)") },
            singleLine = true,
            leadingIcon = { Icon(Icons.Default.Search, contentDescription = null) },
            modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp),
        )
        Row(
            Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(horizontal = 16.dp),
            horizontalArrangement = Arrangement.spacedBy(6.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            LibraryView.entries.forEach { viewMode ->
                FilterChip(
                    selected = filter.view == viewMode && filter.collectionId == null && filter.tagId == null,
                    onClick = { onFilterChange(ResourceFilter(query = filter.query, view = viewMode)) },
                    label = { Text(viewMode.label) },
                )
            }
            collections.forEach { c ->
                FilterChip(
                    selected = filter.collectionId == c.id,
                    onClick = {
                        onFilterChange(filter.copy(collectionId = if (filter.collectionId == c.id) null else c.id, tagId = null))
                    },
                    label = { Text("${c.name} (${c.count})") },
                )
            }
            tags.forEach { t ->
                FilterChip(
                    selected = filter.tagId == t.id,
                    onClick = {
                        onFilterChange(filter.copy(tagId = if (filter.tagId == t.id) null else t.id, collectionId = null))
                    },
                    label = { Text("#${t.name}") },
                )
            }
            TextButton(onClick = onCreateCollection) { Text("+ Collection") }
            TextButton(onClick = onCreateTag) { Text("+ Tag") }
        }
        LazyColumn(
            modifier = Modifier.fillMaxSize().testTag("library_list"),
            contentPadding = PaddingValues(bottom = 88.dp),
        ) {
            items(notes, key = { it.id }) { item ->
                ListItem(
                    headlineContent = { Text(item.title, maxLines = 1, overflow = TextOverflow.Ellipsis) },
                    supportingContent = {
                        val sub = item.snippet ?: "Rev ${item.revision} · ${item.updatedAt}"
                        Text(sub, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    },
                    trailingContent = {
                        IconButton(onClick = { onRowActions(item) }) {
                            Icon(Icons.Default.MoreVert, contentDescription = "More actions")
                        }
                    },
                    modifier = Modifier.clickable { onOpenNote(item.id) },
                )
                HorizontalDivider()
            }
        }
    }
}

@Composable
private fun MoreDestination(
    theme: ThemeMode,
    onThemeChange: (ThemeMode) -> Unit,
    hapticsEnabled: Boolean,
    onHapticsToggle: (Boolean) -> Unit,
    hostRunning: Boolean,
    onHostToggle: (Boolean) -> Unit,
    savedHosts: List<PairedHostProfile>,
    drafts: List<DraftSummary>,
    onNewLocalWorkspace: () -> Unit,
    onConnectHost: () -> Unit,
    onRefreshHosts: () -> Unit,
) {
    LazyColumn(
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        item {
            Text("Appearance", style = MaterialTheme.typography.titleMedium)
            Spacer(Modifier.height(6.dp))
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                ThemeMode.entries.forEach { mode ->
                    FilterChip(
                        selected = theme == mode,
                        onClick = { onThemeChange(mode) },
                        label = { Text(mode.label) },
                    )
                }
            }
        }
        item {
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                Text("Semantic touch feedback (Haptics)")
                Switch(checked = hapticsEnabled, onCheckedChange = onHapticsToggle)
            }
            HorizontalDivider()
        }
        item {
            Text("Connected Desktop Hosts (${savedHosts.size})", style = MaterialTheme.typography.titleMedium)
            Spacer(Modifier.height(6.dp))
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Button(onClick = onConnectHost) { Text("Pair new host") }
                if (savedHosts.isNotEmpty()) {
                    OutlinedButton(onClick = onRefreshHosts) { Text("Browse hosted workspaces") }
                }
            }
            HorizontalDivider(Modifier.padding(top = 12.dp))
        }
        item {
            Text("Android Workspace Hosting (Off by default)", style = MaterialTheme.typography.titleMedium)
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                Text(if (hostRunning) "Hosting service active" else "Hosting stopped")
                Switch(checked = hostRunning, onCheckedChange = onHostToggle)
            }
            HorizontalDivider()
        }
        item {
            Text("Workspaces & Recovery", style = MaterialTheme.typography.titleMedium)
            Spacer(Modifier.height(6.dp))
            Button(onClick = onNewLocalWorkspace) { Text("Create new local workspace") }
            Text(
                "Protected recovery drafts in active workspace: ${drafts.size}",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(top = 8.dp),
            )
        }
    }
}

@Composable
private fun LegacyConsentGate(
    inspection: LegacyInspection,
    onExportBackup: () -> Unit,
    onConfirmFreshStart: () -> Unit,
) {
    Surface(Modifier.fillMaxSize()) {
        Column(
            modifier = Modifier.fillMaxSize().padding(24.dp),
            verticalArrangement = Arrangement.Center,
        ) {
            Text("Vaultor Android Next Setup", style = MaterialTheme.typography.titleLarge)
            Spacer(Modifier.height(12.dp))
            Text(
                "Legacy Vaultor companion data was detected (${inspection.foundItems.joinToString(", ")}). " +
                    "Vaultor Next uses a new standalone SQLite architecture. App-owned companion caches/settings can be reset cleanly without touching your desktop workspaces, SAF documents, or external backups.",
                style = MaterialTheme.typography.bodyMedium,
            )
            Spacer(Modifier.height(16.dp))
            OutlinedButton(onClick = onExportBackup, modifier = Modifier.fillMaxWidth()) {
                Text("Export Legacy Backup ZIP (SAF)")
            }
            Spacer(Modifier.height(8.dp))
            Button(onClick = onConfirmFreshStart, modifier = Modifier.fillMaxWidth()) {
                Text("Confirm Fresh Start & Continue")
            }
        }
    }
}

@Composable
private fun ConnectHostDialog(
    hostedGateway: HostedWorkspaceGateway,
    profileStore: HostProfileStore,
    onDismiss: () -> Unit,
    onPaired: (PairedHostProfile, List<WorkspaceDescriptor>) -> Unit,
) {
    val scope = rememberCoroutineScope()
    var url by remember { mutableStateOf("https://192.168.") }
    var label by remember { mutableStateOf("Vaultor Android Next") }
    var pending by remember { mutableStateOf<PendingPairing?>(null) }
    var errorMsg by remember { mutableStateOf<String?>(null) }

    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("Pair with Vaultor Desktop Host") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                val p = pending
                if (p == null) {
                    OutlinedTextField(value = url, onValueChange = { url = it }, label = { Text("Host URL (https://ip:port)") }, singleLine = true)
                    OutlinedTextField(value = label, onValueChange = { label = it }, label = { Text("Device label") }, singleLine = true)
                } else {
                    Text("Verify pairing code on Windows Host:", style = MaterialTheme.typography.bodyMedium)
                    Text(p.code, style = MaterialTheme.typography.titleLarge)
                    Text("Fingerprint: ${p.fingerprint.take(16)}…", style = MaterialTheme.typography.labelSmall)
                }
                if (errorMsg != null) {
                    Text(errorMsg!!, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall)
                }
            }
        },
        confirmButton = {
            val p = pending
            if (p == null) {
                Button(onClick = {
                    errorMsg = null
                    scope.launch {
                        runCatching {
                            withContext(Dispatchers.IO) { hostedGateway.startPairing(url, label) }
                        }.onSuccess { pending = it }.onFailure { errorMsg = it.message }
                    }
                }) { Text("Request Pairing") }
            } else {
                Button(onClick = {
                    errorMsg = null
                    scope.launch {
                        runCatching {
                            withContext(Dispatchers.IO) {
                                val approved = hostedGateway.pollPairing(p, label) ?: error("Still waiting for host approval")
                                profileStore.upsert(approved)
                                val remoteWorkspaces = hostedGateway.listHostWorkspaces(approved)
                                approved to remoteWorkspaces
                            }
                        }.onSuccess { (approved, wss) -> onPaired(approved, wss) }.onFailure { errorMsg = it.message }
                    }
                }) { Text("Check Approval") }
            }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text("Cancel") } },
    )
}
