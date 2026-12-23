package com.vaultor.next.ui

import android.Manifest
import android.content.ComponentCallbacks2
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color as AndroidColor
import android.net.Uri
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.core.content.ContextCompat
import androidx.lifecycle.lifecycleScope
import com.vaultor.next.editor.EditorWebViewPool
import com.vaultor.next.gateway.HostProfileStore
import com.vaultor.next.gateway.HostedWorkspaceGateway
import com.vaultor.next.gateway.LocalWorkspaceGateway
import com.vaultor.next.haptics.VaultorNextHaptics
import com.vaultor.next.legacy.LegacyResetManager
import com.vaultor.next.offline.OfflineSyncStore
import com.vaultor.next.ui.components.rememberVaultorMotionConfig
import com.vaultor.next.ui.theme.ThemeMode
import com.vaultor.next.ui.theme.VaultorPreferences
import com.vaultor.next.ui.theme.VaultorTheme
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File

class MainActivity : ComponentActivity() {
    private lateinit var prefs: VaultorPreferences
    private lateinit var localGateway: LocalWorkspaceGateway
    private lateinit var hostedGateway: HostedWorkspaceGateway
    private lateinit var profileStore: HostProfileStore
    private lateinit var offlineStore: OfflineSyncStore
    private lateinit var webPool: EditorWebViewPool
    private lateinit var haptics: VaultorNextHaptics

    private var legacyExportStatus by mutableStateOf<String?>(null)
    private var notificationPermissionGranted by mutableStateOf(false)
    private var notificationPermissionRequested by mutableStateOf(false)

    private var pendingLinkedPickCallback: ((Uri?) -> Unit)? = null
    private var pendingExportNoteCallback: ((Uri?) -> Unit)? = null
    private var pendingImportMarkdownCallback: ((Uri?) -> Unit)? = null
    private var pendingBackupZipCallback: ((Uri?) -> Unit)? = null
    private var pendingRestoreZipCallback: ((Uri?) -> Unit)? = null

    private val legacyBackupLauncher = registerForActivityResult(
        ActivityResultContracts.CreateDocument("application/zip"),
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

    private val linkedMarkdownLauncher = registerForActivityResult(
        ActivityResultContracts.OpenDocument(),
    ) { uri ->
        if (uri != null) {
            runCatching {
                contentResolver.takePersistableUriPermission(
                    uri,
                    Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION,
                )
            }.onFailure {
                runCatching {
                    contentResolver.takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION)
                }
            }
        }
        pendingLinkedPickCallback?.invoke(uri)
        pendingLinkedPickCallback = null
    }

    private val exportMarkdownLauncher = registerForActivityResult(
        ActivityResultContracts.CreateDocument("text/markdown"),
    ) { uri ->
        pendingExportNoteCallback?.invoke(uri)
        pendingExportNoteCallback = null
    }

    private val importMarkdownLauncher = registerForActivityResult(
        ActivityResultContracts.OpenDocument(),
    ) { uri ->
        pendingImportMarkdownCallback?.invoke(uri)
        pendingImportMarkdownCallback = null
    }

    private val workspaceBackupLauncher = registerForActivityResult(
        ActivityResultContracts.CreateDocument("application/zip"),
    ) { uri ->
        pendingBackupZipCallback?.invoke(uri)
        pendingBackupZipCallback = null
    }

    private val workspaceRestoreLauncher = registerForActivityResult(
        ActivityResultContracts.OpenDocument(),
    ) { uri ->
        pendingRestoreZipCallback?.invoke(uri)
        pendingRestoreZipCallback = null
    }

    private val notificationPermLauncher = registerForActivityResult(
        ActivityResultContracts.RequestPermission(),
    ) { granted ->
        notificationPermissionRequested = true
        notificationPermissionGranted = granted
    }

