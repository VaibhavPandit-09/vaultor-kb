package com.vaultor.next.synced

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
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
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

internal class OneDriveQualificationActivity : ComponentActivity() {
    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        val ids = runCatching {
            UUID.fromString(BuildConfig.ONEDRIVE_QUALIFICATION_CLIENT) to
                UUID.fromString(intent.getStringExtra("workspace"))
        }.getOrNull()
        if (!BuildConfig.DEBUG || !BuildConfig.CLOUD_NATIVE_AUTH || ids == null) {
            finish()
            return
        }
        var status by mutableStateOf("Ready for disposable Microsoft sign-in.")
        var busy by mutableStateOf(false)
        var auth: OneDriveNativeAuth? = null
        fun run(action: suspend (OneDriveNativeAuth) -> OneDriveAuthStatus) {
            if (busy) return
            busy = true
            lifecycleScope.launch {
                try {
                    val active = auth ?: OneDriveNativeAuth.open(applicationContext, ids.first, ids.second)
                        .also { auth = it }
                    status = when (action(active)) {
                        OneDriveAuthStatus.CONNECTED -> "Personal OneDrive app folder verified."
                        OneDriveAuthStatus.CANCELLED -> "Sign-in cancelled."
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
                    Column(Modifier.safeDrawingPadding().padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text("OneDrive qualification", style = MaterialTheme.typography.titleLarge)
                        Text(status)
                        Button(enabled = !busy, onClick = { run { it.connect(this@OneDriveQualificationActivity, false) } }) {
                            Text("Sign in with Microsoft")
                        }
                        TextButton(enabled = !busy, onClick = { run { it.connect(this@OneDriveQualificationActivity, true) } }) {
                            Text("Request consent again")
                        }
                        TextButton(enabled = !busy, onClick = { run { it.refresh() } }) { Text("Refresh native grant") }
                        TextButton(onClick = { finish() }) { Text("Back to library") }
                    }
                }
            }
        }
    }
}
