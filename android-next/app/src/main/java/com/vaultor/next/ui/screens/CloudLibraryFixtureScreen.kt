package com.vaultor.next.ui.screens

import android.content.Context
import android.content.Intent
import android.app.Activity
import android.util.Log
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.PointerEventType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import com.vaultor.next.BuildConfig
import com.vaultor.next.nativebridge.VaultorRust
import com.vaultor.next.ui.theme.LocalVaultorColors
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.key
import com.vaultor.next.editor.EditorWebViewPool
import com.vaultor.next.gateway.OpenNoteState
import com.vaultor.next.gateway.SaveOutcome
import com.vaultor.next.haptics.VaultorNextHaptics
import com.vaultor.next.ui.theme.VaultorPreferences
import java.io.File
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject

internal fun cloudFixtureRequested(context: Context): Boolean =
    BuildConfig.DEBUG && BuildConfig.CLOUD_PROVIDER_FIXTURE &&
        (context as? Activity)?.intent?.getBooleanExtra("vaultor.cloud.qualification", false) == true

internal fun availableCloudStorage(context: Context): List<SyncedStorage> {
    if (!BuildConfig.DEBUG || !BuildConfig.CLOUD_PROVIDER_FIXTURE) return emptyList()
    if (cloudFixtureRequested(context)) return listOf(SyncedStorage.GoogleDrive, SyncedStorage.OneDrive)
    if (!BuildConfig.CLOUD_NATIVE_AUTH) return emptyList()
    return buildList {
        if (BuildConfig.GOOGLE_DRIVE_QUALIFICATION &&
            runCatching { VaultorRust.nativeGoogleDriveAvailable() }.getOrDefault(false)) add(SyncedStorage.GoogleDrive)
        if (BuildConfig.ONEDRIVE_QUALIFICATION_CLIENT.isNotEmpty()) add(SyncedStorage.OneDrive)
    }
}

@Composable
internal fun CloudSetupFrame(onExit: () -> Unit, content: @Composable () -> Unit) {
    Surface(Modifier.fillMaxSize()) {
        Column(Modifier.fillMaxSize().safeDrawingPadding()) {
            TextButton(onClick = onExit, modifier = Modifier
                .padding(horizontal = 8.dp).heightIn(min = 48.dp).testTag("cloud-setup-exit")) {
                Text("Back to Library")
            }
            Box(Modifier.fillMaxWidth().weight(1f)) { content() }
        }
    }
}

@Composable
internal fun CloudLibraryFixtureScreen(lease: Long, workspaceId: String, onBack: () -> Unit, openGitHub: () -> Unit, nativeReader: (suspend (String) -> JSONObject)? = null, openOnEntry: Boolean = false,
    reconnect: (() -> Unit)? = null, reconnecting: Boolean = false, connectionNotice: String = "",
    reconnectDisclosure: String? = null, githubAvailable: Boolean = false,
) {
    val colors = LocalVaultorColors.current
    Surface(Modifier.fillMaxSize(), color = colors.canvas, contentColor = colors.primaryText) {
        CloudLibraryFixtureContent(lease, workspaceId, onBack, openGitHub, nativeReader, openOnEntry, reconnect, reconnecting, connectionNotice, reconnectDisclosure, githubAvailable)
    }
}

