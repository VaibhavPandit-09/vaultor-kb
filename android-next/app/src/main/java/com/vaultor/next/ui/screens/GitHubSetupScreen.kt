package com.vaultor.next.ui.screens

import android.content.ClipData
import android.content.ClipDescription
import android.content.ClipboardManager
import android.os.PersistableBundle
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import com.vaultor.next.ui.theme.ThemeMode
import androidx.compose.runtime.key
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.Surface
import androidx.compose.ui.text.font.FontFamily
import com.vaultor.next.ui.theme.LocalVaultorColors
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import com.vaultor.next.editor.EditorWebViewPool
import com.vaultor.next.gateway.OpenNoteState
import com.vaultor.next.gateway.SaveOutcome
import com.vaultor.next.haptics.VaultorNextHaptics
import kotlinx.coroutines.CoroutineScope
import androidx.compose.runtime.key
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.LocalView
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.findViewTreeLifecycleOwner
import androidx.compose.ui.unit.dp
import com.vaultor.next.nativebridge.VaultorRust
import com.vaultor.next.synced.GitHubGrantVault
import com.vaultor.next.synced.GitHubSetupHttps
import com.vaultor.next.synced.newGitHubSetupFixture
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

private const val CREATE_REPOSITORY_URI = "https://github.com/new?visibility=private"
private const val MANAGE_INSTALLATIONS_URI = "https://github.com/settings/installations"
private const val VERIFICATION_URI = "https://github.com/login/device"

private fun JSONObject.stringOrNull(name: String): String? = if (isNull(name)) null else getString(name)
private fun JSONArray?.strings(): List<String> = if (this == null) emptyList() else List(length(), ::getString)

@Composable
internal fun GitHubSetupScreen(
    lease: Long, disposable: Boolean, theme: ThemeMode, pool: EditorWebViewPool,
    appScope: CoroutineScope, haptics: VaultorNextHaptics, startInSetup: Boolean, onBack: () -> Unit,
) {
    val colors = LocalVaultorColors.current
    Surface(Modifier.fillMaxSize(), color = colors.canvas, contentColor = colors.primaryText) {
        GitHubSetupContent(lease, disposable, theme, pool, appScope, haptics, startInSetup, onBack)
    }
}

