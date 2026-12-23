package com.vaultor.next.ui

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.ServiceConnection
import android.net.Uri
import android.os.IBinder
import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedContent
import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.clickable
import androidx.compose.material3.Checkbox
import androidx.compose.material3.FilterChip
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.LibraryBooks
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Bookmarks
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.CreateNewFolder
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.Description
import androidx.compose.material.icons.filled.Home
import androidx.compose.material.icons.filled.Label
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material.icons.filled.UploadFile
import androidx.compose.material3.Button
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.NavigationBarItemDefaults
import androidx.compose.material3.NavigationRail
import androidx.compose.material3.NavigationRailItem
import androidx.compose.material3.NavigationRailItemDefaults
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.VerticalDivider
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import com.vaultor.next.editor.EditorWebViewPool
import com.vaultor.next.gateway.CollectionSummary
import com.vaultor.next.gateway.DraftSummary
import com.vaultor.next.gateway.HighlightHit
import com.vaultor.next.gateway.HostProfileStore
import com.vaultor.next.gateway.HostedWorkspaceGateway
import com.vaultor.next.gateway.LibraryView
import com.vaultor.next.gateway.LocalWorkspaceGateway
import com.vaultor.next.gateway.NoteSummary
import com.vaultor.next.gateway.OpenNoteState
import com.vaultor.next.gateway.PairedHostProfile
import com.vaultor.next.gateway.ResourceFilter
import com.vaultor.next.gateway.TagSummary
import com.vaultor.next.gateway.WorkspaceDescriptor
import com.vaultor.next.gateway.WorkspaceGateway
import com.vaultor.next.haptics.VaultorNextHaptics
import com.vaultor.next.hosting.VaultorHostService
import com.vaultor.next.legacy.LegacyInspection
import com.vaultor.next.legacy.LegacyResetManager
import com.vaultor.next.offline.OfflineSyncStore
import com.vaultor.next.offline.PendingSyncOp
import com.vaultor.next.storage.ActivityLogStore
import com.vaultor.next.storage.ActivityStatus
import com.vaultor.next.storage.HostCatalogCache
import com.vaultor.next.storage.LinkedMarkdownStore
import com.vaultor.next.storage.MarkdownCodec
import com.vaultor.next.storage.WorkspaceArchiveManager
import com.vaultor.next.ui.components.StatusTone
import com.vaultor.next.ui.components.VaultorDestinationHeader
import com.vaultor.next.ui.components.VaultorSheet
import com.vaultor.next.ui.components.sceneArrival
import com.vaultor.next.ui.components.VaultorMotionConfig
import com.vaultor.next.ui.screens.ActivityScreen
import com.vaultor.next.ui.screens.BackupExportScreen
import com.vaultor.next.ui.screens.ColorMeaningsScreen
import com.vaultor.next.ui.screens.ConflictReviewScreen
import com.vaultor.next.update.TestUpdateScreen
import com.vaultor.next.ui.screens.HelpAboutScreen
import com.vaultor.next.ui.screens.HighlightsScreen
import com.vaultor.next.ui.screens.HomeScreen
import com.vaultor.next.ui.screens.HostConnectScreen
import com.vaultor.next.ui.screens.LibraryScreen
import com.vaultor.next.BuildConfig
import com.vaultor.next.ui.screens.SyncedLibraryFixtureScreen
import com.vaultor.next.ui.screens.CloudLibraryFixtureScreen
import com.vaultor.next.ui.screens.availableCloudStorage
import com.vaultor.next.ui.screens.GitHubAuthorizationFixtureScreen
import com.vaultor.next.nativebridge.VaultorRust
import com.vaultor.next.ui.screens.GitHubSetupScreen
import com.vaultor.next.ui.screens.LinkedMarkdownScreen
import com.vaultor.next.ui.screens.NoteEditorScreen
import com.vaultor.next.ui.screens.OfflineSyncScreen
import com.vaultor.next.ui.screens.SettingsAndToolsScreen
import com.vaultor.next.ui.screens.VaultorHostScreen
import com.vaultor.next.ui.screens.WorkspacesScreen
import com.vaultor.next.ui.screens.WritingSettingsScreen
import com.vaultor.next.ui.theme.LocalVaultorColors
import com.vaultor.next.ui.theme.AppAccent
import com.vaultor.next.ui.theme.ThemeMode
import com.vaultor.next.ui.theme.VaultorPreferences
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.util.UUID

enum class AppTab(val label: String) {
    Home("Home"),
    Library("Library"),
    Highlights("Highlights"),
    More("Settings"),
}

sealed interface AppRoute {
    data object RootTabs : AppRoute
    data object Workspaces : AppRoute
    data class ColorMeanings(val workspaceKey: String) : AppRoute
    data object HostConnect : AppRoute
    data object OfflineSync : AppRoute
    data class ConflictReview(val op: PendingSyncOp) : AppRoute
    data object AndroidHost : AppRoute
    data object WritingSettings : AppRoute
    data class SyncedLibraryFixture(
        val workspaceId: String,
        val workspaceUuid: String,
        val mockGithub: Boolean,
    ) : AppRoute
    data class GitHubAuthorizationFixture(val workspaceId: String, val workspaceUuid: String) : AppRoute
    data class GitHubSetup(val workspaceId: String, val lease: Long, val disposable: Boolean, val setup: Boolean = false) : AppRoute
    data class CloudStorageSetup(val workspaceId: String, val lease: Long) : AppRoute
    data object LinkedMarkdown : AppRoute
    data object BackupExport : AppRoute
    data object Activity : AppRoute
    data object HelpAbout : AppRoute
    data object TestUpdates : AppRoute
}

