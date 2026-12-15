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
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.io.File

@Composable
internal fun SyncedLibraryFixtureScreen(workspaceId: String, onBack: () -> Unit) {
    val context = LocalContext.current.applicationContext
    val database = remember(context) { File(context.noBackupFilesDir, "synced-library-fixture.sqlite") }
    val scope = rememberCoroutineScope()
    var view by remember(workspaceId) { mutableStateOf<JSONObject?>(null) }
    var markdown by remember(workspaceId) { mutableStateOf("") }
    var message by remember(workspaceId) { mutableStateOf<String?>(null) }
    var busy by remember(workspaceId) { mutableStateOf(false) }
    var confirmLeave by remember(workspaceId) { mutableStateOf(false) }
    val saved = view
    val dirty = saved != null && markdown != saved.getString("markdown")

    fun send(op: String, field: String? = null, value: String? = null) {
        if (busy) return
        val request = JSONObject().put("op", op)
        if (op == "open") request.put("sample", "plan")
        else request.put("session", view?.getString("session") ?: return)
        field?.let { request.put(it, value) }
        busy = true
        message = null
        scope.launch {
            try {
                val result = withContext(Dispatchers.IO) {
                    VaultorRust.unwrapOk(
                        VaultorRust.nativeSyncedFixture(database.absolutePath, workspaceId, request.toString()),
                    ).getJSONObject("ok")
                }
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
        Text("Synced Library fixture", style = MaterialTheme.typography.titleLarge)
        Text("Sample Markdown only. This fixture uses a simulated provider.")
        message?.let { Text(it, color = MaterialTheme.colorScheme.error) }
        if (saved == null) {
            Button(onClick = { send("open") }, enabled = !busy) { Text(if (busy) "Opening…" else "Open sample") }
        } else {
            val offline = saved.getBoolean("offline")
            val authorizationRequired = saved.getBoolean("authorizationRequired")
            Text(when {
                offline -> "Offline"
                authorizationRequired -> "Reconnect required · Authorization expired"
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
            TextButton(
                onClick = { send("scenario", "condition", if (offline || authorizationRequired) "online" else "offline") },
                enabled = !dirty && !busy,
            ) { Text(if (offline || authorizationRequired) "Simulate reconnect" else "Simulate offline") }
            TextButton(onClick = { send("sync") }, enabled = !dirty && !busy) { Text("Sync sample") }
            TextButton(
                onClick = { send("scenario", "condition", "expireAuthorization") },
                enabled = !dirty && !busy && !offline && !authorizationRequired,
            ) { Text("Simulate expired authorization") }
            TextButton(
                onClick = { send("scenario", "condition", "loseConfirmation") },
                enabled = !dirty && !busy && !offline && !authorizationRequired,
            ) { Text("Simulate lost confirmation") }
            TextButton(onClick = { send("scenario", "condition", "competingEdit") }, enabled = !dirty && !busy && !offline) {
                Text("Simulate remote edit")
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
