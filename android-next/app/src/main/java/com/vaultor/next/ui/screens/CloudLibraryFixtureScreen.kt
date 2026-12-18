package com.vaultor.next.ui.screens

import android.content.Intent
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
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

@Composable
internal fun CloudLibraryFixtureScreen(lease: Long, workspaceId: String, onBack: () -> Unit, openGitHub: () -> Unit, nativeReader: (suspend (String) -> JSONObject)? = null, openOnEntry: Boolean = false) {
    val colors = LocalVaultorColors.current
    Surface(Modifier.fillMaxSize(), color = colors.canvas, contentColor = colors.primaryText) {
        CloudLibraryFixtureContent(lease, workspaceId, onBack, openGitHub, nativeReader, openOnEntry)
    }
}

@Composable
private fun CloudLibraryFixtureContent(lease: Long, workspaceId: String, onBack: () -> Unit, openGitHub: () -> Unit, nativeReader: (suspend (String) -> JSONObject)?, openOnEntry: Boolean) {
    val screenContext = LocalContext.current
    val context = screenContext.applicationContext
    val scope = rememberCoroutineScope()
    val database = remember(context) { File(context.filesDir, "cloud-provider-fixture.sqlite").absolutePath }
    var storage by remember(lease) { mutableStateOf<SyncedStorage?>(null) }
    var view by remember(lease) { mutableStateOf<JSONObject?>(null) }
    var text by remember(lease) { mutableStateOf("") }
    var query by remember(lease) { mutableStateOf("") }
    var folder by remember(lease) { mutableStateOf("") }
    var message by remember(lease) { mutableStateOf<String?>(null) }
    var busy by remember(lease) { mutableStateOf(false) }
    val file = view?.optJSONObject("file")
    val dirty = file != null && text != file.getString("markdown")

    fun run(op: String, args: JSONObject.() -> Unit = {}) {
        if (busy) return
        val request = JSONObject().put("op", op).apply(args).toString()
        busy = true
        message = null
        scope.launch {
            try {
                val response = nativeReader?.invoke(request) ?: withContext(Dispatchers.IO) {
                    VaultorRust.unwrapOk(VaultorRust.nativeCloudProviderFixture(lease, database, request)).getJSONObject("ok")
                }
                view = response
                text = response.optJSONObject("file")?.getString("markdown").orEmpty()
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (failure: Exception) {
                message = failure.message ?: "Synced Library could not complete this step."
            } finally {
                busy = false
            }
        }
    }

    fun back() {
        if (busy) return
        if (dirty) message = "Save locally before closing this file."
        else if (file != null) run("closeFile")
        else onBack()
    }

    LaunchedEffect(lease) { if (nativeReader != null) run(if (openOnEntry) "openLibrary" else "status") }
    val document = file?.optJSONObject("content")
    val showNativeEditor = nativeReader != null && document != null && file != null
    BackHandler(enabled = !showNativeEditor) { back() }
    if (nativeReader != null && document != null && file != null) {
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
                        busy = true
                        try {
                            val payload = JSONObject().put("op", "saveDocument").put("editor", editor).put("content", content)
                            view = nativeReader(payload.toString())
                            SaveOutcome.Saved(revision + 1, title)
                        } catch (cancelled: CancellationException) {
                            throw cancelled
                        } catch (_: Exception) {
                            SaveOutcome.Error("Could not save this edit as Markdown.")
                        } finally { busy = false }
                    }
                },
                onOpenLinkedNote = {}, onTogglePin = {}, onToggleMembership = { _, _, _ -> },
                onToggleTag = { _, _, _ -> }, onMoveToTrash = {}, onSaveCopy = { _, _ -> },
                syncedActions = {
                    Text(path)
                    Text("Sync is unavailable. Local edits stay on this device.")
                },
            )
        }
        return
    }

    LazyColumn(
        Modifier.fillMaxSize().safeDrawingPadding().padding(horizontal = 16.dp).testTag("cloud-library-scroll"),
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
                    if (opened) {
                        TextButton(onClick = { run("workOffline") }, enabled = !busy) { Text("Work offline") }
                    } else {
                        Button(onClick = { run("openLibrary") }, enabled = !busy) { Text("Open library") }
                    }
                } else {
                    if (cached) Text("Offline. Saved files are available.")
                    Button(onClick = { run("beginFixtureSignIn") }, enabled = !busy) {
                        Text(if (cached) "Reconnect test account" else "Connect test account")
                    }
                    if (!opened && cached) TextButton(onClick = { run("openLibrary") }, enabled = !busy) {
                        Text("Open saved library")
                    }
                }
                if (!current.isNull("connectionNotice")) Text(current.getString("connectionNotice"))
            }
        }
        when {
            view == null && nativeReader == null -> item(key = "choose-storage") {
                val available = listOf(SyncedStorage.GitHub, SyncedStorage.OneDrive) +
                    if (BuildConfig.GOOGLE_DRIVE_QUALIFICATION &&
                        runCatching { VaultorRust.nativeGoogleDriveAvailable() }.getOrDefault(false)) {
                        listOf(SyncedStorage.GoogleDrive)
                    } else emptyList()
                SyncedLibraryStoragePicker(available, storage) { storage = it }
                Text("OneDrive uses a disposable example in this build.")
                if (BuildConfig.CLOUD_NATIVE_AUTH && BuildConfig.ONEDRIVE_QUALIFICATION_CLIENT.isNotEmpty()) {
                    TextButton(onClick = {
                        screenContext.startActivity(Intent().setClassName(
                            screenContext.packageName, "com.vaultor.next.synced.OneDriveQualificationActivity",
                        ).putExtra("workspace", workspaceId).putExtra("lease", lease))
                    }) { Text("Verify native OneDrive sign-in") }
                }
                Button(onClick = {
                    when (storage) {
                        SyncedStorage.GitHub -> openGitHub()
                        SyncedStorage.GoogleDrive -> screenContext.startActivity(Intent().setClassName(
                            screenContext.packageName, "com.vaultor.next.synced.GoogleDriveQualificationActivity",
                        ).putExtra("lease", lease))
                        else -> run(if (openOnEntry) "openLibrary" else "status")
                    }
                },
                    enabled = storage != null && !busy) { Text("Continue") }
            }
            view?.optBoolean("opened") != true -> Unit
            file != null -> item(key = "file:" + file.getString("editor")) {
                Text(file.getString("path"), style = MaterialTheme.typography.titleMedium)
                Text(when {
                    dirty -> "Unsaved changes"
                    file.optBoolean("protected") -> "Protected draft"
                    file.optBoolean("pending") -> if (nativeReader == null) "Saved locally. Changes waiting to sync." else "Saved locally. Sync is unavailable."
                    else -> "Available offline"
                })
                OutlinedTextField(value = text, onValueChange = { text = it }, enabled = !busy,
                    readOnly = nativeReader != null || !file.optBoolean("editable"), label = { Text("Markdown") },
                    modifier = Modifier.fillMaxWidth().testTag("cloud-markdown"), minLines = 5)
                Button(onClick = { run("save") { put("editor", file.getString("editor")); put("markdown", text) } },
                    enabled = dirty && !busy) { Text("Save locally") }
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
                val current = folder.takeIf { it.isEmpty() || paths.any { path -> path.startsWith("$it/") } }.orEmpty()
                val prefix = if (current.isEmpty()) "" else "$current/"
                val visible = paths.filter { it.startsWith(prefix) }.map { it.removePrefix(prefix) }
                val folders = if (matches == null) visible.mapNotNull { name -> name.substringBefore('/').takeIf { '/' in name } }.distinct() else emptyList()
                val files = matches ?: visible.filter { '/' !in it }.map { prefix + it }
                item(key = "search") {
                    OutlinedTextField(query, { query = it }, enabled = !busy, singleLine = true,
                        label = { Text("Search files offline") }, modifier = Modifier.fillMaxWidth().testTag("cloud-search"))
                    TextButton(onClick = { run("search") { put("query", query) } }, enabled = !busy) { Text("Search") }
                    if (matches != null) TextButton(onClick = { query = ""; run("search") { put("query", "") } }, enabled = !busy) { Text("Clear search") }
                    TextButton(onClick = { query = ""; run("refresh") },
                        enabled = !busy && (nativeReader != null || (view?.optBoolean("online") == true && view?.isNull("pendingReturn") == true))) {
                        Text("Refresh files")
                    }
                    if (matches == null && current.isNotEmpty()) {
                        TextButton(onClick = { folder = current.substringBeforeLast('/', "") }, enabled = !busy) { Text("Parent folder") }
                        Text(current)
                    }
                    if (files.isEmpty() && folders.isEmpty()) Text(if (matches == null) "No files downloaded here yet." else "No matching files.")
                }
                items(folders, key = { "folder:$it" }) { name ->
                    TextButton(onClick = { folder = prefix + name }, enabled = !busy) { Text("$name/") }
                }
                items(files, key = { "file:$it" }) { path ->
                    TextButton(onClick = { run("open") { put("path", path) } }, enabled = !busy) {
                        Text(if (matches == null) path.substringAfterLast('/') else path)
                    }
                }
            }
        }
    }
}

private fun pathList(rows: JSONArray?): List<String> =
    if (rows == null) emptyList() else List(rows.length(), rows::getString)