@Composable
fun VaultorNextApp(
    appScope: CoroutineScope,
    prefs: VaultorPreferences,
    localGateway: LocalWorkspaceGateway,
    hostedGateway: HostedWorkspaceGateway,
    profileStore: HostProfileStore,
    offlineStore: OfflineSyncStore,
    webPool: EditorWebViewPool,
    haptics: VaultorNextHaptics,
    theme: ThemeMode,
    onThemeChange: (ThemeMode) -> Unit,
    appAccent: AppAccent,
    motionConfig: VaultorMotionConfig,
    reducedMotionOverride: Boolean,
    onReducedMotionToggle: (Boolean) -> Unit,
    onAppAccentChange: (AppAccent) -> Unit,
    legacyExportStatus: String? = null,
    onExportLegacyBackup: () -> Unit = {},
    notificationPermissionGranted: Boolean = true,
    notificationPermissionRequested: Boolean = false,
    onRequestNotificationPermission: () -> Unit = {},
    onLaunchLinkedMarkdownPicker: ((Uri?) -> Unit) -> Unit = { it(null) },
    onLaunchExportMarkdown: (suggestedName: String, (Uri?) -> Unit) -> Unit = { _, cb -> cb(null) },
    onLaunchImportMarkdown: ((Uri?) -> Unit) -> Unit = { it(null) },
    onLaunchWorkspaceBackup: (suggestedName: String, (Uri?) -> Unit) -> Unit = { _, cb -> cb(null) },
    onLaunchWorkspaceRestore: ((Uri?) -> Unit) -> Unit = { it(null) },
) {
    val context = LocalContext.current
    val view = LocalView.current
    val uiScope = rememberCoroutineScope()
    val c = LocalVaultorColors.current
    val syncedFixtureAvailable = BuildConfig.DEBUG && BuildConfig.SYNCED_LIBRARY_FIXTURE
    val syncedLibraryAvailable = remember {
        runCatching { VaultorRust.nativeGitHubSetupAvailable() }.getOrDefault(false)
    } || syncedFixtureAvailable
    val cloudStorageAvailable = remember(context) { availableCloudStorage(context).isNotEmpty() }

    var legacyState by remember { mutableStateOf(LegacyResetManager.inspect(context)) }
    if (!legacyState.markerCompleted && legacyState.legacyArtifactsPresent) {
        LegacyConsentGate(
            inspection = legacyState,
            exportStatus = legacyExportStatus,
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

    val hostCatalogCache = remember { HostCatalogCache(context) }
    val activityStore = remember { ActivityLogStore(context) }
    val linkedStore = remember { LinkedMarkdownStore(context) }

    var hapticsEnabled by remember { mutableStateOf(prefs.hapticsEnabled) }
    var writingLiveEnabled by remember { mutableStateOf(prefs.writingLiveEnabled) }
    var writingMode by remember { mutableStateOf(prefs.writingMode) }
    var writingDialect by remember { mutableStateOf(prefs.writingDialect) }

    var tab by remember { mutableStateOf(AppTab.Library) }
    val routeStack = remember { mutableStateListOf<AppRoute>(AppRoute.RootTabs) }
    var routeDepthIncreasing by remember { mutableStateOf(true) }

    var localWorkspaces by remember { mutableStateOf(localGateway.listLocalWorkspaces()) }
    var cachedHosted by remember { mutableStateOf(hostCatalogCache.listCachedWorkspaces()) }
    var savedHosts by remember { mutableStateOf(profileStore.list()) }
    var activeWorkspace by remember { mutableStateOf(localWorkspaces.first()) }
    var workspaceReady by remember { mutableStateOf(false) }

    var notes by remember { mutableStateOf<List<NoteSummary>>(emptyList()) }
    var collections by remember { mutableStateOf<List<CollectionSummary>>(emptyList()) }
    var tags by remember { mutableStateOf<List<TagSummary>>(emptyList()) }
    var drafts by remember { mutableStateOf<List<DraftSummary>>(emptyList()) }
    var filter by remember { mutableStateOf(ResourceFilter()) }
    var selectedLibraryIds by remember { mutableStateOf<Set<String>>(emptySet()) }
    var organizeTarget by remember { mutableStateOf<OpenNoteState?>(null) }

    var openNote by remember { mutableStateOf<OpenNoteState?>(null) }
    var returningFromPhoneEditor by remember { mutableStateOf(false) }
    var openHighlightTarget by remember { mutableStateOf<Triple<String, String, Int>?>(null) }
    var openOriginLabel by remember { mutableStateOf<String?>(null) }

    var switchingTargetName by remember { mutableStateOf<String?>(null) }
    var switchError by remember { mutableStateOf<String?>(null) }
    var hostedRefreshBusy by remember { mutableStateOf(false) }
    var hostedRefreshError by remember { mutableStateOf<String?>(null) }
    var showOnboardingCard by remember { mutableStateOf(!prefs.onboardingCompleted) }

    var showNewCollection by remember(activeWorkspace.id, tab) { mutableStateOf(false) }
    var showNewTag by remember(activeWorkspace.id, tab) { mutableStateOf(false) }
    var highlightsRefreshNonce by remember { mutableIntStateOf(0) }
    var activityEntries by remember { mutableStateOf(activityStore.list()) }
    var linkedSourcesCount by remember { mutableIntStateOf(linkedStore.listSources().size) }
    var pendingOps by remember { mutableStateOf(offlineStore.listPending()) }

    var hostRunning by remember { mutableStateOf(false) }
    var statusMessage by remember { mutableStateOf<String?>(null) }
    var statusTone by remember { mutableStateOf(StatusTone.Accent) }

    fun pushRoute(route: AppRoute) {
        if (routeStack.lastOrNull() != route) {
            routeDepthIncreasing = true
            routeStack.add(route)
        }
    }

    fun popRoute() {
        if (routeStack.size > 1) {
            routeDepthIncreasing = false
            routeStack.removeAt(routeStack.lastIndex)
        }
    }

    fun activeGateway(): WorkspaceGateway =
        if (activeWorkspace.isHosted) hostedGateway else localGateway

    fun refreshActivityAndOffline() {
        pendingOps = offlineStore.listPending()
        activityEntries = activityStore.list()
        linkedSourcesCount = linkedStore.listSources().size
    }

    // Track real host service status without creating duplicate control toggles
    DisposableEffect(routeStack.lastOrNull()) {
        val conn = object : ServiceConnection {
            override fun onServiceConnected(name: ComponentName?, binder: IBinder?) {
                val svc = (binder as? VaultorHostService.LocalBinder)?.service()
                hostRunning = svc?.currentStatus != null
            }

            override fun onServiceDisconnected(name: ComponentName?) {
                hostRunning = false
            }
        }
        context.bindService(Intent(context, VaultorHostService::class.java), conn, Context.BIND_AUTO_CREATE)
        onDispose { runCatching { context.unbindService(conn) } }
    }

    suspend fun loadCatalogAndNotesFor(desc: WorkspaceDescriptor, f: ResourceFilter): Triple<List<CollectionSummary>, List<TagSummary>, List<DraftSummary>> {
        return withContext(Dispatchers.IO) {
            val gw = if (desc.isHosted) {
                val p = profileStore.list().firstOrNull { it.hostId == desc.hostId }
                    ?: error("Host profile missing for ${desc.name}")
                hostedGateway.attachProfile(p)
                hostedGateway
            } else {
                localGateway
            }
            gw.openWorkspace(desc)
            val cols = gw.listCollections()
            val tgs = gw.listTags()
            val dfs = gw.listDrafts()
            val noteRows = gw.listNotes(f)
            notes = noteRows
            Triple(cols, tgs, dfs)
        }
    }

    suspend fun reloadActiveWorkspaceData(currentFilter: ResourceFilter = filter) {
        val (cols, tgs, dfs) = loadCatalogAndNotesFor(activeWorkspace, currentFilter)
        collections = cols
        tags = tgs
        drafts = dfs
        highlightsRefreshNonce++
        refreshActivityAndOffline()
    }

    fun switchToWorkspace(target: WorkspaceDescriptor) {
        if (target.id == activeWorkspace.id && workspaceReady) {
            if (routeStack.lastOrNull() == AppRoute.Workspaces) popRoute()
            return
        }
        switchingTargetName = target.name
        switchError = null
        uiScope.launch {
            try {
                val nextFilter = ResourceFilter()
                val (cols, tgs, dfs) = loadCatalogAndNotesFor(target, nextFilter)
                activeWorkspace = target
                prefs.activeWorkspaceId = target.id
                filter = nextFilter
                openNote = null
                openHighlightTarget = null
                collections = cols
                tags = tgs
                drafts = dfs
                workspaceReady = true
                switchingTargetName = null
                highlightsRefreshNonce++
                if (routeStack.lastOrNull() == AppRoute.Workspaces) popRoute()
            } catch (ce: CancellationException) {
                throw ce
            } catch (err: Throwable) {
                switchingTargetName = null
                switchError = err.message ?: "Unable to switch to ${target.name}"
                statusTone = StatusTone.Error
                statusMessage = switchError
            }
        }
    }

    fun refreshAllHosts() {
        if (savedHosts.isEmpty() || hostedRefreshBusy) return
        hostedRefreshBusy = true
        hostedRefreshError = null
        uiScope.launch {
            try {
                withContext(Dispatchers.IO) {
                    savedHosts.forEach { host ->
                        val spaces = hostedGateway.listHostWorkspaces(host)
                        hostCatalogCache.replaceForHost(host.hostId, spaces)
                    }
                }
                cachedHosted = hostCatalogCache.listCachedWorkspaces()
            } catch (ce: CancellationException) {
                throw ce
            } catch (err: Throwable) {
                hostedRefreshError = err.message ?: "Could not reach paired host"
            } finally {
                hostedRefreshBusy = false
            }
        }
    }

    // Initial workspace load & background host catalog refresh
    LaunchedEffect(Unit) {
        workspaceReady = false
        try {
            reloadActiveWorkspaceData(filter)
            localWorkspaces = withContext(Dispatchers.IO) { localGateway.listLocalWorkspaces() }
            workspaceReady = true
        } catch (ce: CancellationException) {
            throw ce
        } catch (err: Throwable) {
            statusTone = StatusTone.Error
            statusMessage = err.message ?: "Failed to open workspace"
            workspaceReady = true
        }
        if (savedHosts.isNotEmpty()) {
            refreshAllHosts()
        }
    }

    LaunchedEffect(filter) {
        if (workspaceReady) {
            try {
                notes = withContext(Dispatchers.IO) { activeGateway().listNotes(filter) }
            } catch (ce: CancellationException) {
                throw ce
            } catch (err: Throwable) {
                statusTone = StatusTone.Error
                statusMessage = err.message
            }
        }
    }

    fun openNoteById(
        id: String,
        originLabel: String? = null,
        hlTarget: Triple<String, String, Int>? = null,
    ) {
        uiScope.launch {
            try {
                openHighlightTarget = hlTarget
                openOriginLabel = originLabel
                openNote = withContext(Dispatchers.IO) { activeGateway().readNote(id) }
            } catch (ce: CancellationException) {
                throw ce
            } catch (err: Throwable) {
                statusTone = StatusTone.Error
                statusMessage = err.message ?: "Note unavailable"
            }
        }
    }

    fun importMarkdown() {
        onLaunchImportMarkdown { uri ->
            if (uri == null) return@onLaunchImportMarkdown
            appScope.launch {
                runCatching {
                    val (title, doc) = withContext(Dispatchers.IO) {
                        val md = context.contentResolver.openInputStream(uri)?.use {
                            it.readBytes().toString(Charsets.UTF_8)
                        } ?: error("Unable to read Markdown file")
                        MarkdownCodec.markdownToTiptap(md)
                    }
                    withContext(Dispatchers.IO) {
                        val created = activeGateway().createNote(title, null)
                        activeGateway().saveNote(
                            created.id,
                            created.revision,
                            UUID.randomUUID().toString(),
                            1L,
                            UUID.randomUUID().toString(),
                            title,
                            doc,
                        )
                    }
                    activityStore.record("Import", title, "Imported Markdown note into ${activeWorkspace.name}.", ActivityStatus.Success)
                    reloadActiveWorkspaceData(filter)
                    title
                }.onSuccess { title ->
                    statusTone = StatusTone.Success
                    statusMessage = "Imported \"$title\"."
                }.onFailure { err ->
                    activityStore.record("Import", "Markdown", err.message ?: "Import failed", ActivityStatus.Failed)
                    refreshActivityAndOffline()
                    statusTone = StatusTone.Error
                    statusMessage = err.message ?: "Import failed"
                }
            }
        }
    }

    fun createNewNoteIn(collectionId: String?) {
        uiScope.launch {
            try {
                val created = withContext(Dispatchers.IO) {
                    activeGateway().createNote("Note ${notes.size + 1}", collectionId)
                }
                openHighlightTarget = null
                openOriginLabel = null
                openNote = created
            } catch (ce: CancellationException) {
                throw ce
            } catch (err: Throwable) {
                statusTone = StatusTone.Error
                statusMessage = err.message ?: "Could not create note"
            }
        }
    }

    fun exportNoteToMarkdown(title: String, doc: org.json.JSONObject) {
        val safeName = title.trim().ifBlank { "note" }.replace(Regex("[^a-zA-Z0-9._-]"), "_") + ".md"
        onLaunchExportMarkdown(safeName) { uri ->
            if (uri == null) return@onLaunchExportMarkdown
            appScope.launch {
                runCatching {
                    val md = MarkdownCodec.tiptapToMarkdown(title, doc)
                    withContext(Dispatchers.IO) {
                        context.contentResolver.openOutputStream(uri)?.use {
                            it.write(md.toByteArray(Charsets.UTF_8))
                        } ?: error("Unable to open destination file")
                    }
                    activityStore.record("Export", title, "Exported Markdown document ($safeName).", ActivityStatus.Success)
                }.onSuccess {
                    refreshActivityAndOffline()
                    statusTone = StatusTone.Success
                    statusMessage = "Exported Markdown for \"$title\"."
                }.onFailure { err ->
                    activityStore.record("Export", title, err.message ?: "Export failed", ActivityStatus.Failed)
                    refreshActivityAndOffline()
                    statusTone = StatusTone.Error
                    statusMessage = err.message ?: "Markdown export failed"
                }
            }
        }
    }

    BackHandler(enabled = routeStack.size > 1 && openNote == null) {
        popRoute()
    }

    val currentRoute = routeStack.lastOrNull() ?: AppRoute.RootTabs
    val hostsById = savedHosts.associateBy { it.hostId }

    BoxWithConstraints(
        modifier = Modifier
            .fillMaxSize()
            .background(c.canvas),
    ) {
        val isWideTwoPane = maxWidth >= 840.dp
        val useNavRail = maxWidth >= 600.dp
        val activeOpen = openNote

        if (!isWideTwoPane && activeOpen != null) {
            Box(Modifier.fillMaxSize().then(motionConfig.sceneArrival(activeOpen.id, 28.dp))) {
                key(activeOpen.id) {
                    NoteEditorScreen(
                        note = activeOpen,
                        workspaceId = activeWorkspace.id,
                        workspaceName = activeWorkspace.name,
                        isHostedWorkspace = activeWorkspace.isHosted,
                        theme = theme,
                        pool = webPool,
                        appScope = appScope,
                        collections = collections,
                        tags = tags,
                        libraryNotes = notes,
                        haptics = haptics,
                        originLabel = openOriginLabel,
                        initialHighlightColor = prefs.lastHighlightColor,
                        initialTextColor = prefs.lastTextColor,
                        writingLiveDefault = writingLiveEnabled,
                        writingModePref = writingMode,
                        writingDialectPref = writingDialect,
                        onPersistPreferencesColors = { hl, tc ->
                            prefs.lastHighlightColor = hl
                            prefs.lastTextColor = tc
                        },
                        onBack = {
                            returningFromPhoneEditor = true
                            openNote = null
                            openHighlightTarget = null
                            openOriginLabel = null
                            uiScope.launch {
                                runCatching { reloadActiveWorkspaceData(filter) }
                            }
                        },
                        onSave = { nid, rev, tok, seq, opId, ttl, doc ->
                            withContext(Dispatchers.IO) {
                                activeGateway().saveNote(nid, rev, tok, seq, opId, ttl, doc)
                            }.also {
                                pendingOps = offlineStore.listPending()
                            }
                        },
                        onSavedSuccess = { _, _ ->
                            highlightsRefreshNonce++
                        },
                        onOpenLinkedNote = { targetId -> openNoteById(targetId) },
                        onTogglePin = { n ->
                            uiScope.launch {
                                runCatching {
                                    withContext(Dispatchers.IO) { activeGateway().setPinned(n.id, n.revision, !n.pinned) }
                                    openNote = withContext(Dispatchers.IO) { activeGateway().readNote(n.id) }
                                }
                            }
                        },
                        onToggleMembership = { n, colId, member ->
                            uiScope.launch {
                                runCatching {
                                    withContext(Dispatchers.IO) { activeGateway().setMembership(n.id, n.revision, colId, member) }
                                    openNote = withContext(Dispatchers.IO) { activeGateway().readNote(n.id) }
                                }
                            }
                        },
                        onToggleTag = { n, tagId, assigned ->
                            uiScope.launch {
                                runCatching {
                                    withContext(Dispatchers.IO) { activeGateway().setTag(n.id, n.revision, tagId, assigned) }
                                    openNote = withContext(Dispatchers.IO) { activeGateway().readNote(n.id) }
                                }
                            }
                        },
                        onMoveToTrash = { n ->
                            uiScope.launch {
                                runCatching {
                                    withContext(Dispatchers.IO) { activeGateway().setTrashed(n.id, n.revision, true) }
                                    openNote = null
                                    openHighlightTarget = null
                                    openOriginLabel = null
                                    reloadActiveWorkspaceData(filter)
                                    haptics.emit(view, VaultorNextHaptics.SemanticEvent.DESTRUCTIVE)
                                }
                            }
                        },
                        onSaveCopy = { copyTitle, copyDoc ->
                            withContext(Dispatchers.IO) {
                                val copy = activeGateway().createNote(copyTitle, null)
                                activeGateway().saveNote(
                                    copy.id,
                                    copy.revision,
                                    UUID.randomUUID().toString(),
                                    1L,
                                    UUID.randomUUID().toString(),
                                    copyTitle,
                                    copyDoc,
                                )
                                openNote = activeGateway().readNote(copy.id)
                            }
                        },
                        onExportMarkdown = { n -> exportNoteToMarkdown(n.title, n.content) },
                        onImportImage = { fname, bytes ->
                            withContext(Dispatchers.IO) { activeGateway().importImage(fname, bytes) }
                        },
                        onReadMedia = { mediaId ->
                            withContext(Dispatchers.IO) {
                                activeGateway().readMedia(mediaId)
                            }
                        },
                        onLoadWritingData = { nid ->
                            withContext(Dispatchers.IO) { activeGateway().loadWritingData(nid) }
                        },
                        onAddDictionaryWord = { w ->
                            withContext(Dispatchers.IO) { activeGateway().addDictionaryWord(w) }
                        },
                        onIgnoreLintHash = { nid, h ->
                            withContext(Dispatchers.IO) { activeGateway().ignoreWritingHash(nid, h) }
                        },
                        onOpenFullHighlightsForNote = {
                            openNote = null
                            tab = AppTab.Highlights
                        },
                        onOpenConflictReview = {
                            openNote = null
                            pushRoute(AppRoute.OfflineSync)
                        },
                        initialHighlightId = openHighlightTarget?.first,
                        initialBlockPath = openHighlightTarget?.second,
                        initialOccurrenceIdx = openHighlightTarget?.third ?: 0,
                        showBackButton = true,
                    )
                }
            }
            return@BoxWithConstraints
        }

        AnimatedContent(
            targetState = currentRoute,
            modifier = motionConfig.sceneArrival(
                "phone editor return", (-22).dp, enabled = !isWideTwoPane && returningFromPhoneEditor,
            ),
            transitionSpec = {
                if (targetState == AppRoute.RootTabs && initialState == AppRoute.RootTabs) {
                    motionConfig.tabContentTransform()
                } else if (routeDepthIncreasing) {
                    motionConfig.sharedAxisForwardTransform()
                } else {
                    motionConfig.sharedAxisBackTransform()
                }
            },
            label = "app_route_transition",
        ) { route ->
            when (route) {
                is AppRoute.Workspaces -> WorkspacesScreen(
                    activeWorkspace = activeWorkspace,
                    localWorkspaces = localWorkspaces,
                    hostedWorkspaces = cachedHosted.map { it.workspace },
                    savedHosts = savedHosts,
                    hostedRefreshBusy = hostedRefreshBusy,
                    hostedRefreshError = hostedRefreshError,
                    pendingOfflineByWorkspace = pendingOps.groupingBy { "hosted:${it.hostId}:${it.workspaceId}" }.eachCount(),
                    switchingTargetName = switchingTargetName,
                    switchError = switchError,
                    showOnboardingCard = showOnboardingCard,
                    onDismissOnboarding = {
                        showOnboardingCard = false
                        prefs.onboardingCompleted = true
                    },
                    onSelectWorkspace = { switchToWorkspace(it) },
                    onCreateLocalWorkspace = { name ->
                        uiScope.launch {
                            runCatching {
                                withContext(Dispatchers.IO) { localGateway.createLocalWorkspace(name) }
                            }.onSuccess { created ->
                                localWorkspaces = withContext(Dispatchers.IO) { localGateway.listLocalWorkspaces() }
                                switchToWorkspace(created)
                            }.onFailure { err ->
                                switchError = err.message
                            }
                        }
                    },
                    onRefreshHosts = { refreshAllHosts() },
                    onConnectHost = {
                        popRoute()
                        pushRoute(AppRoute.HostConnect)
                    },
                    onBack = { popRoute() },
                )

                is AppRoute.ColorMeanings -> ColorMeaningsScreen(
                    gateway = activeGateway(),
                    canWrite = activeWorkspace.canWrite,
                    onBack = {
                        highlightsRefreshNonce++
                        popRoute()
                    },
                )

                is AppRoute.HostConnect -> HostConnectScreen(
                    hostedGateway = hostedGateway,
                    profileStore = profileStore,
                    savedHosts = savedHosts,
                    cachedWorkspaces = cachedHosted.map { it.workspace },
                    pendingOps = pendingOps,
                    onHostsChanged = { updated ->
                        val removedIds = savedHosts.map { it.hostId }.toSet() - updated.map { it.hostId }.toSet()
                        removedIds.forEach { hostCatalogCache.removeHost(it) }
                        savedHosts = updated
                        cachedHosted = hostCatalogCache.listCachedWorkspaces()
                        refreshActivityAndOffline()
                    },
                    onWorkspacesDiscovered = { host, wss ->
                        hostCatalogCache.replaceForHost(host.hostId, wss)
                        cachedHosted = hostCatalogCache.listCachedWorkspaces()
                        activityStore.record("Host", host.label, "Refreshed ${wss.size} shared workspace(s).", ActivityStatus.Success)
                        refreshActivityAndOffline()
                    },
                    onSelectWorkspace = { ws ->
                        popRoute()
                        switchToWorkspace(ws)
                    },
                    onBack = { popRoute() },
                )

                is AppRoute.OfflineSync -> OfflineSyncScreen(
                    hostedGateway = hostedGateway,
                    profileStore = profileStore,
                    offlineStore = offlineStore,
                    drafts = drafts,
                    onReviewConflict = { op -> pushRoute(AppRoute.ConflictReview(op)) },
                    onOpenDraftNote = { nid ->
                        popRoute()
                        tab = AppTab.Library
                        openNoteById(nid)
                    },
                    onSyncedNote = { msg ->
                        activityStore.record("Sync", "Offline Queue", msg, ActivityStatus.Success)
                        refreshActivityAndOffline()
                        uiScope.launch { runCatching { reloadActiveWorkspaceData(filter) } }
                    },
                    onBack = {
                        refreshActivityAndOffline()
                        popRoute()
                    },
                )

                is AppRoute.ConflictReview -> ConflictReviewScreen(
                    op = route.op,
                    hostLabel = hostsById[route.op.hostId]?.label ?: "Remote host",
                    hostedGateway = hostedGateway,
                    profileStore = profileStore,
                    offlineStore = offlineStore,
                    onResolved = { summary ->
                        activityStore.record("Conflict", route.op.title, summary, ActivityStatus.Success)
                        refreshActivityAndOffline()
                        statusTone = StatusTone.Success
                        statusMessage = summary
                        popRoute()
                        uiScope.launch { runCatching { reloadActiveWorkspaceData(filter) } }
                    },
                    onBack = { popRoute() },
                )

                is AppRoute.AndroidHost -> VaultorHostScreen(
                    localWorkspaces = localWorkspaces,
                    activeWorkspace = activeWorkspace,
                    notificationPermissionGranted = notificationPermissionGranted,
                    notificationPermissionRequested = notificationPermissionRequested,
                    onRequestNotificationPermission = onRequestNotificationPermission,
                    onBack = { popRoute() },
                )

                is AppRoute.WritingSettings -> WritingSettingsScreen(
                    liveEnabled = writingLiveEnabled,
                    onLiveEnabledChange = {
                        writingLiveEnabled = it
                        prefs.writingLiveEnabled = it
                    },
                    mode = writingMode,
                    dialect = writingDialect,
                    onUpdatePrefs = { nextMode, nextDialect ->
                        writingMode = nextMode
                        writingDialect = nextDialect
                        prefs.writingMode = nextMode
                        prefs.writingDialect = nextDialect
                    },
                    gateway = activeGateway(),
                    activeWorkspace = activeWorkspace,
                    onBack = { popRoute() },
                )

                is AppRoute.SyncedLibraryFixture -> {
                    if (activeWorkspace.id == route.workspaceId) {
                        key(route.workspaceUuid) {
                            SyncedLibraryFixtureScreen(route.workspaceUuid, route.mockGithub, onBack = { popRoute() })
                        }
                    }
                }

                is AppRoute.GitHubAuthorizationFixture -> {
                    if (activeWorkspace.id == route.workspaceId) {
                        key(route.workspaceUuid) {
                            GitHubAuthorizationFixtureScreen(route.workspaceUuid, onBack = { popRoute() })
                        }
                    }
                }

                is AppRoute.CloudStorageSetup -> {
                    val workspaceUuid = localGateway.nativeWorkspaceIdentity(route.workspaceId)
                    if (activeWorkspace.id == route.workspaceId && workspaceUuid != null &&
                        BuildConfig.DEBUG && BuildConfig.CLOUD_PROVIDER_FIXTURE) {
                        key(route.lease) {
                            CloudLibraryFixtureScreen(route.lease, workspaceUuid, onBack = { popRoute() }, githubAvailable = syncedLibraryAvailable, openGitHub = {
                                pushRoute(AppRoute.GitHubSetup(route.workspaceId, route.lease, disposable = syncedFixtureAvailable, setup = true))
                            })
                        }
                    }
                }

                is AppRoute.GitHubSetup -> {
                    if (activeWorkspace.id == route.workspaceId) {
                        key(route.lease, route.disposable) {
                            GitHubSetupScreen(route.lease, route.disposable, theme, webPool, appScope, haptics, route.setup, onBack = { popRoute() })
                        }
                    }
                }

                is AppRoute.LinkedMarkdown -> LinkedMarkdownScreen(
                    linkedStore = linkedStore,
                    onPickMarkdownFile = onLaunchLinkedMarkdownPicker,
                    onImportMarkdownIntoWorkspace = { importTitle, mdText ->
                        uiScope.launch {
                            runCatching {
                                val (parsedTitle, parsedDoc) = MarkdownCodec.markdownToTiptap(mdText)
                                val useTitle = if (parsedTitle == "Imported Note" && importTitle.isNotBlank()) importTitle else parsedTitle
                                withContext(Dispatchers.IO) {
                                    val created = activeGateway().createNote(useTitle, null)
                                    activeGateway().saveNote(
                                        created.id,
                                        created.revision,
                                        UUID.randomUUID().toString(),
                                        1L,
                                        UUID.randomUUID().toString(),
                                        useTitle,
                                        parsedDoc,
                                    )
                                }
                                activityStore.record("Import", useTitle, "Saved linked Markdown copy to ${activeWorkspace.name}.", ActivityStatus.Success)
                                reloadActiveWorkspaceData(filter)
                            }.onSuccess {
                                statusTone = StatusTone.Success
                                statusMessage = "Saved Markdown copy to ${activeWorkspace.name}."
                                popRoute()
                                tab = AppTab.Library
                            }.onFailure { err ->
                                statusTone = StatusTone.Error
                                statusMessage = err.message
                            }
                        }
                    },
                    onRecordActivity = { cat, ttl, det, st ->
                        activityStore.record(cat, ttl, det, st)
                        refreshActivityAndOffline()
                    },
                    onBack = {
                        refreshActivityAndOffline()
                        popRoute()
                    },
                )

                is AppRoute.BackupExport -> BackupExportScreen(
                    activeWorkspace = activeWorkspace,
                    onExportBackup = {
                        val sourceWorkspace = activeWorkspace
                        val stamp = sourceWorkspace.name.replace(Regex("[^a-zA-Z0-9._-]"), "_")
                        onLaunchWorkspaceBackup("$stamp-backup.zip") { uri ->
                            if (uri == null) return@onLaunchWorkspaceBackup
                            appScope.launch {
                                runCatching {
                                    val res = withContext(Dispatchers.IO) {
                                        context.contentResolver.openOutputStream(uri)?.use { out ->
                                            localGateway.withIndependentSession { session ->
                                                WorkspaceArchiveManager.exportWorkspaceZip(session, sourceWorkspace, out)
                                            }
                                        } ?: error("Unable to open ZIP destination")
                                    }
                                    activityStore.record("Backup", res.workspaceName, "Backed up ${res.noteCount} notes and ${res.collectionCount} collections.", ActivityStatus.Success)
                                    res
                                }.onSuccess { res ->
                                    refreshActivityAndOffline()
                                    statusTone = StatusTone.Success
                                    statusMessage = "Exported ${res.noteCount} notes from ${res.workspaceName}."
                                }.onFailure { err ->
                                    activityStore.record("Backup", sourceWorkspace.name, err.message ?: "Backup failed", ActivityStatus.Failed)
                                    refreshActivityAndOffline()
                                    statusTone = StatusTone.Error
                                    statusMessage = err.message ?: "Backup failed"
                                }
                            }
                        }
                    },
                    onRestoreBackup = {
                        onLaunchWorkspaceRestore { uri ->
                            if (uri == null) return@onLaunchWorkspaceRestore
                            appScope.launch {
                                runCatching {
                                    val res = withContext(Dispatchers.IO) {
                                        context.contentResolver.openInputStream(uri)?.use { inp ->
                                            WorkspaceArchiveManager.restoreAsNewWorkspace(localGateway, inp)
                                        } ?: error("Unable to read backup archive")
                                    }
                                    localWorkspaces = withContext(Dispatchers.IO) { localGateway.listLocalWorkspaces() }
                                    activityStore.record("Restore", res.workspace.name, "Restored ${res.noteCount} notes as a new local workspace.", ActivityStatus.Success)
                                    res
                                }.onSuccess { res ->
                                    refreshActivityAndOffline()
                                    statusTone = StatusTone.Success
                                    statusMessage = "Restored backup to \"${res.workspace.name}\"."
                                }.onFailure { err ->
                                    activityStore.record("Restore", "ZIP Archive", err.message ?: "Restore failed", ActivityStatus.Failed)
                                    refreshActivityAndOffline()
                                    statusTone = StatusTone.Error
                                    statusMessage = err.message ?: "Restore failed"
                                }
                            }
                        }
                    },
                    onImportMarkdown = ::importMarkdown,
                    onBack = { popRoute() },
                )

                is AppRoute.Activity -> ActivityScreen(
                    entries = activityEntries,
                    onClear = {
                        activityStore.clear()
                        refreshActivityAndOffline()
                    },
                    onBack = { popRoute() },
                )

                is AppRoute.TestUpdates -> TestUpdateScreen(onBack = { popRoute() })

                is AppRoute.HelpAbout -> HelpAboutScreen(onBack = { popRoute() })

                is AppRoute.RootTabs -> {
                    Row(Modifier.fillMaxSize()) {
                        if (useNavRail) {
                            NavigationRail(
                                containerColor = c.contentSurface,
                                contentColor = c.primaryText,
                            ) {
                                Spacer(Modifier.height(12.dp))
                                AppTab.entries.forEach { dest ->
                                    NavigationRailItem(
                                        selected = tab == dest,
                                        onClick = { tab = dest },
                                        icon = { TabIcon(dest) },
                                        label = { Text(dest.label, style = MaterialTheme.typography.labelSmall) },
                                        colors = NavigationRailItemDefaults.colors(
                                            selectedIconColor = c.accent,
                                            selectedTextColor = c.accent,
                                            indicatorColor = c.accentContainer,
                                            unselectedIconColor = c.secondaryText,
                                            unselectedTextColor = c.secondaryText,
                                        ),
                                    )
                                }
                            }
                            VerticalDivider(color = c.divider, thickness = 0.75.dp)
                        }

                        val scopedOps = pendingOps.filter { op ->
                            activeWorkspace.id == "hosted:${op.hostId}:${op.workspaceId}"
                        }
                        val destinationHeader: @Composable (AppTab) -> Unit = { destination ->
                            if (destination != AppTab.More) {
                                var libOverflowOpen by remember { mutableStateOf(false) }
                                val badgeLabel = when {
                                    !workspaceReady -> "Opening…"
                                    scopedOps.any { it.status != PendingSyncOp.STATUS_PENDING } -> "Conflict"
                                    scopedOps.isNotEmpty() -> "${scopedOps.size} pending"
                                    activeWorkspace.isHosted -> "Hosted"
                                    else -> "On device"
                                }
                                val badgeTone = when {
                                    !workspaceReady -> StatusTone.Neutral
                                    scopedOps.any { it.status != PendingSyncOp.STATUS_PENDING } -> StatusTone.Error
                                    scopedOps.isNotEmpty() -> StatusTone.Warning
                                    activeWorkspace.isHosted -> StatusTone.Accent
                                    else -> StatusTone.Success
                                }
                                VaultorDestinationHeader(
                                    title = destination.label,
                                    workspaceName = activeWorkspace.name,
                                    statusLabel = badgeLabel,
                                    statusTone = badgeTone,
                                    onWorkspaceClick = { pushRoute(AppRoute.Workspaces) },
                                    onStatusClick = {
                                        if (scopedOps.isNotEmpty()) pushRoute(AppRoute.OfflineSync)
                                        else pushRoute(AppRoute.Workspaces)
                                    },
                                    actions = {
                                        if (destination != AppTab.Highlights && workspaceReady && activeWorkspace.canWrite) {
                                            IconButton(
                                                onClick = {
                                                    createNewNoteIn(if (destination == AppTab.Library) filter.collectionId else null)
                                                },
                                                modifier = Modifier.testTag("btn_new_note"),
                                            ) {
                                                Icon(Icons.Default.Add, contentDescription = "New note", tint = c.accent)
                                            }
                                        }
                                        if (destination == AppTab.Library) {
                                            Box {
                                                IconButton(onClick = { libOverflowOpen = true }) {
                                                    Icon(Icons.Default.MoreVert, contentDescription = "Library options", tint = c.primaryText)
                                                }
                                                DropdownMenu(
                                                    expanded = libOverflowOpen,
                                                    onDismissRequest = { libOverflowOpen = false },
                                                    modifier = Modifier.background(c.overlaySurface),
                                                ) {
                                                    if (activeWorkspace.canWrite) {
                                                        DropdownMenuItem(
                                                            text = { Text("New collection") },
                                                            leadingIcon = { Icon(Icons.Default.CreateNewFolder, null) },
                                                            onClick = { libOverflowOpen = false; showNewCollection = true },
                                                        )
                                                        DropdownMenuItem(
                                                            text = { Text("New tag") },
                                                            leadingIcon = { Icon(Icons.Default.Label, null) },
                                                            onClick = { libOverflowOpen = false; showNewTag = true },
                                                        )
                                                        DropdownMenuItem(
                                                            text = { Text("Import Markdown") },
                                                            leadingIcon = { Icon(Icons.Default.UploadFile, null) },
                                                            onClick = { libOverflowOpen = false; importMarkdown() },
                                                        )
                                                    }
                                                    if (workspaceReady && !activeWorkspace.isHosted && (syncedLibraryAvailable || cloudStorageAvailable)) {
                                                        DropdownMenuItem(
                                                            text = { Text("Synced Library setup") },
                                                            onClick = {
                                                                libOverflowOpen = false
                                                                val workspaceId = activeWorkspace.id
                                                                localGateway.nativeWorkspaceLease(workspaceId)?.let { lease ->
                                                                    if (cloudStorageAvailable) {
                                                                        pushRoute(AppRoute.CloudStorageSetup(workspaceId, lease))
                                                                    } else {
                                                                        pushRoute(AppRoute.GitHubSetup(workspaceId, lease, disposable = syncedFixtureAvailable, setup = true))
                                                                    }
                                                                }
                                                            },
                                                        )
                                                    }
                                                    if (BuildConfig.DEBUG && BuildConfig.SYNCED_LIBRARY_FIXTURE && workspaceReady && !activeWorkspace.isHosted) {
                                                        for ((title, mockGithub) in listOf(
                                                            "Synced Library fixture" to false,
                                                            "Synced Library GitHub fixture" to true,
                                                        )) {
                                                            DropdownMenuItem(
                                                                text = { Text(title) },
                                                                onClick = {
                                                                    libOverflowOpen = false
                                                                    val workspaceId = activeWorkspace.id
                                                                    localGateway.nativeWorkspaceIdentity(workspaceId)?.let { uuid ->
                                                                        pushRoute(AppRoute.SyncedLibraryFixture(workspaceId, uuid, mockGithub))
                                                                    }
                                                                },
                                                            )
                                                        }
                                                        DropdownMenuItem(
                                                            text = { Text("Synced Library GitHub authorization") },
                                                            onClick = {
                                                                libOverflowOpen = false
                                                                val workspaceId = activeWorkspace.id
                                                                localGateway.nativeWorkspaceIdentity(workspaceId)?.let { uuid ->
                                                                    pushRoute(AppRoute.GitHubAuthorizationFixture(workspaceId, uuid))
                                                                }
                                                            },
                                                        )

                                                    }
                                                    DropdownMenuItem(
                                                        text = { Text("Linked Markdown files") },
                                                        leadingIcon = { Icon(Icons.Default.Description, null) },
                                                        onClick = { libOverflowOpen = false; pushRoute(AppRoute.LinkedMarkdown) },
                                                    )
                                                    DropdownMenuItem(
                                                        text = { Text(if (filter.view == LibraryView.Trash) "Exit Trash" else "View Trash") },
                                                        leadingIcon = { Icon(Icons.Default.Delete, null) },
                                                        onClick = {
                                                            libOverflowOpen = false
                                                            filter = filter.copy(
                                                                view = if (filter.view == LibraryView.Trash) LibraryView.All else LibraryView.Trash,
                                                                collectionId = null,
                                                            )
                                                        },
                                                    )
                                                }
                                            }
                                        }
                                    },
                                )
                            }
                        }

                        Scaffold(
                            containerColor = c.canvas,
                            modifier = if (isWideTwoPane && activeOpen != null) Modifier.weight(0.45f) else Modifier.weight(1f),
                            bottomBar = {
                                if (!useNavRail) {
                                    Column {
                                        HorizontalDivider(color = c.divider, thickness = 0.75.dp)
                                        NavigationBar(
                                            containerColor = c.contentSurface,
                                            contentColor = c.primaryText,
                                            tonalElevation = 0.dp,
                                        ) {
                                            AppTab.entries.forEach { dest ->
                                                NavigationBarItem(
                                                    selected = tab == dest,
                                                    onClick = { tab = dest },
                                                    icon = { TabIcon(dest) },
                                                    label = { Text(dest.label, style = MaterialTheme.typography.labelSmall) },
                                                    colors = NavigationBarItemDefaults.colors(
                                                        selectedIconColor = c.accent,
                                                        selectedTextColor = c.accent,
                                                        indicatorColor = c.accentContainer,
                                                        unselectedIconColor = c.secondaryText,
                                                        unselectedTextColor = c.secondaryText,
                                                    ),
                                                )
                                            }
                                        }
                                    }
                                }
                            },
                        ) { padding ->
                            Column(
                                modifier = Modifier
                                    .fillMaxSize()
                                    .padding(padding)
                                    .consumeWindowInsets(padding),
                            ) {
                                if (workspaceReady) {
                                    Box(Modifier.testTag("workspace_ready"))
                                }
                                if (statusMessage != null) {
                                    Row(
                                        modifier = Modifier
                                            .fillMaxWidth()
                                            .padding(horizontal = 16.dp, vertical = 4.dp)
                                            .clip(RoundedCornerShape(10.dp))
                                            .background(if (statusTone == StatusTone.Error) c.errorContainer else c.accentContainer)
                                            .padding(horizontal = 12.dp, vertical = 8.dp),
                                        verticalAlignment = Alignment.CenterVertically,
                                    ) {
                                        Text(
                                            text = statusMessage!!,
                                            style = MaterialTheme.typography.bodySmall,
                                            color = if (statusTone == StatusTone.Error) c.error else c.onAccentContainer,
                                            modifier = Modifier.weight(1f),
                                        )
                                        IconButton(onClick = { statusMessage = null }) {
                                            Icon(Icons.Default.Close, contentDescription = "Dismiss message", tint = c.secondaryText)
                                        }
                                    }
                                }

                                AnimatedContent(
                                    targetState = tab,
                                    transitionSpec = { motionConfig.tabContentTransform() },
                                    label = "root_tab_content",
                                ) { currentTab ->
                                    Column(Modifier.fillMaxSize().testTag("root_scene_${currentTab.name}")) {
                                        destinationHeader(currentTab)
                                        when (currentTab) {
                                            AppTab.Home -> HomeScreen(
                                                workspace = activeWorkspace,
                                                notes = notes,
                                                collections = collections,
                                                drafts = drafts,
                                                pendingOfflineCount = scopedOps.size,
                                                onCreateNote = { createNewNoteIn(null) },
                                                onOpenNote = { nid -> openNoteById(nid, originLabel = "Home") },
                                                onBrowseLibrary = { viewMode ->
                                                    filter = ResourceFilter(view = viewMode)
                                                    tab = AppTab.Library
                                                },
                                                onSelectCollection = { colId ->
                                                    filter = ResourceFilter(collectionId = colId)
                                                    tab = AppTab.Library
                                                },
                                                onOpenOfflineSync = { pushRoute(AppRoute.OfflineSync) },
                                            )

                                            AppTab.Library -> LibraryScreen(
                                                workspace = activeWorkspace,
                                                filter = filter,
                                                notes = notes,
                                                collections = collections,
                                                tags = tags,
                                                drafts = drafts,
                                                selectedIds = selectedLibraryIds,
                                                onOpenSyncedLibrary = if (workspaceReady && !activeWorkspace.isHosted && syncedLibraryAvailable) {
                                                    {
                                                        val workspaceId = activeWorkspace.id
                                                        localGateway.nativeWorkspaceLease(workspaceId)?.let { lease ->
                                                            pushRoute(AppRoute.GitHubSetup(workspaceId, lease, disposable = syncedFixtureAvailable))
                                                        }
                                                    }
                                                } else null,
                                                onFilterChange = { filter = it },
                                                onToggleSelect = { id ->
                                                    selectedLibraryIds = if (id in selectedLibraryIds) selectedLibraryIds - id else selectedLibraryIds + id
                                                },
                                                onClearSelection = { selectedLibraryIds = emptySet() },
                                                onBulkPin = { ids, pin ->
                                                    uiScope.launch {
                                                        runCatching {
                                                            withContext(Dispatchers.IO) {
                                                                val noteMap = notes.associateBy { it.id }
                                                                ids.forEach { nid ->
                                                                    val rev = noteMap[nid]?.revision ?: return@forEach
                                                                    activeGateway().setPinned(nid, rev, pin)
                                                                }
                                                            }
                                                            selectedLibraryIds = emptySet()
                                                            reloadActiveWorkspaceData(filter)
                                                        }
                                                    }
                                                },
                                                onBulkTrash = { ids, trash ->
                                                    uiScope.launch {
                                                        runCatching {
                                                            withContext(Dispatchers.IO) {
                                                                val noteMap = notes.associateBy { it.id }
                                                                ids.forEach { nid ->
                                                                    val rev = noteMap[nid]?.revision ?: return@forEach
                                                                    activeGateway().setTrashed(nid, rev, trash)
                                                                }
                                                            }
                                                            selectedLibraryIds = emptySet()
                                                            reloadActiveWorkspaceData(filter)
                                                            if (trash) haptics.emit(view, VaultorNextHaptics.SemanticEvent.DESTRUCTIVE)
                                                        }
                                                    }
                                                },
                                                onOpenNote = { nid -> openNoteById(nid) },
                                                onCreateNote = { colId -> createNewNoteIn(colId) },
                                                onRenameNote = { item, newTitle ->
                                                    uiScope.launch {
                                                        runCatching {
                                                            withContext(Dispatchers.IO) {
                                                                val full = activeGateway().readNote(item.id)
                                                                activeGateway().saveNote(
                                                                    full.id,
                                                                    full.revision,
                                                                    UUID.randomUUID().toString(),
                                                                    1L,
                                                                    UUID.randomUUID().toString(),
                                                                    newTitle,
                                                                    full.content,
                                                                )
                                                            }
                                                            reloadActiveWorkspaceData(filter)
                                                        }
                                                    }
                                                },
                                                onTogglePinNote = { item ->
                                                    uiScope.launch {
                                                        runCatching {
                                                            withContext(Dispatchers.IO) {
                                                                activeGateway().setPinned(item.id, item.revision, !item.pinned)
                                                            }
                                                            reloadActiveWorkspaceData(filter)
                                                        }
                                                    }
                                                },
                                                onSetNoteTrash = { item, trashed ->
                                                    uiScope.launch {
                                                        runCatching {
                                                            withContext(Dispatchers.IO) {
                                                                activeGateway().setTrashed(item.id, item.revision, trashed)
                                                            }
                                                            reloadActiveWorkspaceData(filter)
                                                            if (trashed) haptics.emit(view, VaultorNextHaptics.SemanticEvent.DESTRUCTIVE)
                                                        }
                                                    }
                                                },
                                                onPurgeNote = { item ->
                                                    uiScope.launch {
                                                        runCatching {
                                                            withContext(Dispatchers.IO) {
                                                                localGateway.purgeNote(item.id)
                                                            }
                                                            reloadActiveWorkspaceData(filter)
                                                            haptics.emit(view, VaultorNextHaptics.SemanticEvent.DESTRUCTIVE)
                                                        }.onFailure { err ->
                                                            statusTone = StatusTone.Error
                                                            statusMessage = err.message ?: "Permanent deletion unavailable"
                                                        }
                                                    }
                                                },
                                                onOpenNoteOrganize = { item ->
                                                    uiScope.launch {
                                                        runCatching {
                                                            organizeTarget = withContext(Dispatchers.IO) { activeGateway().readNote(item.id) }
                                                        }
                                                    }
                                                },
                                                onExportNote = { item ->
                                                    uiScope.launch {
                                                        runCatching {
                                                            val full = withContext(Dispatchers.IO) { activeGateway().readNote(item.id) }
                                                            exportNoteToMarkdown(full.title, full.content)
                                                        }
                                                    }
                                                },
                                                onCreateCollection = { name, parentId ->
                                                    uiScope.launch {
                                                        runCatching {
                                                            withContext(Dispatchers.IO) {
                                                                activeGateway().createCollection(name, parentId)
                                                            }
                                                            reloadActiveWorkspaceData(filter)
                                                        }.onFailure {
                                                            statusTone = StatusTone.Error
                                                            statusMessage = it.message
                                                        }
                                                    }
                                                },
                                                onCreateTag = { name, color ->
                                                    uiScope.launch {
                                                        runCatching {
                                                            withContext(Dispatchers.IO) {
                                                                activeGateway().createTag(name, color)
                                                            }
                                                            reloadActiveWorkspaceData(filter)
                                                        }.onFailure {
                                                            statusTone = StatusTone.Error
                                                            statusMessage = it.message
                                                        }
                                                    }
                                                },
                                                canWrite = activeWorkspace.canWrite,
                                                showNewCollection = showNewCollection,
                                                dismissNewCollection = { showNewCollection = false },
                                                showNewTag = showNewTag,
                                                dismissNewTag = { showNewTag = false },
                                            )

                                            AppTab.Highlights -> HighlightsScreen(
                                                gateway = activeGateway(),
                                                workspaceKey = activeWorkspace.id,
                                                canWrite = activeWorkspace.canWrite,
                                                refreshNonce = highlightsRefreshNonce,
                                                onOpenHighlight = { hit: HighlightHit ->
                                                    openNoteById(
                                                        id = hit.resourceId,
                                                        originLabel = "From Highlights",
                                                        hlTarget = Triple(hit.highlightId, hit.blockPath, hit.occurrenceIdx),
                                                    )
                                                },
                                                onBrowseLibrary = { tab = AppTab.Library },
                                                onOpenColorMeanings = { pushRoute(AppRoute.ColorMeanings(activeWorkspace.id)) },
                                            )

                                            AppTab.More -> SettingsAndToolsScreen(
                                                theme = theme,
                                                onThemeChange = onThemeChange,
                                                appAccent = appAccent,
                                                onAppAccentChange = onAppAccentChange,
                                                hapticsEnabled = hapticsEnabled,
                                                onHapticsToggle = { enabled ->
                                                    hapticsEnabled = enabled
                                                    prefs.hapticsEnabled = enabled
                                                    haptics.appHapticsEnabled = enabled
                                                },
                                                reducedMotionOverride = reducedMotionOverride,
                                                onReducedMotionToggle = onReducedMotionToggle,
                                                writingLiveEnabled = writingLiveEnabled,
                                                writingModeLabel = when (writingMode) {
                                                    "spellingOnly" -> "Spelling"
                                                    "enhanced" -> "Enhanced"
                                                    else -> "Essential"
                                                },
                                                activeWorkspace = activeWorkspace,
                                                savedHostsCount = savedHosts.size,
                                                pendingOfflineCount = scopedOps.size,
                                                draftCount = drafts.size,
                                                hostRunning = hostRunning,
                                                linkedSourcesCount = linkedSourcesCount,
                                                activityCount = activityEntries.size,
                                                onOpenWorkspaces = { pushRoute(AppRoute.Workspaces) },
                                                onOpenWritingSettings = { pushRoute(AppRoute.WritingSettings) },
                                                onOpenConnections = { pushRoute(AppRoute.HostConnect) },
                                                onOpenSyncAndRecovery = { pushRoute(AppRoute.OfflineSync) },
                                                onOpenShareWorkspaces = { pushRoute(AppRoute.AndroidHost) },
                                                onOpenLinkedMarkdown = { pushRoute(AppRoute.LinkedMarkdown) },
                                                onOpenBackupExport = { pushRoute(AppRoute.BackupExport) },
                                                onOpenActivity = { pushRoute(AppRoute.Activity) },
                                                onOpenTestUpdates = { pushRoute(AppRoute.TestUpdates) },
                                                onOpenHelpAbout = { pushRoute(AppRoute.HelpAbout) },
                                            )
                                        }
                                    }
                                }
                            }
                        }

                        if (isWideTwoPane && activeOpen != null) {
                            VerticalDivider(color = c.divider, thickness = 0.75.dp)
                            Box(
                                Modifier.weight(0.55f).fillMaxHeight()
                                    .then(motionConfig.sceneArrival(activeOpen.id, 20.dp)),
                            ) {
                                key(activeOpen.id) {
                                    NoteEditorScreen(
                                        note = activeOpen,
                                        workspaceId = activeWorkspace.id,
                                        workspaceName = activeWorkspace.name,
                                        isHostedWorkspace = activeWorkspace.isHosted,
                                        theme = theme,
                                        pool = webPool,
                                        appScope = appScope,
                                        collections = collections,
                                        tags = tags,
                                        libraryNotes = notes,
                                        haptics = haptics,
                                        originLabel = openOriginLabel,
                                        initialHighlightColor = prefs.lastHighlightColor,
                                        initialTextColor = prefs.lastTextColor,
                                        writingLiveDefault = writingLiveEnabled,
                                        writingModePref = writingMode,
                                        writingDialectPref = writingDialect,
                                        onPersistPreferencesColors = { hl, tc ->
                                            prefs.lastHighlightColor = hl
                                            prefs.lastTextColor = tc
                                        },
                                        onBack = {
                                            openNote = null
                                            openHighlightTarget = null
                                            openOriginLabel = null
                                            uiScope.launch { runCatching { reloadActiveWorkspaceData(filter) } }
                                        },
                                        onSave = { nid, rev, tok, seq, opId, ttl, doc ->
                                            withContext(Dispatchers.IO) {
                                                activeGateway().saveNote(nid, rev, tok, seq, opId, ttl, doc)
                                            }.also { pendingOps = offlineStore.listPending() }
                                        },
                                        onSavedSuccess = { _, _ -> highlightsRefreshNonce++ },
                                        onOpenLinkedNote = { targetId -> openNoteById(targetId) },
                                        onTogglePin = { n ->
                                            uiScope.launch {
                                                runCatching {
                                                    withContext(Dispatchers.IO) { activeGateway().setPinned(n.id, n.revision, !n.pinned) }
                                                    openNote = withContext(Dispatchers.IO) { activeGateway().readNote(n.id) }
                                                }
                                            }
                                        },
                                        onToggleMembership = { n, colId, member ->
                                            uiScope.launch {
                                                runCatching {
                                                    withContext(Dispatchers.IO) { activeGateway().setMembership(n.id, n.revision, colId, member) }
                                                    openNote = withContext(Dispatchers.IO) { activeGateway().readNote(n.id) }
                                                }
                                            }
                                        },
                                        onToggleTag = { n, tagId, assigned ->
                                            uiScope.launch {
                                                runCatching {
                                                    withContext(Dispatchers.IO) { activeGateway().setTag(n.id, n.revision, tagId, assigned) }
                                                    openNote = withContext(Dispatchers.IO) { activeGateway().readNote(n.id) }
                                                }
                                            }
                                        },
                                        onMoveToTrash = { n ->
                                            uiScope.launch {
                                                runCatching {
                                                    withContext(Dispatchers.IO) { activeGateway().setTrashed(n.id, n.revision, true) }
                                                    openNote = null
                                                    reloadActiveWorkspaceData(filter)
                                                }
                                            }
                                        },
                                        onSaveCopy = { copyTitle, copyDoc ->
                                            withContext(Dispatchers.IO) {
                                                val copy = activeGateway().createNote(copyTitle, null)
                                                activeGateway().saveNote(
                                                    copy.id,
                                                    copy.revision,
                                                    UUID.randomUUID().toString(),
                                                    1L,
                                                    UUID.randomUUID().toString(),
                                                    copyTitle,
                                                    copyDoc,
                                                )
                                                openNote = activeGateway().readNote(copy.id)
                                            }
                                        },
                                        onExportMarkdown = { n -> exportNoteToMarkdown(n.title, n.content) },
                                        onImportImage = { fname, bytes ->
                                            withContext(Dispatchers.IO) { activeGateway().importImage(fname, bytes) }
                                        },
                                        onReadMedia = { mediaId ->
                                            withContext(Dispatchers.IO) {
                                                activeGateway().readMedia(mediaId)
                                            }
                                        },
                                        onLoadWritingData = { nid ->
                                            withContext(Dispatchers.IO) { activeGateway().loadWritingData(nid) }
                                        },
                                        onAddDictionaryWord = { w ->
                                            withContext(Dispatchers.IO) { activeGateway().addDictionaryWord(w) }
                                        },
                                        onIgnoreLintHash = { nid, h ->
                                            withContext(Dispatchers.IO) { activeGateway().ignoreWritingHash(nid, h) }
                                        },
                                        onOpenFullHighlightsForNote = { tab = AppTab.Highlights },
                                        onOpenConflictReview = { pushRoute(AppRoute.OfflineSync) },
                                        initialHighlightId = openHighlightTarget?.first,
                                        initialBlockPath = openHighlightTarget?.second,
                                        initialOccurrenceIdx = openHighlightTarget?.third ?: 0,
                                        showBackButton = false,
                                    )
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    val orgTarget = organizeTarget
    if (orgTarget != null) {
        VaultorSheet(
            onDismissRequest = { organizeTarget = null },
            title = "Organize \"${orgTarget.title}\"",
        ) {
            OrganizeCollectionTagPickers(
                note = orgTarget,
                collections = collections,
                tags = tags,
                canWrite = activeWorkspace.canWrite,
                onToggleMembership = { colId, member ->
                    uiScope.launch {
                        runCatching {
                            withContext(Dispatchers.IO) { activeGateway().setMembership(orgTarget.id, orgTarget.revision, colId, member) }
                            organizeTarget = withContext(Dispatchers.IO) { activeGateway().readNote(orgTarget.id) }
                            reloadActiveWorkspaceData(filter)
                        }
                    }
                },
                onToggleTag = { tagId, assigned ->
                    uiScope.launch {
                        runCatching {
                            withContext(Dispatchers.IO) { activeGateway().setTag(orgTarget.id, orgTarget.revision, tagId, assigned) }
                            organizeTarget = withContext(Dispatchers.IO) { activeGateway().readNote(orgTarget.id) }
                            reloadActiveWorkspaceData(filter)
                        }
                    }
                },
            )
        }
    }
}

@Composable
private fun TabIcon(tab: AppTab) {
    when (tab) {
        AppTab.Home -> Icon(Icons.Default.Home, contentDescription = null)
        AppTab.Library -> Icon(Icons.AutoMirrored.Filled.LibraryBooks, contentDescription = null)
        AppTab.Highlights -> Icon(Icons.Default.Bookmarks, contentDescription = null)
        AppTab.More -> Icon(Icons.Default.Settings, contentDescription = null)
    }
}

@Composable
private fun LegacyConsentGate(
    inspection: LegacyInspection,
    exportStatus: String?,
    onExportBackup: () -> Unit,
    onConfirmFreshStart: () -> Unit,
) {
    val c = LocalVaultorColors.current
    Surface(
        modifier = Modifier
            .fillMaxSize()
            .background(c.canvas),
        color = c.canvas,
    ) {
        Column(
            modifier = Modifier
                .fillMaxSize()
                .statusBarsPadding()
                .navigationBarsPadding()
                .padding(24.dp),
            verticalArrangement = Arrangement.Center,
        ) {
            Text(
                "Vaultor Android Next Setup",
                style = MaterialTheme.typography.headlineSmall,
                color = c.primaryText,
            )
            Spacer(Modifier.height(12.dp))
            Text(
                "Legacy Vaultor companion items detected (${inspection.foundItems.joinToString(", ")}). " +
                    "Vaultor Next uses an isolated standalone SQLite workspace store. Clearing these app-owned legacy entries will not touch your external backups, linked files, or remote host workspaces.",
                style = MaterialTheme.typography.bodyMedium,
                color = c.secondaryText,
            )
            if (inspection.sensitiveItems.isNotEmpty()) {
                Spacer(Modifier.height(10.dp))
                Text(
                    "Credentials & encrypted legacy tokens excluded from ZIP export (wiped on reset): ${inspection.sensitiveItems.joinToString(", ")}",
                    style = MaterialTheme.typography.bodySmall,
                    color = c.secondaryText,
                )
            }
            if (exportStatus != null) {
                Spacer(Modifier.height(10.dp))
                Text(
                    exportStatus,
                    style = MaterialTheme.typography.bodySmall,
                    color = if (exportStatus.startsWith("Legacy backup failed")) c.error else c.accent,
                )
            }
            if (inspection.failedDeletions.isNotEmpty()) {
                Spacer(Modifier.height(10.dp))
                Text(
                    "Unable to delete: ${inspection.failedDeletions.joinToString(", ")}. Retry before continuing.",
                    style = MaterialTheme.typography.bodySmall,
                    color = c.error,
                )
            }
            Spacer(Modifier.height(18.dp))
            OutlinedButton(onClick = onExportBackup, modifier = Modifier.fillMaxWidth()) {
                Text("Export safe legacy backup (ZIP)")
            }
            Spacer(Modifier.height(8.dp))
            Button(onClick = onConfirmFreshStart, modifier = Modifier.fillMaxWidth()) {
                Text("Clear legacy items & continue")
            }
        }
    }
}

@Composable
private fun OrganizeCollectionTagPickers(
    note: OpenNoteState,
    collections: List<CollectionSummary>,
    tags: List<TagSummary>,
    canWrite: Boolean,
    onToggleMembership: (String, Boolean) -> Unit,
    onToggleTag: (String, Boolean) -> Unit,
) {
    val c = LocalVaultorColors.current
    if (collections.isNotEmpty()) {
        Text("Collections", style = MaterialTheme.typography.titleSmall, color = c.accent)
        collections.forEach { col ->
            val member = col.id in note.collections
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .clickable(enabled = canWrite) { onToggleMembership(col.id, !member) }
                    .padding(vertical = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Checkbox(checked = member, onCheckedChange = null)
                Spacer(Modifier.width(8.dp))
                Text(col.name, style = MaterialTheme.typography.bodyLarge, color = c.primaryText)
            }
        }
    }
    if (tags.isNotEmpty()) {
        Text("Tags", style = MaterialTheme.typography.titleSmall, color = c.accent)
        Row(
            modifier = Modifier.horizontalScroll(rememberScrollState()),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            tags.forEach { t ->
                val assigned = t.id in note.tagIds
                FilterChip(
                    selected = assigned,
                    enabled = canWrite,
                    onClick = { onToggleTag(t.id, !assigned) },
                    label = { Text("#${t.name}") },
                )
            }
        }
    }
    if (collections.isEmpty() && tags.isEmpty()) {
        Text(
            "No collections or tags created in this workspace yet.",
            style = MaterialTheme.typography.bodySmall,
            color = c.secondaryText,
        )
    }
}
