package com.vaultor.next.hosting

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Binder
import android.os.IBinder
import com.vaultor.next.nativebridge.VaultorRust
import com.vaultor.next.ui.MainActivity
import org.json.JSONObject
import java.io.File
import java.util.concurrent.Executors

/**
 * User-started foreground hosting service (off by default).
 * Shares the exact Rust OwnerPool/HostCatalog/TLS implementation.
 */
class VaultorHostService : Service() {
    companion object {
        const val CHANNEL_ID = "vaultor_host_channel"
        const val NOTIFICATION_ID = 4401
        const val ACTION_STOP = "com.vaultor.next.hosting.STOP"
    }

    inner class LocalBinder : Binder() {
        fun service(): VaultorHostService = this@VaultorHostService
    }

    private val binder = LocalBinder()
    private val executor = Executors.newSingleThreadExecutor()

    @Volatile
    var currentStatus: JSONObject? = null
        private set

    private var hostHandle: Long = 0L

    override fun onBind(intent: Intent?): IBinder = binder

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            stopHosting()
            return START_NOT_STICKY
        }
        ensureChannel()
        startForeground(
            NOTIFICATION_ID,
            buildNotification("Vaultor Next Host active"),
            ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC,
        )
        return START_NOT_STICKY
    }

    fun startHosting(workspaceRoot: String, bindAddress: String = "127.0.0.1:0"): JSONObject {
        val future = executor.submit<JSONObject> {
            if (hostHandle != 0L) {
                VaultorRust.nativeHostStop(hostHandle)
                hostHandle = 0L
            }
            val accessDir = File(noBackupFilesDir, "host-access").apply { mkdirs() }
            val result = VaultorRust.unwrapOk(
                VaultorRust.nativeHostStart(accessDir.absolutePath, workspaceRoot, bindAddress)
            ).getJSONObject("ok")
            hostHandle = result.getLong("handle")
            currentStatus = result
            val nm = getSystemService(NotificationManager::class.java)
            nm?.notify(
                NOTIFICATION_ID,
                buildNotification("Hosting at ${result.getString("address")}"),
            )
            result
        }
        return future.get()
    }

    fun ownerCommand(cmd: String): JSONObject {
        val future = executor.submit<JSONObject> {
            check(hostHandle != 0L) { "Host is not running" }
            VaultorRust.unwrapOk(VaultorRust.nativeHostOwnerCommand(hostHandle, cmd))
        }
        return future.get()
    }

    fun stopHosting() {
        executor.execute {
            if (hostHandle != 0L) {
                VaultorRust.nativeHostStop(hostHandle)
                hostHandle = 0L
            }
            currentStatus = null
            stopForeground(STOP_FOREGROUND_REMOVE)
            stopSelf()
        }
    }

    fun stopHostingSync() {
        executor.submit {
            if (hostHandle != 0L) {
                VaultorRust.nativeHostStop(hostHandle)
                hostHandle = 0L
            }
            currentStatus = null
        }.get()
        stopForeground(STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    override fun onDestroy() {
        if (hostHandle != 0L) {
            runCatching { VaultorRust.nativeHostStop(hostHandle) }
            hostHandle = 0L
        }
        executor.shutdown()
        super.onDestroy()
    }

    private fun ensureChannel() {
        val nm = getSystemService(NotificationManager::class.java) ?: return
        if (nm.getNotificationChannel(CHANNEL_ID) == null) {
            nm.createNotificationChannel(
                NotificationChannel(
                    CHANNEL_ID,
                    "Vaultor Workspace Hosting",
                    NotificationManager.IMPORTANCE_LOW,
                )
            )
        }
    }

    private fun buildNotification(text: String): Notification {
        val stopIntent = Intent(this, VaultorHostService::class.java).apply { action = ACTION_STOP }
        val stopPending = PendingIntent.getService(
            this,
            1,
            stopIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val openIntent = PendingIntent.getActivity(
            this,
            2,
            Intent(this, MainActivity::class.java),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        return Notification.Builder(this, CHANNEL_ID)
            .setContentTitle("Vaultor Next Hosting")
            .setContentText(text)
            .setSmallIcon(android.R.drawable.stat_sys_upload_done)
            .setOngoing(true)
            .setContentIntent(openIntent)
            .addAction(Notification.Action.Builder(null, "Stop hosting", stopPending).build())
            .build()
    }
}
