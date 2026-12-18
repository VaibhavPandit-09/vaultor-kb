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
import androidx.compose.ui.unit.dp
import com.vaultor.next.nativebridge.VaultorRust
import com.vaultor.next.synced.GitHubGrantVault
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.io.File

@Composable
internal fun GitHubAuthorizationFixtureScreen(workspace: String, onBack: () -> Unit) {
    val context = LocalContext.current.applicationContext
    val database = remember(context) { File(context.noBackupFilesDir, "synced-github-auth-fixture.sqlite") }
    val vault = remember(context) {
        GitHubGrantVault(File(context.noBackupFilesDir, "synced-github-auth-fixture-grants"))
    }
    val scope = rememberCoroutineScope()
    var result by remember { mutableStateOf<JSONObject?>(null) }
    var busy by remember { mutableStateOf(false) }
    var markdown by remember { mutableStateOf("") }
    var message by remember { mutableStateOf<String?>(null) }
    var leaving by remember { mutableStateOf(false) }
    val authorization = result?.optJSONObject("authorization")
    val pending = authorization?.optJSONObject("authorization")
    val handle = authorization?.optString("connectionHandle")?.takeUnless { it.isEmpty() || it == "null" }
    val note = result?.optJSONObject("library")?.optJSONObject("note")
    val dirty = note != null && markdown != note.getString("markdown")

    fun send(op: String) {
        if (busy) return
        val request = JSONObject().put("op", op)
        when (op) {
            "poll", "approve", "cancel", "expire" -> request.put("id", pending?.getString("id") ?: return)
            "save", "sync" -> request.put("session", note?.getString("session") ?: return)
        }
        if (op == "save") request.put("markdown", markdown)
        if (op in listOf("sync", "refresh", "loseRefresh", "revoke")) request.put("handle", handle ?: return)
        busy = true
        message = null
        scope.launch {
            try {
                val response = withContext(Dispatchers.IO) {
                    VaultorRust.unwrapOk(VaultorRust.nativeGitHubAuthorizationFixture(
                        database.absolutePath, workspace, request.toString(), vault,
                    )).getJSONObject("ok")
                }
                result = response
                markdown = response.optJSONObject("library")?.optJSONObject("note")?.getString("markdown").orEmpty()
                if (op == "refresh") message = "Grant refreshed"
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (failure: Exception) {
                message = failure.message
            } catch (_: UnsatisfiedLinkError) {
                message = "This debug build does not include the native authorization fixture."
            } finally {
                busy = false
            }
        }
    }

    fun back() {
        if (busy) return
        if (dirty) leaving = true else onBack()
    }

    LaunchedEffect(workspace) { send("open") }
    LaunchedEffect(pending, busy) {
        if (!busy && pending != null) {
            delay(minOf(pending.getLong("pollAfterMs"), pending.getLong("expiresInMs")).coerceAtLeast(50))
            send("poll")
        }
    }
    BackHandler { back() }

    Column(
        Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        TextButton(onClick = { back() }) { Text("Back to Library") }
        Text("Synced Library GitHub authorization", style = MaterialTheme.typography.titleLarge)
        Text("Sample repository and simulated authorization")
        Text(when (authorization?.optString("status")) {
            "connected" -> "GitHub fixture connected"
            "awaitingApproval" -> "Waiting for approval"
            "cancelled" -> "Authorization cancelled"
            "expired" -> "Device code expired"
            "revoked" -> "GitHub access revoked"
            "reconnectRequired" -> "GitHub reconnect required"
            "disconnected" -> "GitHub fixture disconnected"
            else -> "Opening fixture…"
        })
        message?.let { Text(it) }
        if (result?.optBoolean("retry") == true) Text("Sync needs a retry")
        when {
            pending != null -> {
                Text(pending.getString("userCode"), style = MaterialTheme.typography.titleMedium)
                Text(pending.getString("verificationUri"))
                TextButton(onClick = { send("approve") }, enabled = !busy) { Text("Simulate device approval") }
                TextButton(onClick = { send("cancel") }, enabled = !busy) { Text("Cancel authorization") }
                TextButton(onClick = { send("expire") }, enabled = !busy) { Text("Simulate device-code expiry") }
            }
            handle != null -> {
                TextButton(onClick = { send("refresh") }, enabled = !busy && !dirty) { Text("Refresh fixture grant") }
                TextButton(onClick = { send("loseRefresh") }, enabled = !busy && !dirty) { Text("Simulate interrupted refresh") }
                TextButton(onClick = { send("revoke") }, enabled = !busy && !dirty) { Text("Simulate grant revocation") }
                TextButton(onClick = { send("disconnect") }, enabled = !busy && !dirty) { Text("Disconnect GitHub fixture") }
            }
            result != null -> {
                Button(onClick = { send("start") }, enabled = !busy && !dirty) { Text("Connect GitHub fixture") }
            }
        }
        if (note != null) {
            Text(when {
                dirty -> "Unsaved editor changes"
                note.getString("local") == "queued" -> "Saved on this device · Pending sync"
                note.getString("local") == "protectedDraft" -> "Saved on this device · Protected draft"
                else -> "Cached Markdown"
            })
            if (note.getString("attempt") == "confirmed") Text("Sync confirmed")
            if (!note.isNull("conflict")) {
                Text("Sync conflict · Remote note " + note.getString("conflict"))
                if (!note.isNull("cachedMarkdown")) Text(note.getString("cachedMarkdown"))
            }
            OutlinedTextField(
                value = markdown,
                onValueChange = { markdown = it },
                enabled = !busy && pending == null,
                modifier = Modifier.fillMaxWidth(),
                label = { Text("Sample Markdown") },
                minLines = 4,
            )
            Button(onClick = { send("save") }, enabled = dirty && !busy) { Text("Save Markdown") }
            TextButton(onClick = { send("sync") }, enabled = !dirty && !busy && handle != null) { Text("Sync sample") }
        }
    }

    if (leaving) {
        AlertDialog(
            onDismissRequest = { leaving = false },
            title = { Text("Discard unsaved changes?") },
            text = { Text("Your last saved edit will remain on this device.") },
            confirmButton = { TextButton(onClick = onBack) { Text("Discard") } },
            dismissButton = { TextButton(onClick = { leaving = false }) { Text("Keep editing") } },
        )
    }
}