@Composable
private fun CloudLibraryFixtureContent(lease: Long, workspaceId: String, onBack: () -> Unit, openGitHub: () -> Unit, nativeReader: (suspend (String) -> JSONObject)?, openOnEntry: Boolean,
    reconnect: (() -> Unit)?, reconnecting: Boolean, connectionNotice: String, reconnectDisclosure: String?, githubAvailable: Boolean,
) {
    val screenContext = LocalContext.current
    val context = screenContext.applicationContext
    val scope = rememberCoroutineScope()
    val database = remember(context) { File(context.filesDir, "cloud-provider-fixture.sqlite").absolutePath }
    var storage by remember(lease) { mutableStateOf<SyncedStorage?>(null) }
    var view by remember(lease) { mutableStateOf<JSONObject?>(null) }
    var query by remember(lease) { mutableStateOf("") }
    var folder by remember(lease) { mutableStateOf("") }
    var recentPath by remember(lease) { mutableStateOf<String?>(null) }
    var message by remember(lease) { mutableStateOf<String?>(null) }
    var working by remember(lease) { mutableStateOf(false) }
    var confirmReconnect by remember(lease) { mutableStateOf(false) }
    val busy = working || reconnecting
    val file = view?.optJSONObject("file")
    val useInjectedTransport = cloudFixtureRequested(screenContext)
    val available = remember(screenContext, githubAvailable) {
        (if (githubAvailable) listOf(SyncedStorage.GitHub) else emptyList()) + availableCloudStorage(screenContext)
    }

    suspend fun exchange(payload: JSONObject): JSONObject {
        val request = payload.toString()
        return nativeReader?.invoke(request) ?: withContext(Dispatchers.IO) {
            VaultorRust.unwrapOk(VaultorRust.nativeCloudProviderFixture(lease, database, request)).getJSONObject("ok")
        }
    }

    fun request(op: String) = JSONObject().put("op", op).apply {
        if (nativeReader == null) put("provider", storage?.wire ?: "oneDrive")
    }

    fun run(op: String, args: JSONObject.() -> Unit = {}) {
        if (useInjectedTransport && op == "open") Log.i("VaultorCloudProbe", "open action busy=$busy working=$working")
        if (busy) return
        val payload = request(op).apply(args)
        working = true
        message = null
        scope.launch {
            try {
                val response = exchange(payload)
                if (useInjectedTransport && op == "open") {
                    val openedFile = response.optJSONObject("file")
                    Log.i("VaultorCloudProbe", "open reply file=${openedFile != null} document=${openedFile?.optJSONObject("content") != null}")
                }
                view = response
                if (op == "open") recentPath = response.optJSONObject("file")?.optString("path")
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (failure: Exception) {
                if (useInjectedTransport && op == "open") Log.i("VaultorCloudProbe", "open rejected ${failure.javaClass.simpleName}")
                message = failure.message ?: "Synced Library could not complete this step."
            } finally {
                working = false
            }
        }
    }

    fun back() {
        if (busy) return
        if (file != null) run("closeFile")
        else if (view?.optJSONArray("matches") != null) {
            query = ""
            run("search") { put("query", "") }
        } else if (folder.isNotEmpty()) folder = folder.substringBeforeLast('/', "")
        else onBack()
    }

    LaunchedEffect(reconnecting) { if (reconnecting) message = null }
    LaunchedEffect(lease) { if (nativeReader != null) run(if (openOnEntry) "openLibrary" else "status") }
    val document = file?.optJSONObject("content")
    val showNativeEditor = document != null && file != null
    BackHandler(enabled = !showNativeEditor) { back() }
    if (document != null && file != null) {
        val pool = remember(context) { EditorWebViewPool(context) }
        val haptics = remember(context) { VaultorNextHaptics(context) }
        val theme = remember(context) { VaultorPreferences(context).themeMode }
        DisposableEffect(pool) { onDispose { pool.destroy() } }
        val id = file.getString("editor")
        val path = file.getString("path")
        key(id) {
            NoteEditorScreen(
                note = OpenNoteState(id, path.substringAfterLast('/'), document, 0L),
                workspaceId = "cloud:$workspaceId", workspaceName = view?.optString("location") ?: "Synced Library",
                isHostedWorkspace = false, theme = theme, pool = pool, appScope = scope,
                collections = emptyList(), tags = emptyList(), libraryNotes = emptyList(), haptics = haptics,
                originLabel = "Synced Library", onBack = { if (!busy) run("closeFile") },
                onSave = { editor, revision, _, _, _, title, content ->
                    if (busy) SaveOutcome.Error("Wait for the current library operation.")
                    else {
                        working = true
                        try {
                            val payload = request("saveDocument").put("editor", editor).put("content", content)
                            view = exchange(payload)
                            SaveOutcome.Saved(revision + 1, title)
                        } catch (cancelled: CancellationException) {
                            throw cancelled
                        } catch (_: Exception) {
                            SaveOutcome.Error("Could not save this edit as Markdown.")
                        } finally { working = false }
                    }
                },
                onOpenLinkedNote = {}, onTogglePin = {}, onToggleMembership = { _, _, _ -> },
                onToggleTag = { _, _, _ -> }, onMoveToTrash = {}, onSaveCopy = { _, _ -> },
                syncedActions = {
                    Text(path)
                    Text(if (file.optBoolean("pending")) "Saved locally. Sync is unavailable."
                        else "Sync is unavailable. Local edits stay on this device.")
                    file.optString("conflict").takeUnless { file.isNull("conflict") || it.isBlank() }?.let {
                        Text("Review conflicting changes")
                        Text(it)
                        if (!file.isNull("onlineMarkdown")) Text(file.getString("onlineMarkdown"))
                    }
                },
            )
        }
        return
    }

    if (confirmReconnect && reconnectDisclosure != null) {
        AlertDialog(onDismissRequest = { confirmReconnect = false },
            title = { Text("Reconnect account") }, text = { Text(reconnectDisclosure) },
            confirmButton = { TextButton(onClick = { confirmReconnect = false; reconnect?.invoke() }) { Text("Agree and reconnect") } },
            dismissButton = { TextButton(onClick = { confirmReconnect = false }) { Text("Cancel") } },
        )
    }

    val pinnedReconnect = view?.takeIf { file == null && it.optBoolean("opened") }?.let { current ->
        if (nativeReader == null) !current.optBoolean("online") && current.isNull("pendingReturn")
        else reconnect != null && message?.startsWith("Reconnect") == true
    } == true
    Column(Modifier.fillMaxSize().safeDrawingPadding().padding(horizontal = 16.dp)) {
        if (pinnedReconnect) {
            Text("Offline. Saved files are available.", style = MaterialTheme.typography.bodyMedium)
            Button(onClick = {
                if (nativeReader == null) run("beginFixtureSignIn")
                else if (reconnectDisclosure != null) confirmReconnect = true else reconnect?.invoke()
            }, enabled = !busy, modifier = Modifier.heightIn(min = 48.dp)) {
                Text("Reconnect account")
            }
        }
        LazyColumn(
            Modifier.weight(1f).testTag("cloud-library-scroll"),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            item(key = "heading") {
                TextButton(onClick = { back() }, enabled = !busy) { Text(if (file == null) "Back to Library" else "Back to files") }
                Text("Synced Library", style = MaterialTheme.typography.titleLarge)
                message?.let { Text(it, color = MaterialTheme.colorScheme.error) }
                if (busy) Text("Working…")
                if (view == null && message != null && nativeReader != null) {
                    TextButton(onClick = { run(if (openOnEntry) "openLibrary" else "status") }, enabled = !busy) {
                        Text(if (openOnEntry) "Retry opening library" else "Retry connection status")
                    }
                }
            }
            view?.takeIf { file == null }?.let { current ->
                item(key = "connection") {
                    if (nativeReader != null) {
                        Text(current.getString("location"), style = MaterialTheme.typography.titleMedium)
                        Text("Sync is unavailable. Local edits stay on this device.")
                        if (connectionNotice.isNotEmpty()) Text(connectionNotice)
                        if (reconnect != null && current.optBoolean("opened") && !pinnedReconnect) {
                            TextButton(onClick = {
                                if (reconnectDisclosure != null) confirmReconnect = true else reconnect()
                            }, enabled = !busy) { Text("Reconnect account") }
                        }
                        if (!current.optBoolean("opened")) {
                            Button(onClick = { run("openLibrary") }, enabled = !busy) {
                                Text(if (current.optBoolean("hasSavedFiles")) "Open saved files" else "Download files")
                            }
                        }
                        return@item
                    }
                    val pending = current.optString("pendingReturn").takeUnless { current.isNull("pendingReturn") }
                    val online = current.optBoolean("online")
                    val opened = current.optBoolean("opened")
                    val cached = current.optBoolean("hasSavedFiles")
                    if (pending != null) {
                        fun finish(outcome: String) = run("fixtureReturn") {
                            put("state", pending)
                            put("outcome", outcome)
                        }
                        Text("Test account approval", style = MaterialTheme.typography.titleMedium)
                        Button(onClick = { finish("approved") }, enabled = !busy) { Text("Approve test account") }
                        TextButton(onClick = { finish("differentAccount") }, enabled = !busy) { Text("Return with a different account") }
                        TextButton(onClick = { finish("cancelled") }, enabled = !busy) { Text("Cancel test sign-in") }
                    } else if (online) {
                        Text(if (opened) "Test account connected" else "Library destination", style = MaterialTheme.typography.titleMedium)
                        Text(current.optString("location"))
                        if (!opened) {
                            Button(onClick = { run("openLibrary") }, enabled = !busy) { Text("Open library") }
                        }
                    } else {
                        if (!pinnedReconnect) {
                            if (cached && current.isNull("connectionNotice")) Text("Offline. Saved files are available.")
                            Button(onClick = { run("beginFixtureSignIn") }, enabled = !busy) {
                                Text(if (cached) "Reconnect account" else "Connect test account")
                            }
                        }
                        if (!opened && cached) TextButton(onClick = { run("openLibrary") }, enabled = !busy) {
                            Text("Open saved library")
                        }
                    }
                    if (!current.isNull("connectionNotice")) Text(current.getString("connectionNotice"))
                    if (opened && !online && pending == null && current.isNull("connectionNotice")) {
                        TextButton(onClick = { run("fixtureExpireSession") }, enabled = !busy) { Text("Simulate session expiry") }
                    }
                }
            }
            when {
                view == null && nativeReader == null -> item(key = "choose-storage") {
                    SyncedLibraryStoragePicker(available, storage) { storage = it }
                    Button(onClick = {
                        when (storage) {
                            SyncedStorage.GitHub -> openGitHub()
                            SyncedStorage.GoogleDrive -> if (useInjectedTransport) run("status") else
                                screenContext.startActivity(Intent().setClassName(
                                    screenContext.packageName, "com.vaultor.next.synced.GoogleDriveQualificationActivity",
                                ).putExtra("lease", lease))
                            SyncedStorage.OneDrive -> {
                                if (!useInjectedTransport) {
                                    screenContext.startActivity(Intent().setClassName(
                                        screenContext.packageName, "com.vaultor.next.synced.OneDriveQualificationActivity",
                                    ).putExtra("workspace", workspaceId).putExtra("lease", lease))
                                } else run("status")
                            }
                            null -> Unit
                        }
                    },
                        enabled = storage?.let(available::contains) == true && !busy) { Text("Continue") }
                }
                view?.optBoolean("opened") != true -> Unit
                file != null -> item(key = "file:" + file.getString("editor")) {
                    Text(file.getString("path"), style = MaterialTheme.typography.titleMedium)
                    Text(if (file.optBoolean("pending")) "Saved locally. Sync is unavailable." else "Available offline")
                    Text(file.optString("readOnlyReason", "Available to read offline"))
                    Text(file.getString("markdown"))
                    if (!file.isNull("conflict")) {
                        Text("Review conflicting changes", style = MaterialTheme.typography.titleMedium)
                        Text(file.getString("conflict"))
                        if (!file.isNull("onlineMarkdown")) {
                            Text("Online version", style = MaterialTheme.typography.labelLarge)
                            Text(file.getString("onlineMarkdown"))
                        }
                    }
                }
                else -> {
                    val paths = pathList(view?.optJSONArray("paths"))
                    val matches = view?.optJSONArray("matches")?.let(::pathList)
                    val folderPaths = pathList(view?.optJSONArray("folders"))
                    val current = folder.takeIf { it.isEmpty() || it in folderPaths || paths.any { path -> path.startsWith("$it/") } }.orEmpty()
                    val prefix = if (current.isEmpty()) "" else "$current/"
                    val visible = paths.filter { it.startsWith(prefix) }.map { it.removePrefix(prefix) }
                    val folders = if (matches == null) {
                        val cached = folderPaths.filter { it.startsWith(prefix) && it != current }
                            .map { it.removePrefix(prefix).substringBefore('/') }
                        (cached + visible.mapNotNull { name -> name.substringBefore('/').takeIf { '/' in name } }).distinct()
                    } else emptyList()
                    val files = matches ?: visible.filter { '/' !in it }.map { prefix + it }
                    item(key = "search") {
                        OutlinedTextField(query, { query = it }, enabled = !busy, singleLine = true,
                            label = { Text("Search files offline") }, modifier = Modifier.fillMaxWidth().testTag("cloud-search"))
                        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            TextButton(onClick = { run("search") { put("query", query) } }, enabled = !busy) { Text("Search") }
                            if (matches != null) {
                                TextButton(onClick = { query = ""; run("search") { put("query", "") } }, enabled = !busy) {
                                    Text("Clear search")
                                }
                            }
                            TextButton(onClick = { query = ""; run("refresh") },
                                enabled = !busy && (nativeReader != null || (view?.optBoolean("online") == true && view?.isNull("pendingReturn") == true))) {
                                Text("Refresh files")
                            }
                        }
                        if (matches == null && current.isNotEmpty()) {
                            TextButton(onClick = { folder = current.substringBeforeLast('/', "") }, enabled = !busy) { Text("Parent folder") }
                            Text(current)
                        }
                        if (files.isEmpty() && folders.isEmpty()) Text(if (matches == null) "No supported files in this folder." else "No matching files.")
                    }
                    val recentInFolder = matches == null && recentPath?.let(files::contains) == true
                    val folderRows = folders.map { prefix + it }
                    val rows = if (recentInFolder) files.sortedBy { it != recentPath } + folderRows else folderRows + files
                    items(rows, key = { it }) { path ->
                        if (path in folderRows) {
                            TextButton(onClick = { folder = path }, enabled = !busy) { Text("${path.substringAfterLast('/')}/") }
                        } else {
                            val probe = if (useInjectedTransport) Modifier.pointerInput(Unit) {
                                awaitPointerEventScope {
                                    while (true) {
                                        val event = awaitPointerEvent(PointerEventPass.Initial)
                                        if (event.type == PointerEventType.Press || event.type == PointerEventType.Release) {
                                            Log.i("VaultorCloudProbe", "file row pointer ${event.type}")
                                        }
                                    }
                                }
                            } else Modifier
                            TextButton(onClick = { run("open") { put("path", path) } }, enabled = !busy,
                                modifier = probe.heightIn(min = 48.dp).testTag("cloud-file-row")) {
                                Text(if (matches == null) path.substringAfterLast('/') else path)
                            }
                        }
                    }
                    if (nativeReader == null && view?.optBoolean("online") == true && view?.isNull("pendingReturn") == true) {
                        item(key = "fixture-actions") {
                            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                TextButton(onClick = { run("workOffline") }, enabled = !busy) { Text("Work offline") }
                                TextButton(onClick = { run("fixturePartialRefresh") }, enabled = !busy) { Text("Simulate partial refresh") }
                            }
                        }
                    }
                }
            }
        }
    }
}

private fun pathList(rows: JSONArray?): List<String> =
    if (rows == null) emptyList() else List(rows.length(), rows::getString)
