package com.vaultor.next.synced

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.lifecycle.lifecycleScope
import com.vaultor.next.BuildConfig
import com.vaultor.next.nativebridge.VaultorRust
import com.vaultor.next.ui.screens.CloudLibraryFixtureScreen
import com.vaultor.next.ui.screens.CloudSetupFrame
import java.util.UUID
import java.io.File
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

internal class OneDriveQualificationActivity : ComponentActivity() {
    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        val ids = runCatching {
            UUID.fromString(BuildConfig.ONEDRIVE_QUALIFICATION_CLIENT) to
                UUID.fromString(intent.getStringExtra("workspace"))
        }.getOrNull()
        val lease = intent.getLongExtra("lease", 0L)
        if (!BuildConfig.DEBUG || !BuildConfig.CLOUD_NATIVE_AUTH || ids == null || lease == 0L) {
            finish()
            return
        }
        var status by mutableStateOf("")
        var busy by mutableStateOf(true)
        var destinationReady by mutableStateOf(false)
        var showConnection by mutableStateOf(false)
        var auth: OneDriveNativeAuth? = null
        var showFiles by mutableStateOf(false)
        val database = File(noBackupFilesDir, "onedrive-native-qualification.sqlite").absolutePath

        suspend fun connection() = auth ?: OneDriveNativeAuth.open(applicationContext, ids.first, ids.second)
            .also { auth = it }

        lifecycleScope.launch {
            try {
                destinationReady = connection().boundRoot() != null
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                status = "Could not check the saved connection."
            } finally {
                busy = false
            }
        }

        suspend fun requestFiles(request: String): JSONObject {
            val active = connection()
            val root = active.boundRoot() ?: error("Connect a disposable OneDrive account first.")
            suspend fun browse(binding: OneDriveRoot, requestJson: String, wire: OneDriveReadTransport? = null): JSONObject =
                withContext(Dispatchers.IO) {
                    val response = VaultorRust.nativeOneDriveBrowse(lease, database, binding.drive, binding.root, requestJson, wire)
                    VaultorRust.unwrapOk(response).getJSONObject("ok")
                }
            val needsRead = when (JSONObject(request).getString("op")) {
                "refresh" -> true
                "openLibrary" -> !browse(root, """{"op":"status"}""").getBoolean("hasSavedFiles")
                else -> false
            }
            if (!needsRead) return browse(root, request)
            return try {
                active.readOnline { verified, wire -> browse(verified, request, wire) }
            } catch (failure: OneDriveAuthFailure) {
                error(if (failure.status == OneDriveAuthStatus.RECONNECT)
                    "Reconnect to refresh files. Saved files and local edits are still available."
                else "Could not refresh the online library. Saved files and local edits are still available.")
            }
        }
        fun runConnection(action: suspend (OneDriveNativeAuth) -> OneDriveAuthStatus) {
            if (busy) return
            busy = true
            status = ""
            lifecycleScope.launch {
                try {
                    status = when (action(connection())) {
                        OneDriveAuthStatus.CONNECTED -> {
                            destinationReady = true
                            showConnection = false
                            if (showFiles) "Account reconnected. Refresh files when you’re ready." else ""
                        }
                        OneDriveAuthStatus.CANCELLED -> {
                            if (!showFiles) finish()
                            "Sign-in cancelled."
                        }
                        OneDriveAuthStatus.RECONNECT -> "Consent expired or was revoked. Reconnect to the same account."
                        OneDriveAuthStatus.WRONG_ACCOUNT -> "Return with the originally connected account."
                        OneDriveAuthStatus.UNAVAILABLE -> "Microsoft sign-in is unavailable. Saved edits remain on this device."
                    }
                } catch (cancelled: CancellationException) {
                    throw cancelled
                } catch (_: Exception) {
                    status = "Microsoft sign-in is unavailable. Saved edits remain on this device."
                } finally {
                    busy = false
                }
            }
        }
        setContent {
            MaterialTheme {
                Surface(Modifier.fillMaxSize()) {
                    if (showFiles) {
                        CloudLibraryFixtureScreen(lease, ids.second.toString(), onBack = { showFiles = false },
                            openGitHub = {}, nativeReader = ::requestFiles, openOnEntry = true,
                            reconnect = { runConnection { it.connect(this@OneDriveQualificationActivity, true) } },
                            reconnecting = busy, connectionNotice = status,
                        )
                    } else CloudSetupFrame(onExit = ::finish) {
                        BackHandler(onBack = ::finish)
                        Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp),
                            verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            Text(if (destinationReady && !showConnection) "Library destination" else "Connect to OneDrive",
                                style = MaterialTheme.typography.titleLarge)
                            if (busy) Text("Checking connection…")
                            if (status.isNotEmpty()) Text(status)
                            if (destinationReady && !showConnection) {
                                Text("Personal OneDrive app folder")
                                Text("Sync is unavailable. Local edits are kept on this device.")
                                Button(enabled = !busy, onClick = { showFiles = true }) { Text("Open library") }
                                TextButton(enabled = !busy, onClick = { showConnection = true }) { Text("Connection settings") }
                            } else {
                                Button(enabled = !busy, onClick = {
                                    runConnection { it.connect(this@OneDriveQualificationActivity, showConnection) }
                                }) { Text("Sign in with Microsoft") }
                                if (showConnection) TextButton(enabled = !busy, onClick = { showConnection = false }) { Text("Back to destination") }
                            }
                        }
                    }
                }
            }
        }
    }
}