    private fun applyWindowAppearance(mode: ThemeMode) {
        val bgInt = when (mode) {
            ThemeMode.Light -> AndroidColor.parseColor("#F8FAFC")
            ThemeMode.Dark -> AndroidColor.parseColor("#101114")
            ThemeMode.OLED -> AndroidColor.BLACK
        }
        val webBgInt = when (mode) {
            ThemeMode.Light -> AndroidColor.WHITE
            ThemeMode.Dark -> AndroidColor.parseColor("#16181D")
            ThemeMode.OLED -> AndroidColor.BLACK
        }
        window.decorView.setBackgroundColor(bgInt)
        webPool.setBackdropColor(webBgInt)
        val statusStyle = if (mode.isDark) {
            SystemBarStyle.dark(AndroidColor.TRANSPARENT)
        } else {
            SystemBarStyle.light(AndroidColor.TRANSPARENT, AndroidColor.TRANSPARENT)
        }
        val navStyle = if (mode.isDark) {
            SystemBarStyle.dark(AndroidColor.TRANSPARENT)
        } else {
            SystemBarStyle.light(AndroidColor.TRANSPARENT, AndroidColor.TRANSPARENT)
        }
        enableEdgeToEdge(statusBarStyle = statusStyle, navigationBarStyle = navStyle)
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        prefs = VaultorPreferences(this)
        val initialTheme = prefs.themeMode
        enableEdgeToEdge(
            statusBarStyle = if (initialTheme.isDark) SystemBarStyle.dark(AndroidColor.TRANSPARENT)
            else SystemBarStyle.light(AndroidColor.TRANSPARENT, AndroidColor.TRANSPARENT),
            navigationBarStyle = if (initialTheme.isDark) SystemBarStyle.dark(AndroidColor.TRANSPARENT)
            else SystemBarStyle.light(AndroidColor.TRANSPARENT, AndroidColor.TRANSPARENT),
        )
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
        haptics = VaultorNextHaptics(this).apply {
            appHapticsEnabled = prefs.hapticsEnabled
        }
        notificationPermissionGranted = ContextCompat.checkSelfPermission(
            this,
            Manifest.permission.POST_NOTIFICATIONS,
        ) == PackageManager.PERMISSION_GRANTED
        applyWindowAppearance(initialTheme)

        setContent {
            var theme by remember { mutableStateOf(initialTheme) }
            LaunchedEffect(theme) {
                prefs.themeMode = theme
                applyWindowAppearance(theme)
            }
            var appAccent by remember { mutableStateOf(prefs.appAccent) }
            var reducedMotionOverride by remember { mutableStateOf(prefs.reducedMotionOverride) }
            val motion = rememberVaultorMotionConfig(reducedMotionOverride)
            VaultorTheme(mode = theme, accent = appAccent, motion = motion) {
                VaultorNextApp(
                    appScope = lifecycleScope,
                    prefs = prefs,
                    localGateway = localGateway,
                    hostedGateway = hostedGateway,
                    profileStore = profileStore,
                    offlineStore = offlineStore,
                    webPool = webPool,
                    haptics = haptics,
                    theme = theme,
                    onThemeChange = { theme = it },
                    appAccent = appAccent,
                    motionConfig = motion,
                    reducedMotionOverride = reducedMotionOverride,
                    onReducedMotionToggle = {
                        prefs.reducedMotionOverride = it
                        reducedMotionOverride = it
                    },
                    onAppAccentChange = {
                        prefs.appAccent = it
                        appAccent = it
                    },
                    legacyExportStatus = legacyExportStatus,
                    onExportLegacyBackup = {
                        legacyBackupLauncher.launch("vaultor-legacy-backup.zip")
                    },
                    notificationPermissionGranted = notificationPermissionGranted,
                    notificationPermissionRequested = notificationPermissionRequested,
                    onRequestNotificationPermission = {
                        notificationPermLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
                    },
                    onLaunchLinkedMarkdownPicker = { cb ->
                        pendingLinkedPickCallback = cb
                        linkedMarkdownLauncher.launch(arrayOf("text/markdown", "text/plain", "*/*"))
                    },
                    onLaunchExportMarkdown = { suggestedName, cb ->
                        pendingExportNoteCallback = cb
                        exportMarkdownLauncher.launch(suggestedName)
                    },
                    onLaunchImportMarkdown = { cb ->
                        pendingImportMarkdownCallback = cb
                        importMarkdownLauncher.launch(arrayOf("text/markdown", "text/plain", "*/*"))
                    },
                    onLaunchWorkspaceBackup = { suggestedName, cb ->
                        pendingBackupZipCallback = cb
                        workspaceBackupLauncher.launch(suggestedName)
                    },
                    onLaunchWorkspaceRestore = { cb ->
                        pendingRestoreZipCallback = cb
                        workspaceRestoreLauncher.launch(arrayOf("application/zip"))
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
