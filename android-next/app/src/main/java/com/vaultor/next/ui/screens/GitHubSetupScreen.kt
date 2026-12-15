package com.vaultor.next.ui.screens

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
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
import org.json.JSONObject
import java.io.File

private const val VERIFICATION_URI = "https://github.com/login/device"

@Composable
internal fun GitHubSetupScreen(lease: Long, disposable: Boolean, onBack: () -> Unit) {
    val context = LocalContext.current.applicationContext
    val uriHandler = LocalUriHandler.current
    val scope = rememberCoroutineScope()
    val fixture = remember(lease, disposable) { if (disposable) newGitHubSetupFixture() else null }
    val vault = remember(context, disposable) {
        GitHubGrantVault(File(context.noBackupFilesDir, if (disposable) "github-setup-test-grants" else "github-sync-grants"))
    }
    var response by remember(lease) { mutableStateOf<JSONObject?>(null) }
    var catalog by remember(lease) { mutableStateOf<JSONObject?>(null) }
    var message by remember(lease) { mutableStateOf<String?>(null) }
    var busy by remember(lease) { mutableStateOf(false) }
    var wrongRepository by remember(lease) { mutableStateOf(false) }
    var deletedReview by remember(lease) { mutableStateOf(false) }
    val auth = response?.optJSONObject("authorization")
    val pending = auth?.optJSONObject("authorization")
    val handle = auth?.optString("connectionHandle")?.takeUnless { it.isEmpty() || it == "null" }

    fun send(op: String, branch: String? = null) {
        if (busy) return
        val request = JSONObject().put("op", op)
        when (op) {
            "poll", "cancel" -> request.put("id", pending?.getString("id") ?: return)
            "listBranches", "selectBranch" -> request.put("handle", handle ?: return)
        }
        if (branch != null) request.put("branch", branch)
        busy = true
        message = null
        scope.launch {
            try {
                val transport = fixture?.operation() ?: GitHubSetupHttps.production()
                val value = transport.run {
                    val raw = if (disposable) {
                        VaultorRust.nativeGitHubSetupFixture(lease, request.toString(), transport, vault)
                    } else {
                        VaultorRust.nativeGitHubSetup(lease, request.toString(), transport, vault)
                    }
                    VaultorRust.unwrapOk(raw).getJSONObject("ok")
                }
                response = value
                message = value.optString("message").takeUnless { it.isEmpty() || it == "null" }
                val newCatalog = value.optJSONObject("catalog")
                val newHandle = value.getJSONObject("authorization").optString("connectionHandle")
                if (newHandle.isEmpty() || newHandle == "null") catalog = null
                else if (newCatalog != null) catalog = newCatalog
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (failure: Exception) {
                message = failure.message ?: "GitHub setup is unavailable."
            } catch (_: UnsatisfiedLinkError) {
                message = "GitHub setup is unavailable in this build."
            } finally {
                busy = false
            }
        }
    }

    LaunchedEffect(lease) { send("status") }
    LaunchedEffect(pending, busy) {
        if (pending != null && !busy) {
            delay(minOf(pending.getLong("pollAfterMs"), pending.getLong("expiresInMs")).coerceAtLeast(100))
            send("poll")
        }
    }
    Column(
        Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        TextButton(onClick = onBack) { Text("Back to Library") }
        Text(if (disposable) "GitHub setup fixture" else "GitHub Synced Library", style = MaterialTheme.typography.titleLarge)
        message?.let { Text(it, color = MaterialTheme.colorScheme.error) }
        when {
            pending != null -> {
                Text("Waiting for approval")
                Text(pending.getString("userCode"), style = MaterialTheme.typography.titleMedium)
                if (!disposable && pending.optString("verificationUri") == VERIFICATION_URI) {
                    TextButton(onClick = { uriHandler.openUri(VERIFICATION_URI) }) { Text("Open GitHub verification") }
                }
                TextButton(onClick = { send("cancel") }, enabled = !busy) { Text("Cancel authorization") }
            }
            handle != null -> {
                Text("GitHub connected")
                val selected = response?.optString("branch")?.takeUnless { it.isEmpty() || it == "null" }
                selected?.let { Text("Selected branch · $it") }
                TextButton(onClick = { send("listBranches") }, enabled = !busy) { Text("Load branches") }
                if (fixture != null) {
                    TextButton(onClick = {
                        deletedReview = !deletedReview
                        fixture.removeReviewHead(deletedReview)
                    }, enabled = !busy) { Text(if (deletedReview) "Restore fixture branch" else "Simulate deleted review branch") }
                }
                catalog?.let { listing ->
                    Text(listing.getString("account"))
                    Text(listing.getString("repository"))
                    val branches = listing.getJSONArray("branches")
                    val default = listing.optString("defaultBranch")
                    if (branches.length() == 0) Text("No branches in this repository")
                    for (index in 0 until branches.length()) {
                        val branch = branches.getString(index)
                        TextButton(onClick = { send("selectBranch", branch) }, enabled = !busy) {
                            Text(if (branch == default) "$branch (default)" else branch)
                        }
                    }
                }
                TextButton(onClick = { send("disconnect") }, enabled = !busy) { Text("Disconnect GitHub") }
            }
            response != null -> {
                if (fixture != null) {
                    TextButton(onClick = {
                        wrongRepository = !wrongRepository
                        fixture.useWrongRepository(wrongRepository)
                    }, enabled = !busy) {
                        Text(if (wrongRepository) "Restore fixture repository" else "Simulate wrong repository")
                    }
                }
                Button(onClick = { send("connect") }, enabled = !busy) { Text("Connect GitHub") }
            }
            busy -> Text("Opening GitHub setup…")
        }
    }
}
