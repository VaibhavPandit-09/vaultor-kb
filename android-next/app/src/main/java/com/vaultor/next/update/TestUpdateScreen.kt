package com.vaultor.next.update

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material3.Button
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import com.vaultor.next.BuildConfig
import com.vaultor.next.ui.components.VaultorDestinationHeader
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

@Composable
internal fun TestUpdateScreen(onBack: () -> Unit) {
    val context = LocalContext.current
    val client = remember(context) { TestUpdates(context.applicationContext) }
    val scope = rememberCoroutineScope()
    var update by remember { mutableStateOf<TestUpdate?>(null) }
    var verified by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var status by remember { mutableStateOf("Check for a newer Vaultor Android Next test build.") }

    fun execute(progress: String, action: suspend () -> Unit) {
        busy = true
        status = progress
        scope.launch {
            try {
                action()
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (failure: Exception) {
                status = when (failure) {
                    is IllegalArgumentException, is IllegalStateException ->
                        failure.message ?: "The update could not be verified."
                    else -> "The update could not be completed. Try checking again."
                }
            } finally {
                busy = false
            }
        }
    }

    BackHandler(onBack = onBack)
    Column(Modifier.fillMaxSize().navigationBarsPadding().verticalScroll(rememberScrollState())) {
        VaultorDestinationHeader(
            title = "Test updates",
            navigationIcon = {
                IconButton(onClick = onBack) {
                    Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Back")
                }
            },
        )
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Text("Installed ${BuildConfig.VERSION_NAME} (${BuildConfig.VERSION_CODE})")
            Text(status)
            val pending = update
            when {
                busy -> Unit
                pending == null -> Button(onClick = {
                    execute("Checking for a test update…") {
                        update = withContext(Dispatchers.IO) { client.discover() }
                        status = "Test build ${update?.versionName} is available."
                    }
                }) { Text("Check for updates") }
                verified -> Button(onClick = {
                    execute("Checking the staged APK…") {
                        if (context.packageManager.canRequestPackageInstalls()) {
                            val intent = withContext(Dispatchers.IO) { client.installerIntent(pending) }
                            context.startActivity(intent)
                            status = "Confirm the update in Android’s installer."
                        } else {
                            context.startActivity(client.permissionIntent())
                            status = "Allow installs from Vaultor, return here, then tap Install verified update."
                        }
                    }
                }) { Text("Install verified update") }
                else -> Button(onClick = {
                    execute("Downloading and verifying the test build…") {
                        withContext(Dispatchers.IO) { client.download(pending) }
                        verified = true
                        status = "APK verified. Ready for Android installer confirmation."
                    }
                }) { Text("Download update") }
            }
            if (!busy && pending != null) {
                TextButton(onClick = {
                    verified = false
                    update = null
                    status = "Check for a newer Vaultor Android Next test build."
                }) { Text("Check again") }
            }
        }
    }
}