@Composable
private fun GitHubSetupContent(
    lease: Long, disposable: Boolean, theme: ThemeMode, pool: EditorWebViewPool,
    appScope: CoroutineScope, haptics: VaultorNextHaptics, startInSetup: Boolean, onBack: () -> Unit,
) {
    val context = LocalContext.current.applicationContext
    val uriHandler = LocalUriHandler.current
    val lifecycle = LocalView.current.findViewTreeLifecycleOwner()?.lifecycle
    val scope = rememberCoroutineScope()
    val fixture = remember(lease, disposable) { if (disposable) newGitHubSetupFixture() else null }
    val connectivity = remember(context) { context.getSystemService(ConnectivityManager::class.java) }
    val vault = remember(context, disposable) {
        GitHubGrantVault(File(context.noBackupFilesDir, if (disposable) "github-setup-test-grants" else "github-sync-grants"))
    }
    val database = remember(context, disposable) {
        File(context.noBackupFilesDir, if (disposable) "github-library-fixture-cache.sqlite" else "github-library-cache.sqlite")
    }
    var response by remember(lease) { mutableStateOf<JSONObject?>(null) }
    var catalog by remember(lease) { mutableStateOf<JSONObject?>(null) }
    var message by remember(lease) { mutableStateOf<String?>(null) }
    var notice by remember(lease) { mutableStateOf<String?>(null) }
    var busy by remember(lease) { mutableStateOf(false) }
    var showConnection by remember(lease) { mutableStateOf(startInSetup) }
    var writeRemoved by remember(lease) { mutableStateOf(false) }
    var deletedReview by remember(lease) { mutableStateOf(false) }
    var documentEpoch by remember(lease) { mutableStateOf(0) }
    val auth = response?.optJSONObject("authorization")
    val pending = auth?.optJSONObject("authorization")
    val handle = auth?.stringOrNull("connectionHandle")
    val selectedRepo = response?.optJSONObject("selectedRepository")
    val publicWarning = if (selectedRepo?.optBoolean("public") == true)
        "This repository is public. Anyone can read changes you sync." else null
    val repositoryName = selectedRepo?.stringOrNull("name")
    val installationUrl = response?.stringOrNull("installationUrl")
    var repositories by remember(lease) { mutableStateOf<List<JSONObject>?>(null) }
    var selectedChoice by remember(lease, repositoryName) { mutableStateOf<String?>(null) }
    var alternateLocation by remember(lease, repositoryName) { mutableStateOf<String?>(null) }
    var showLocations by remember(lease, repositoryName) { mutableStateOf(false) }
    var canCreateRepository by remember(lease, handle) { mutableStateOf(false) }
    var newLibraryName by remember(lease) { mutableStateOf("") }
    var firstRefresh by remember(lease) { mutableStateOf(false) }
    var copiedMessage by remember(pending?.stringOrNull("id")) { mutableStateOf<String?>(null) }
    val locations = catalog?.optJSONArray("branches").strings()
    val destination = alternateLocation ?: catalog?.stringOrNull("defaultBranch") ?: locations.firstOrNull()
    var loadedRepositories by remember(lease) { mutableStateOf<String?>(null) }
    var loadedLocations by remember(lease) { mutableStateOf<String?>(null) }
    var waitingForConsent by remember(lease) { mutableStateOf(false) }
    var refreshAfterReturn by remember(lease) { mutableStateOf(false) }
    val branch = response?.stringOrNull("branch")
    val library = response?.optJSONObject("library")
    val note = library?.optJSONObject("note")
    val editor = note?.stringOrNull("editor")
    val folder = response?.stringOrNull("folder").orEmpty()
    var recentPath by remember(lease, repositoryName, branch, folder) { mutableStateOf<String?>(null) }
    var browsingFolder by remember(lease, repositoryName, branch, folder) { mutableStateOf(folder) }
    var choosing by remember(lease, branch) { mutableStateOf(false) }
    var proposed by remember(lease, repositoryName, branch, folder) { mutableStateOf(folder) }
    var query by remember(lease, repositoryName, branch, folder) { mutableStateOf(library?.optString("query").orEmpty()) }
    var replaceLocal by remember(editor) { mutableStateOf(false) }
    val document = note?.optJSONObject("content")

    suspend fun exchange(request: JSONObject): JSONObject {
        val transport = fixture?.operation {
            connectivity?.let { manager ->
                manager.getNetworkCapabilities(manager.activeNetwork)
                    ?.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
            } == true
        } ?: GitHubSetupHttps.production()
        return transport.run {
            val raw = if (disposable) {
                VaultorRust.nativeGitHubSetupFixture(lease, request.toString(), database.absolutePath, transport, vault)
            } else {
                VaultorRust.nativeGitHubSetup(lease, request.toString(), database.absolutePath, transport, vault)
            }
            VaultorRust.unwrapOk(raw).getJSONObject("ok")
        }
    }

    suspend fun saveDocument(editorId: String, revision: Long, title: String, content: JSONObject): SaveOutcome {
        if (busy) return SaveOutcome.Error("Wait for the current library operation.")
        busy = true
        return try {
            val value = exchange(JSONObject().put("op", "saveDocument").put("editor", editorId).put("content", content))
            val failure = value.stringOrNull("message")
            if (failure != null) SaveOutcome.Error(failure)
            else {
                response = value
                notice = value.stringOrNull("notice")
                SaveOutcome.Saved(revision = revision + 1, title = title)
            }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            SaveOutcome.Error("Could not save locally. Your editor is still open.")
        } finally { busy = false }
    }

    fun send(op: String, argument: String? = null) {
        if (busy) return
        val request = JSONObject().put("op", op)
        when (op) {
            "poll", "cancel" -> request.put("id", pending?.stringOrNull("id") ?: return)
            "listRepositories", "createPrivateRepository", "selectRepository", "selectFolder", "resolve", "listBranches", "prepareEmptyLibrary", "selectBranch", "pull", "sync" -> request.put("handle", handle ?: return)
        }
        when (op) {
            "selectRepository" -> request.put("choice", argument ?: return)
            "createPrivateRepository" -> request.put("name", argument ?: return)
            "selectBranch" -> request.put("branch", argument ?: return)
            "prepareEmptyLibrary" -> request.put("repository", argument ?: return)
            "selectFolder" -> request.put("folder", argument ?: return)
            "search" -> request.put("query", argument ?: return)
            "resolve" -> request.put("editor", editor ?: return).put("keep", argument == "local")
            "openNote" -> request.put("path", argument ?: return)
            "sync", "fixtureCompete" -> request.put("editor", editor ?: return)
        }
        if (op == "listRepositories") {
            selectedChoice = null
            waitingForConsent = false
            refreshAfterReturn = false
        }
        if (op == "selectRepository" || op == "disconnect") {
            catalog = null
            loadedLocations = null
        }
        if (op == "disconnect") repositories = null
        if (op == "connect" && branch != null) showConnection = false
        busy = true
        notice = null
        message = null
        scope.launch {
            try {
                val value = exchange(request)
                response = value
                message = value.stringOrNull("message")
                if (op == "openNote" && message == null) recentPath = argument
                notice = value.stringOrNull("notice")
                if (op == "disconnect" && message == null) showConnection = false
                if (!value.isNull("canCreateRepository")) canCreateRepository = value.optBoolean("canCreateRepository")
                if (op == "selectBranch" && branch == null && value.stringOrNull("branch") != null && message == null) {
                    firstRefresh = true
                    showConnection = false
                }
                val newCatalog = value.optJSONObject("catalog")
                val newHandle = value.getJSONObject("authorization").stringOrNull("connectionHandle")
                if (op in setOf("selectFolder", "selectRepository") && message == null) query = ""
                if (newHandle == null) {
                    repositories = null
                    loadedRepositories = null
                    loadedLocations = null
                    waitingForConsent = false
                    refreshAfterReturn = false
                }
                value.optJSONArray("repositories")?.let { choices ->
                    repositories = List(choices.length()) { choices.getJSONObject(it) }
                }
                if (newHandle == null) catalog = null
                else if (newCatalog != null) catalog = newCatalog
                if (op in setOf("pull", "sync", "resolve", "fixtureCompete") && message == null) documentEpoch++
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (failure: Exception) {
                message = failure.message ?: "Synced Library is unavailable."
            } catch (_: UnsatisfiedLinkError) {
                message = "Synced Library is unavailable in this build."
            } finally {
                busy = false
            }
        }
    }

    fun openBrowser(url: String, checkOnReturn: Boolean = false) {
        waitingForConsent = checkOnReturn
        if (disposable) {
            if (checkOnReturn) fixture?.grantSelectedAccess()
            if (url == VERIFICATION_URI) fixture?.approveDevice()
            return
        }
        try {
            uriHandler.openUri(url)
        } catch (_: IllegalArgumentException) {
            waitingForConsent = false
            message = "Could not open GitHub. Try again."
        }
    }

    DisposableEffect(lifecycle, lease) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_RESUME && waitingForConsent) refreshAfterReturn = true
        }
        lifecycle?.addObserver(observer)
        onDispose { lifecycle?.removeObserver(observer) }
    }

    LaunchedEffect(handle, branch, busy, selectedRepo, refreshAfterReturn) {
        if (busy || handle == null) return@LaunchedEffect
        when {
            refreshAfterReturn || (branch == null && selectedRepo == null && loadedRepositories != handle) -> {
                loadedRepositories = handle
                send("listRepositories")
            }
            branch == null && repositoryName != null && loadedLocations != repositoryName -> {
                loadedLocations = repositoryName
                send("listBranches")
            }
        }
    }

    LaunchedEffect(firstRefresh, busy, branch, handle) {
        if (firstRefresh && !busy && branch != null && handle != null) {
            firstRefresh = false
            send("pull")
        }
    }

    fun back() {
        if (busy) return
        if (note != null) send("closeNote")
        else if (query.isNotBlank()) { query = ""; send("search", "") }
        else if (browsingFolder != folder) {
            browsingFolder = browsingFolder.substringBeforeLast('/', "").takeIf {
                folder.isEmpty() || it == folder || it.startsWith("$folder/")
            } ?: folder
        }
        else onBack()
    }

    LaunchedEffect(lease) { send("status") }
    LaunchedEffect(pending, busy) {
        if (pending != null && !busy) {
            delay(minOf(pending.getLong("pollAfterMs"), pending.getLong("expiresInMs")).coerceAtLeast(100))
            send("poll")
        }
    }
    BackHandler(enabled = document == null) { back() }

    if (note != null && editor != null) {
        val path = note.getString("path")
        val conflict = note.stringOrNull("conflict")
        if (document != null) {
            key(editor, documentEpoch) {
                NoteEditorScreen(
                    note = OpenNoteState(editor, path.substringAfterLast('/'), document, 0L),
                    workspaceId = "synced:$lease", workspaceName = repositoryName ?: "Synced Library",
                    isHostedWorkspace = false, theme = theme, pool = pool, appScope = appScope,
                    collections = emptyList(), tags = emptyList(), libraryNotes = emptyList(), haptics = haptics,
                    originLabel = "Synced Library",
                    onBack = { if (!busy) send("closeNote") },
                    onSave = { id, revision, _, _, _, title, content -> saveDocument(id, revision, title, content) },
                    onOpenLinkedNote = {}, onTogglePin = {}, onToggleMembership = { _, _, _ -> },
                    onToggleTag = { _, _, _ -> }, onMoveToTrash = {}, onSaveCopy = { _, _ -> },
                    syncedActions = { clean ->
                        Text(path, style = MaterialTheme.typography.labelMedium)
                        if (note.getBoolean("pending")) Text("Changes waiting to sync")
                        if (handle == null) Text("Offline or disconnected. Saved files are available.")
                        notice?.let { Text(it) }
                        message?.let { Text(it, color = MaterialTheme.colorScheme.error) }
                        TextButton(onClick = { send("sync") }, enabled = clean && !busy && handle != null
                                && note.getBoolean("pending") && conflict == null) { Text("Sync now") }
                        if (conflict != null) {
                            Text(conflict, style = MaterialTheme.typography.titleSmall)
                            Text(note.stringOrNull("remoteMarkdown") ?: "This file is missing online.")
                            TextButton(onClick = { send("resolve", "local") }, enabled = clean && !busy && handle != null) {
                                Text("Keep local version")
                            }
                            TextButton(onClick = { replaceLocal = true }, enabled = clean && !busy && handle != null) {
                                Text("Use online version")
                            }
                        }
                        if (fixture != null) TextButton(onClick = { send("fixtureCompete") }, enabled = clean && !busy) {
                            Text("Simulate competing edit")
                        }
                    },
                )
            }
        } else {
            Column(Modifier.fillMaxSize().safeDrawingPadding().verticalScroll(rememberScrollState()).padding(16.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp)) {
                TextButton(onClick = { back() }, enabled = !busy) { Text("Back to files") }
                Text(path, style = MaterialTheme.typography.titleLarge)
                Text(note.stringOrNull("readOnlyReason") ?: "Available to read offline")
                Text(note.getString("markdown"))
            }
        }
    } else {
        val paths = library?.optJSONArray("paths").strings()
        val queued = library?.optJSONArray("pendingPaths").strings().toSet()
        val searching = !library?.optString("query").isNullOrEmpty()
        val currentFolder = browsingFolder.takeIf { it == folder || paths.any { path -> path.startsWith(it + "/") } } ?: folder
        val prefix = if (currentFolder.isEmpty()) "" else "$currentFolder/"
        val visiblePaths = if (searching) paths else paths.filter { it.startsWith(prefix) }
        val subfolders = if (searching) emptyList() else visiblePaths.mapNotNull { path ->
            val name = path.removePrefix(prefix)
            name.substringBefore('/').takeIf { '/' in name }
        }.distinct()
        val files = if (searching) visiblePaths else visiblePaths.filter { '/' !in it.removePrefix(prefix) }
        Column(Modifier.fillMaxSize().safeDrawingPadding().padding(horizontal = 16.dp)) {
            if (branch != null && handle == null && pending == null) {
                Text("Saved files and edits are still available.", style = MaterialTheme.typography.bodyMedium)
                Button(onClick = { send("connect") }, enabled = !busy, modifier = Modifier.heightIn(min = 48.dp)) {
                    Text("Reconnect account")
                }
            }
            LazyColumn(
                Modifier.weight(1f),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                item(key = "library-header") {
                    TextButton(onClick = { back() }, enabled = !busy) { Text(if (currentFolder == folder && !searching) "Back to Library" else "Back") }
                    Text("Synced Library", style = MaterialTheme.typography.titleLarge)
                    publicWarning?.let { Text(it, color = MaterialTheme.colorScheme.error) }
                    message?.let { Text(it, color = MaterialTheme.colorScheme.error) }
                    notice?.let { Text(it) }
                    if (branch != null) {
                        OutlinedTextField(query, { query = it }, enabled = !busy, singleLine = true,
                            label = { Text("Search files offline") }, modifier = Modifier.fillMaxWidth())
                        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            TextButton(onClick = { send("search", query) }, enabled = !busy) { Text("Search") }
                            if (searching) {
                                TextButton(onClick = { query = ""; send("search", "") }, enabled = !busy) {
                                    Text("Clear search · " + library?.optString("query").orEmpty())
                                }
                            }
                            if (handle != null) {
                                TextButton(onClick = { send("pull") }, enabled = !busy) { Text("Refresh files") }
                                TextButton(onClick = { showConnection = !showConnection }, enabled = !busy) {
                                    Text(if (showConnection) "Hide connection settings" else "Connection settings")
                                }
                            }
                        }
                        if (handle != null && showConnection) {
                            Text(if (folder.isEmpty()) "All folders" else "Folder · $folder")
                            TextButton(onClick = { proposed = folder; choosing = true }, enabled = !busy) {
                                Text("Folder to sync")
                            }
                        }
                        if (library?.optBoolean("hasSnapshot") != true) Text("Refresh files to download a copy for offline use.")
                        else if (paths.isEmpty()) Text("No matching files")
                    }
                }
                if (pending != null) {
                    item(key = "device-approval") {
                        Text("Approve this device", style = MaterialTheme.typography.titleMedium)
                        Text("Copy the code and paste it on GitHub. Vaultor will continue when you approve.")
                        val colors = LocalVaultorColors.current
                        Surface(
                            color = colors.subtleSurface,
                            contentColor = colors.primaryText,
                            shape = MaterialTheme.shapes.medium,
                        ) {
                            key(pending.getString("id")) {
                                SelectionContainer {
                                    Text(
                                        pending.getString("userCode"),
                                        modifier = Modifier.padding(12.dp),
                                        style = MaterialTheme.typography.titleLarge,
                                        fontFamily = FontFamily.Monospace,
                                        color = colors.primaryText,
                                    )
                                }
                            }
                        }
                        if (pending.optString("verificationUri") == VERIFICATION_URI) {
                            Button(onClick = {
                                val copied = runCatching {
                                    val clipboard = requireNotNull(context.getSystemService(ClipboardManager::class.java))
                                    val clip = ClipData.newPlainText("GitHub approval code", pending.getString("userCode"))
                                    clip.description.extras = PersistableBundle().apply {
                                        putBoolean(ClipDescription.EXTRA_IS_SENSITIVE, true)
                                    }
                                    clipboard.setPrimaryClip(clip)
                                }.isSuccess
                                copiedMessage = if (copied) "Code copied. Paste it on GitHub to continue."
                                    else "Select and copy the code shown above."
                                openBrowser(VERIFICATION_URI)
                            }) { Text("Copy code & open GitHub") }
                        }
                        Text(copiedMessage ?: "Waiting for approval")
                        TextButton(onClick = { send("cancel") }, enabled = !busy) { Text("Cancel authorization") }
                    }
                } else if (branch == null || (showConnection && handle != null)) {
                    item(key = "storage-setup") {
                        when {
                            handle != null -> {
                                when {
                                    selectedRepo != null && !showConnection -> {
                                        when {
                                            catalog == null && message == null -> Text("Checking your library location…")
                                            destination != null -> {
                                                Text("Ready to connect", style = MaterialTheme.typography.titleMedium)
                                                Text("$repositoryName · $destination · All folders")
                                                if (locations.size > 1) TextButton(onClick = { showLocations = !showLocations }, enabled = !busy) {
                                                    Text(if (showLocations) "Hide sync locations" else "Change sync location")
                                                }
                                                Button(onClick = { send("selectBranch", destination) }, enabled = !busy) { Text("Open library") }
                                            }
                                            catalog?.optString("visibility") == "PRIVATE" -> {
                                                Text("This private repository is empty. Vaultor will add a starter note so you can begin syncing.")
                                                Button(enabled = !busy, onClick = {
                                                    send("prepareEmptyLibrary", catalog?.stringOrNull("repository"))
                                                }) { Text("Prepare library") }
                                            }
                                            catalog != null -> Text("There is no sync location yet. Choose an initialized repository or an empty private repository.")
                                        }
                                    }
                                    repositories == null && message == null -> Text("Looking for repositories you’ve granted…")
                                    repositories?.isNotEmpty() == true -> Text("Choose a repository for your library")
                                    else -> Text("Choose one repository on GitHub. Vaultor checks access when you return.")
                                }
                                if ((installationUrl != null || disposable) && (repositories?.isEmpty() == true || showConnection)) {
                                    val label = if (repositories?.isNotEmpty() == true) "Grant access to another repository"
                                        else "Choose a repository on GitHub"
                                    Button(onClick = { openBrowser(installationUrl.orEmpty(), checkOnReturn = true) },
                                        enabled = !busy) { Text(label) }
                                    if (repositories?.isEmpty() == true || showConnection) {
                                        if (canCreateRepository) {
                                            OutlinedTextField(newLibraryName, { newLibraryName = it }, label = { Text("Name for your private library") },
                                                modifier = Modifier.fillMaxWidth(), singleLine = true, enabled = !busy)
                                            Button(onClick = { send("createPrivateRepository", newLibraryName.trim()) },
                                                enabled = !busy && newLibraryName.isNotBlank()) { Text("Create private library") }
                                        }
                                        Text("Create an empty private repository on GitHub. Return here, grant access to that repository, then choose Prepare library.")
                                        TextButton(onClick = { openBrowser(CREATE_REPOSITORY_URI) }, enabled = !busy) {
                                            Text("Create a private repository on GitHub")
                                        }
                                    }
                                    if (showConnection) {
                                        TextButton(onClick = { openBrowser(MANAGE_INSTALLATIONS_URI, checkOnReturn = true) },
                                            enabled = !busy) { Text("Manage access on GitHub") }
                                    }
                                }
                                if (showConnection || repositories?.isEmpty() == true || message != null) {
                                    TextButton(onClick = { send("listRepositories") }, enabled = !busy) { Text("Check access again") }
                                }
                                if (selectedRepo != null && (showConnection || message != null ||
                                        (catalog != null && catalog?.optJSONArray("branches").strings().isEmpty()))) {
                                    TextButton(onClick = { send("listBranches") }, enabled = !busy) { Text("Check locations again") }
                                }
                                if (branch == null) {
                                    TextButton(onClick = { showConnection = !showConnection }, enabled = !busy) {
                                        Text(if (showConnection) "Hide connection settings" else "Connection settings")
                                    }
                                }
                                if (fixture != null) {
                                    TextButton(onClick = {
                                        writeRemoved = !writeRemoved
                                        fixture.removeWriteAccess(writeRemoved)
                                    }, enabled = !busy) {
                                        Text(if (writeRemoved) "Restore write access" else "Remove write access")
                                    }
                                    TextButton(onClick = {
                                        deletedReview = !deletedReview
                                        fixture.removeReviewHead(deletedReview)
                                    }, enabled = !busy) {
                                        Text(if (deletedReview) "Restore fixture branch" else "Simulate deleted review branch")
                                    }
                                }
                            }
                            response != null -> {
                                val expired = auth?.optString("status") == "expired"
                                if (expired) Text("The approval code expired. Get a new code to continue.")
                                if (auth?.optString("status") == "revoked") Text("GitHub approval ended. Try connecting again.")
                                Button(onClick = { send("connect") }, enabled = !busy) { Text(if (expired) "Get a new code" else "Connect GitHub") }
                            }
                            busy -> Text("Opening Synced Library…")
                        }
                    }
                    if (handle != null) {
                        val choices = if (selectedRepo == null || showConnection) repositories.orEmpty() else emptyList()
                        items(choices, key = { "repo:" + it.getString("choice") }) { option ->
                            val label = option.getJSONObject("label")
                            val choice = option.getString("choice")
                            val selected = choice == selectedChoice
                            val visibility = if (label.getBoolean("public")) "Public" else "Private"
                            Row(Modifier.fillMaxWidth().selectable(selected, enabled = !busy, role = Role.RadioButton,
                                onClick = { selectedChoice = choice }).padding(vertical = 8.dp),
                                horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                                RadioButton(selected = selected, onClick = null)
                                Text(label.getString("name") + " · " + visibility)
                            }
                        }
                        if (choices.isNotEmpty()) item(key = "choose-repository") {
                            Button(onClick = { send("selectRepository", selectedChoice) },
                                enabled = !busy && choices.any { it.getString("choice") == selectedChoice }) { Text("Use repository") }
                        }
                        items(if (showConnection || showLocations) locations else emptyList(), key = { "branch:$it" }) { option ->
                            TextButton(onClick = {
                                if (branch == null) { alternateLocation = option; showLocations = false }
                                else send("selectBranch", option)
                            }, enabled = !busy) {
                                Text(if (option == catalog?.stringOrNull("defaultBranch")) "$option (default)" else option)
                            }
                        }
                        if (showConnection) item(key = "disconnect-provider") {
                            TextButton(onClick = { send("disconnect") }, enabled = !busy) { Text("Disconnect GitHub") }
                        }
                    }
                }
                if (!searching && currentFolder != folder) {
                    item {
                        TextButton(onClick = { browsingFolder = currentFolder.substringBeforeLast('/', "") }, enabled = !busy) {
                            Text("Parent folder")
                        }
                        Text(currentFolder)
                    }
                }
                val folderRows = subfolders.map { prefix + it }
                val recentInFolder = !searching && recentPath?.let(files::contains) == true
                val rows = if (recentInFolder) files.sortedBy { it != recentPath } + folderRows else folderRows + files
                items(rows, key = { it }) { path ->
                    val isFolder = path in folderRows
                    TextButton(onClick = {
                        if (isFolder) browsingFolder = path else send("openNote", path)
                    }, enabled = !busy, modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp)) {
                        Column(Modifier.fillMaxWidth()) {
                            Text(if (searching) path else path.removePrefix(prefix) + if (isFolder) "/" else "")
                            if (path in queued) Text("Changes waiting to sync", style = MaterialTheme.typography.bodySmall)
                        }
                    }
                }
            }
        }
    }

    if (choosing) {
        AlertDialog(
            onDismissRequest = { choosing = false },
            title = { Text("Folder to sync") },
            text = {
                Column {
                    OutlinedTextField(proposed, { proposed = it }, singleLine = true,
                        label = { Text("Exact folder path, for example Journal") })
                    Text("Choose a folder, then refresh files to use them offline.")
                    TextButton(onClick = { choosing = false; send("selectFolder", "") }) { Text("Use all folders") }
                }
            },
            confirmButton = { TextButton(enabled = proposed.isNotEmpty(), onClick = {
                choosing = false
                send("selectFolder", proposed)
            }) { Text("Select folder") } },
            dismissButton = { TextButton(onClick = { choosing = false }) { Text("Cancel") } },
        )
    }
    if (replaceLocal) {
        AlertDialog(
            onDismissRequest = { replaceLocal = false },
            title = { Text("Discard the local version?") },
            text = { Text("This removes pending edits and any protected draft. If the repository note was deleted, the local note will disappear.") },
            confirmButton = { TextButton(onClick = {
                replaceLocal = false
                send("resolve", "repository")
            }) { Text("Discard local version") } },
            dismissButton = { TextButton(onClick = { replaceLocal = false }) { Text("Cancel") } },
        )
    }

}
