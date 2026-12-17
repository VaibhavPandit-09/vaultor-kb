package com.vaultor.next.ui.screens

import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import androidx.compose.runtime.key
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.Surface
import androidx.compose.ui.text.font.FontFamily
import com.vaultor.next.ui.theme.LocalVaultorColors
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalUriHandler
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

private const val VERIFICATION_URI = "https://github.com/login/device"

private fun JSONObject.stringOrNull(name: String): String? = if (isNull(name)) null else getString(name)
private fun JSONArray?.strings(): List<String> = if (this == null) emptyList() else List(length(), ::getString)

@Composable
internal fun GitHubSetupScreen(lease: Long, disposable: Boolean, onBack: () -> Unit) {
    val colors = LocalVaultorColors.current
    Surface(Modifier.fillMaxSize(), color = colors.canvas, contentColor = colors.primaryText) {
        GitHubSetupContent(lease, disposable, onBack)
    }
}

@Composable
private fun GitHubSetupContent(lease: Long, disposable: Boolean, onBack: () -> Unit) {
    val context = LocalContext.current.applicationContext
    val uriHandler = LocalUriHandler.current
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
    var showConnection by remember(lease) { mutableStateOf(false) }
    var writeRemoved by remember(lease) { mutableStateOf(false) }
    var deletedReview by remember(lease) { mutableStateOf(false) }
    var markdown by remember(lease) { mutableStateOf("") }
    var discard by remember(lease) { mutableStateOf(false) }
    val auth = response?.optJSONObject("authorization")
    val pending = auth?.optJSONObject("authorization")
    val handle = auth?.stringOrNull("connectionHandle")
    val selectedRepo = response?.optJSONObject("selectedRepository")
    val publicWarning = if (selectedRepo?.optBoolean("public") == true)
        "This repository is public. Anyone can read changes you sync." else null
    val repositoryName = selectedRepo?.stringOrNull("name")
    var repositories by remember(lease) { mutableStateOf<List<JSONObject>?>(null) }
    val branch = response?.stringOrNull("branch")
    val library = response?.optJSONObject("library")
    val note = library?.optJSONObject("note")
    val editor = note?.stringOrNull("editor")
    val folder = response?.stringOrNull("folder").orEmpty()
    var choosing by remember(lease, branch) { mutableStateOf(false) }
    var proposed by remember(lease, repositoryName, branch, folder) { mutableStateOf(folder) }
    var query by remember(lease, repositoryName, branch, folder) { mutableStateOf(library?.optString("query").orEmpty()) }
    var replaceLocal by remember(editor) { mutableStateOf(false) }
    val dirty = note != null && markdown != note.getString("markdown")

    fun send(op: String, argument: String? = null) {
        if (busy) return
        val request = JSONObject().put("op", op)
        when (op) {
            "poll", "cancel" -> request.put("id", pending?.stringOrNull("id") ?: return)
            "listRepositories", "selectRepository", "selectFolder", "resolve", "listBranches", "selectBranch", "pull", "sync" -> request.put("handle", handle ?: return)
        }
        when (op) {
            "selectRepository" -> request.put("choice", argument ?: return)
            "selectBranch" -> request.put("branch", argument ?: return)
            "selectFolder" -> request.put("folder", argument ?: return)
            "search" -> request.put("query", argument ?: return)
            "resolve" -> request.put("editor", editor ?: return).put("keep", argument == "local")
            "openNote" -> request.put("path", argument ?: return)
            "saveNote", "sync", "fixtureCompete" -> request.put("editor", editor ?: return)
        }
        if (op == "saveNote") request.put("markdown", markdown)
        if (op in setOf("listRepositories", "selectRepository", "disconnect")) {
            repositories = null
            catalog = null
        }
        busy = true
        notice = null
        message = null
        scope.launch {
            try {
                val transport = fixture?.operation {
                    connectivity?.let { manager ->
                        manager.getNetworkCapabilities(manager.activeNetwork)
                            ?.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
                    } == true
                } ?: GitHubSetupHttps.production()
                val value = transport.run {
                    val raw = if (disposable) {
                        VaultorRust.nativeGitHubSetupFixture(lease, request.toString(), database.absolutePath, transport, vault)
                    } else {
                        VaultorRust.nativeGitHubSetup(lease, request.toString(), database.absolutePath, transport, vault)
                    }
                    VaultorRust.unwrapOk(raw).getJSONObject("ok")
                }
                response = value
                message = value.stringOrNull("message")
                notice = value.stringOrNull("notice")
                val newCatalog = value.optJSONObject("catalog")
                val newHandle = value.getJSONObject("authorization").stringOrNull("connectionHandle")
                if (op in setOf("selectFolder", "selectRepository") && message == null) query = ""
                if (newHandle == null) repositories = null
                value.optJSONArray("repositories")?.let { choices ->
                    repositories = List(choices.length()) { choices.getJSONObject(it) }
                }
                if (newHandle == null) catalog = null
                else if (newCatalog != null) catalog = newCatalog
                // Keep an unsaved buffer whenever the native operation refuses the save.
                if (!dirty || (op == "saveNote" && message == null) || op == "closeNote") {
                    markdown = value.optJSONObject("library")?.optJSONObject("note")
                        ?.getString("markdown").orEmpty()
                }
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (failure: Exception) {
                message = failure.message ?: "GitHub Synced Library is unavailable."
            } catch (_: UnsatisfiedLinkError) {
                message = "GitHub Synced Library is unavailable in this build."
            } finally {
                busy = false
            }
        }
    }

    fun back() {
        if (busy) return
        if (dirty) discard = true
        else if (note != null) send("closeNote")
        else onBack()
    }

    LaunchedEffect(lease) { send("status") }
    LaunchedEffect(pending, busy) {
        if (pending != null && !busy) {
            delay(minOf(pending.getLong("pollAfterMs"), pending.getLong("expiresInMs")).coerceAtLeast(100))
            send("poll")
        }
    }
    BackHandler { back() }

    if (note != null) {
        Column(
            Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            TextButton(onClick = { back() }, enabled = !busy) { Text("Back to Synced notes") }
            Text(note.getString("path"), style = MaterialTheme.typography.titleLarge)
            repositoryName?.let { Text(it) }
            publicWarning?.let { Text(it, color = MaterialTheme.colorScheme.error) }
            branch?.let { Text(it, style = MaterialTheme.typography.bodyMedium) }
            if (dirty) Text("Unsaved changes")
            else if (note.getBoolean("protected")) Text("Protected draft")
            else if (note.getBoolean("pending")) Text("Pending sync")
            else Text("Cached Markdown")
            notice?.let { Text(it) }
            message?.let { Text(it, color = MaterialTheme.colorScheme.error) }
            OutlinedTextField(
                value = markdown,
                onValueChange = { markdown = it },
                enabled = !busy,
                modifier = Modifier.fillMaxWidth(),
                label = { Text("Markdown") },
                minLines = 5,
            )
            Button(onClick = { send("saveNote") }, enabled = dirty && !busy) { Text("Save Markdown") }
            TextButton(onClick = { send("sync") }, enabled = !dirty && !busy && handle != null && note.getBoolean("pending")) {
                Text("Sync note")
            }
            TextButton(onClick = { send("pull") }, enabled = !dirty && !busy && handle != null) { Text("Pull branch") }
            note.stringOrNull("conflict")?.let { conflict ->
                HorizontalDivider()
                Text(conflict, style = MaterialTheme.typography.titleMedium)
                Text("Remote Markdown", style = MaterialTheme.typography.labelLarge)
                Text(note.stringOrNull("remoteMarkdown") ?: "The note is absent from the remote branch.")
                Text("Both choices check GitHub again. Only Sync note publishes changes.")
                val canResolve = !dirty && !busy && handle != null
                Button(onClick = { send("resolve", "local") }, enabled = canResolve) { Text("Keep local version") }
                TextButton(onClick = { replaceLocal = true }, enabled = canResolve) { Text("Use repository version") }
            }
            if (fixture != null) {
                TextButton(onClick = { send("fixtureCompete") }, enabled = !dirty && !busy) {
                    Text("Simulate competing edit")
                }
            }
        }
    } else {
        val paths = library?.optJSONArray("paths").strings()
        val queued = library?.optJSONArray("pendingPaths").strings().toSet()
        LazyColumn(
            Modifier.fillMaxSize().padding(horizontal = 16.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            item {
                TextButton(onClick = { back() }, enabled = !busy) { Text("Back to Library") }
                Text("Synced notes", style = MaterialTheme.typography.titleLarge)
                selectedRepo?.let {
                    val visibility = if (it.getBoolean("public")) "Public" else "Private"
                    Text("Selected repository · $repositoryName · $visibility")
                }
                publicWarning?.let { Text(it, color = MaterialTheme.colorScheme.error) }
                branch?.let { Text("Selected branch · $it") }
                message?.let { Text(it, color = MaterialTheme.colorScheme.error) }
                notice?.let { Text(it) }
                if (branch != null) {
                    Text(if (folder.isEmpty()) "Repository root" else "Folder · $folder")
                    TextButton(onClick = { proposed = folder; choosing = true }, enabled = !busy && handle != null) {
                        Text("Choose folder")
                    }
                    OutlinedTextField(query, { query = it }, enabled = !busy, singleLine = true,
                        label = { Text("Search cached paths and Markdown") }, modifier = Modifier.fillMaxWidth())
                    TextButton(onClick = { send("search", query) }, enabled = !busy) { Text("Search offline") }
                    if (!library?.optString("query").isNullOrEmpty()) {
                        TextButton(onClick = { query = ""; send("search", "") }, enabled = !busy) {
                            Text("Clear search · " + library?.optString("query").orEmpty())
                        }
                    }
                    TextButton(onClick = { showConnection = !showConnection }, enabled = !busy) {
                        Text(if (showConnection) "Hide connection and branches" else "Connection and branches")
                    }
                    TextButton(onClick = { send("pull") }, enabled = !busy && handle != null) { Text("Pull branch") }
                    if (library?.optBoolean("hasSnapshot") != true) Text("Pull this branch to cache its notes.")
                    else if (paths.isEmpty()) Text("No matching cached Markdown notes")
                }
            }
            if (showConnection || branch == null) {
                item {
                    when {
                        pending != null -> {
                            Text("Waiting for approval")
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
                            if (!disposable && pending.optString("verificationUri") == VERIFICATION_URI) {
                                TextButton(onClick = { uriHandler.openUri(VERIFICATION_URI) }) { Text("Open GitHub verification") }
                            }
                            TextButton(onClick = { send("cancel") }, enabled = !busy) { Text("Cancel authorization") }
                        }
                        handle != null -> {
                            Text("GitHub connected")
                            TextButton(onClick = { send("listRepositories") }, enabled = !busy) {
                                Text("Load repositories")
                            }
                            if (repositories?.isEmpty() == true) Text("No eligible repositories. Check the selected installation and your write access.")
                            if (selectedRepo != null) {
                                TextButton(onClick = { send("listBranches") }, enabled = !busy) { Text("Load branches") }
                            }
                            catalog?.let { listing ->
                                Text(listing.getString("account"))
                                Text(listing.getString("repository"))
                                Text(listing.getString("visibility"))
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
                            Button(onClick = { send("connect") }, enabled = !busy) { Text("Connect GitHub") }
                        }
                        busy -> Text("Opening Synced Library…")
                    }
                }
                if (handle != null) {
                    items(repositories.orEmpty(), key = { "repo:" + it.getString("choice") }) { item ->
                        val label = item.getJSONObject("label")
                        val visibility = if (label.getBoolean("public")) "Public" else "Private"
                        TextButton(onClick = { send("selectRepository", item.getString("choice")) }, enabled = !busy) {
                            Text(label.getString("name") + " · " + visibility)
                        }
                    }
                    val branches = catalog?.optJSONArray("branches").strings()
                    items(branches, key = { "branch:$it" }) { option ->
                        TextButton(onClick = { send("selectBranch", option) }, enabled = !busy) {
                            Text(if (option == catalog?.stringOrNull("defaultBranch")) "$option (default)" else option)
                        }
                    }
                    item {
                        TextButton(onClick = { send("disconnect") }, enabled = !busy) { Text("Disconnect GitHub") }
                    }
                }
            }
            items(paths, key = { "note:$it" }) { path ->
                TextButton(onClick = { send("openNote", path) }, enabled = !busy, modifier = Modifier.fillMaxWidth()) {
                    Column(Modifier.fillMaxWidth()) {
                        Text(path)
                        if (path in queued) Text("Pending sync", style = MaterialTheme.typography.bodySmall)
                    }
                }
            }
        }
    }

    if (choosing) {
        AlertDialog(
            onDismissRequest = { choosing = false },
            title = { Text("Choose folder") },
            text = {
                Column {
                    OutlinedTextField(proposed, { proposed = it }, singleLine = true,
                        label = { Text("Exact folder path, for example Journal") })
                    Text("Selection verifies the folder. Pull separately to cache notes.")
                    TextButton(onClick = { choosing = false; send("selectFolder", "") }) { Text("Use repository root") }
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
    if (discard) {
        AlertDialog(
            onDismissRequest = { discard = false },
            title = { Text("Discard unsaved changes?") },
            text = { Text("Your last saved edit will remain on this device.") },
            confirmButton = { TextButton(onClick = { discard = false; send("closeNote") }) { Text("Discard") } },
            dismissButton = { TextButton(onClick = { discard = false }) { Text("Keep editing") } },
        )
    }
}
