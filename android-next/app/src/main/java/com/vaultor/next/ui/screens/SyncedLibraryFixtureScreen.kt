package com.vaultor.next.ui.screens

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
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
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import com.vaultor.next.nativebridge.VaultorRust
import com.vaultor.next.synced.fixtureHttpsFailure
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.io.File

@Composable
internal fun SyncedLibraryFixtureScreen(workspaceId: String, mockGithub: Boolean, onBack: () -> Unit) {
    val context = LocalContext.current.applicationContext
    val database = remember(context, mockGithub) {
        val name = if (mockGithub) "synced-library-github-fixture.sqlite" else "synced-library-fixture.sqlite"
        File(context.noBackupFilesDir, name)
    }
    val scope = rememberCoroutineScope()
    var view by remember(workspaceId) { mutableStateOf<JSONObject?>(null) }
    var markdown by remember(workspaceId) { mutableStateOf("") }
    var message by remember(workspaceId) { mutableStateOf<String?>(null) }
    var busy by remember(workspaceId) { mutableStateOf(false) }
    var confirmLeave by remember(workspaceId) { mutableStateOf(false) }
    val saved = view
    val dirty = saved != null && markdown != saved.getString("markdown")

    fun send(op: String, field: String? = null, value: String? = null, httpsFailure: String? = null) {
        if (busy) return
        val request = JSONObject().put("op", op)
        when (op) {
            "open" -> request.put("sample", "plan")
            "connect" -> request.put("repository", "notesSandbox")
            else -> request.put("session", view?.getString("session") ?: return)
        }
        field?.let { request.put(it, value) }
        busy = true
        message = null
        scope.launch {
            try {
                val transport = httpsFailure?.let(::fixtureHttpsFailure)
                fun runCommand(): JSONObject {
                    fun execute(command: JSONObject): JSONObject = VaultorRust.unwrapOk(
                        VaultorRust.nativeSyncedFixture(
                            database.absolutePath, workspaceId, command.toString(), mockGithub, transport,
                        ),
                    ).getJSONObject("ok")

                    if (mockGithub && op == "open") {
                        val selection = execute(JSONObject().put("op", "status"))
                        if (selection.isNull("branch")) {
                            execute(JSONObject().put("op", "connect").put("repository", "notesSandbox"))
                            execute(JSONObject().put("op", "selectBranch").put("branch", "main"))
                        }
                    }

                    val response = execute(request)
                    return if (mockGithub) {
                        response.getJSONObject("note")
                            .put("offline", response.getString("connection") == "offline")
                            .put("authorizationRequired", response.getString("connection") == "revoked")
                    } else {
                        response
                    }
                }
                val result = transport?.run(::runCommand) ?: withContext(Dispatchers.IO) { runCommand() }
                view = result
                markdown = result.getString("markdown")
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (error: Exception) {
                message = error.message
            } catch (_: UnsatisfiedLinkError) {
                message = "This debug build does not include the native sync fixture."
            } finally {
                busy = false
            }
        }
    }

    fun back() {
        if (!busy) {
            if (dirty) confirmLeave = true else onBack()
        }
    }

    LaunchedEffect(workspaceId) { send("open") }
    BackHandler { back() }

    Column(
        modifier = Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        TextButton(onClick = { back() }, enabled = !busy) { Text("Back to Library") }
        Text(
            if (mockGithub) "Synced Library GitHub fixture" else "Synced Library fixture",
            style = MaterialTheme.typography.titleLarge,
        )
        Text(if (mockGithub) "Sample Markdown with simulated GitHub replies." else "Sample Markdown only. This fixture uses a simulated provider.")
        message?.let { Text(it, color = MaterialTheme.colorScheme.error) }
        if (saved == null) {
            Button(onClick = { send("open") }, enabled = !busy) { Text(if (busy) "Opening…" else "Open sample") }
        } else {
            val offline = saved.getBoolean("offline")
            val authorizationRequired = saved.getBoolean("authorizationRequired")
            Text(when {
                offline -> "Offline"
                authorizationRequired -> if (mockGithub) "Reconnect required · Access revoked" else "Reconnect required · Authorization expired"
                else -> "Online"
            })
            Text(if (dirty) "Unsaved editor changes" else when (saved.getString("local")) {
                "queued" -> "Saved on this device · Pending sync"
                "protectedDraft" -> "Saved on this device · Protected draft"
                else -> "Cached Markdown"
            })
            if (saved.getString("attempt") == "retry") Text("Sync needs a retry")
            if (saved.getString("attempt") == "confirmed") Text("Sync confirmed")
            if (!saved.isNull("conflict")) {
                Text("Sync conflict · Remote note " + saved.getString("conflict"))
                if (!saved.isNull("cachedMarkdown")) {
                    Text("Cached remote Markdown")
                    Text(saved.getString("cachedMarkdown"))
                }
            }
            OutlinedTextField(
                value = markdown,
                onValueChange = { markdown = it },
                enabled = !busy,
                modifier = Modifier.fillMaxWidth().testTag("synced_fixture_markdown"),
                label = { Text("Sample Markdown") },
                minLines = 4,
            )
            Button(onClick = { send("save", "markdown", markdown) }, enabled = dirty && !busy) {
                Text("Save Markdown")
            }
            val reconnect = offline || authorizationRequired
            TextButton(
                onClick = {
                    if (mockGithub && reconnect) send("connect")
                    else send("scenario", "condition", if (reconnect) "online" else "offline")
                },
                enabled = !dirty && !busy,
            ) { Text(if (reconnect) "Simulate reconnect" else "Simulate offline") }
            TextButton(onClick = { send("sync") }, enabled = !dirty && !busy) { Text("Sync sample") }
            TextButton(
                onClick = { send("scenario", "condition", if (mockGithub) "revoke" else "expireAuthorization") },
                enabled = !dirty && !busy && !offline && !authorizationRequired,
            ) { Text(if (mockGithub) "Simulate access revocation" else "Simulate expired authorization") }
            TextButton(
                onClick = { send("scenario", "condition", "loseConfirmation") },
                enabled = !dirty && !busy && !offline && !authorizationRequired,
            ) { Text("Simulate lost confirmation") }
            TextButton(onClick = { send("scenario", "condition", "competingEdit") }, enabled = !dirty && !busy && !offline) {
                Text("Simulate remote edit")
            }
            if (mockGithub) {
                for ((mode, label) in listOf(
                    "interrupted" to "Simulate HTTPS interruption",
                    "denied" to "Simulate HTTPS access denial",
                    "redirect" to "Simulate HTTPS redirect",
                    "oversized" to "Simulate oversized HTTPS response",
                )) {
                    TextButton(
                        onClick = { send("sync", httpsFailure = mode) },
                        enabled = !dirty && !busy && !reconnect,
                    ) { Text(label) }
                }
            }
        }
    }

    if (confirmLeave) {
        AlertDialog(
            onDismissRequest = { confirmLeave = false },
            title = { Text("Discard unsaved changes?") },
            text = { Text("Your last saved edit will remain on this device.") },
            confirmButton = { TextButton(onClick = onBack) { Text("Discard") } },
            dismissButton = { TextButton(onClick = { confirmLeave = false }) { Text("Keep editing") } },
        )
    }
}
