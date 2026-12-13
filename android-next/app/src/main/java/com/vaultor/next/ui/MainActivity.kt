package com.vaultor.next.ui

import android.content.ComponentCallbacks2
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.lifecycleScope
import com.vaultor.next.editor.EditorWebViewPool
import com.vaultor.next.gateway.HostProfileStore
import com.vaultor.next.gateway.HostedWorkspaceGateway
import com.vaultor.next.gateway.LocalWorkspaceGateway
import com.vaultor.next.haptics.VaultorNextHaptics
import com.vaultor.next.legacy.LegacyResetManager
import com.vaultor.next.offline.OfflineSyncStore
import com.vaultor.next.ui.theme.ThemeMode
import com.vaultor.next.ui.theme.VaultorTheme
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File

class MainActivity : ComponentActivity() {
    private lateinit var localGateway: LocalWorkspaceGateway
    private lateinit var hostedGateway: HostedWorkspaceGateway
    private lateinit var profileStore: HostProfileStore
    private lateinit var offlineStore: OfflineSyncStore
    private lateinit var webPool: EditorWebViewPool
    private lateinit var haptics: VaultorNextHaptics

    private var legacyExportStatus by mutableStateOf<String?>(null)

    private val legacyBackupLauncher = registerForActivityResult(
        ActivityResultContracts.CreateDocument("application/zip")
    ) { uri ->
        if (uri == null) return@registerForActivityResult
        lifecycleScope.launch {
            legacyExportStatus = "Exporting non-secret legacy backup..."
            val outcome = runCatching {
                withContext(Dispatchers.IO) {
                    val out = contentResolver.openOutputStream(uri)
                        ?: error("Unable to open destination file stream")
                    out.use { LegacyResetManager.exportLegacySnapshot(this@MainActivity, it) }
                }
            }
            legacyExportStatus = outcome.fold(
                onSuccess = { summary ->
                    "Backup saved (${summary.exportedEntries.size} items; ${summary.excludedSensitiveItems.size} credential/encrypted stores excluded)."
                },
                onFailure = { err ->
                    "Legacy backup failed: ${err.message ?: "I/O error"}"
                },
            )
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)

        val wsRoot = File(filesDir, "workspaces").apply { mkdirs() }
        localGateway = LocalWorkspaceGateway(wsRoot)
        offlineStore = OfflineSyncStore(this)
        hostedGateway = HostedWorkspaceGateway(offlineStore)
        profileStore = HostProfileStore(this)
        webPool = EditorWebViewPool(this).apply {
            mediaLoader = { id ->
                localGateway.activeWorkspace?.let { localGateway.readMedia(id) }
                    ?: runCatching { hostedGateway.readMedia(id) }.getOrNull()
            }
        }
        haptics = VaultorNextHaptics(this)

        setContent {
            var theme by mutableStateOf(ThemeMode.Light)
            VaultorTheme(mode = theme) {
                VaultorNextApp(
                    localGateway = localGateway,
                    hostedGateway = hostedGateway,
                    profileStore = profileStore,
                    offlineStore = offlineStore,
                    webPool = webPool,
                    haptics = haptics,
                    theme = theme,
                    onThemeChange = { theme = it },
                    legacyExportStatus = legacyExportStatus,
                    onExportLegacyBackup = {
                        legacyBackupLauncher.launch("vaultor-legacy-backup.zip")
                    },
                )
            }
        }
    }

    @Suppress("DEPRECATION")
    override fun onTrimMemory(level: Int) {
        super.onTrimMemory(level)
        if (level >= ComponentCallbacks2.TRIM_MEMORY_MODERATE) {
            webPool.releaseIfNotAttached()
        }
    }

    override fun onDestroy() {
        webPool.destroy()
        localGateway.close()
        hostedGateway.close()
        super.onDestroy()
    }
}
