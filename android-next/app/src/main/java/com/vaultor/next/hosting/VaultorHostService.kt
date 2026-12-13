package com.vaultor.next.hosting

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import android.os.Binder
import android.os.IBinder
import com.vaultor.next.nativebridge.VaultorRust
import com.vaultor.next.ui.MainActivity
import org.json.JSONObject
import java.io.File
import java.net.Inet4Address
import java.net.NetworkInterface
import java.util.concurrent.Executors

/**
 * User-started foreground hosting service (off by default).
 * Shares the exact Rust OwnerPool/HostCatalog/TLS implementation while sealing
 * the host CA private key inside Android Keystore and advertising LAN mDNS via NsdManager.
 */
class VaultorHostService : Service() {
    companion object {
        const val CHANNEL_ID = "vaultor_host_channel"
        const val NOTIFICATION_ID = 4401
        const val ACTION_STOP = "com.vaultor.next.hosting.STOP"
        const val NSD_TYPE = "_vaultor._tcp."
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
    private var nsdManager: NsdManager? = null
    private var nsdListener: NsdManager.RegistrationListener? = null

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

    fun defaultBindAddress(): String {
        val addrs = runCatching {
            NetworkInterface.getNetworkInterfaces().asSequence()
                .filter { it.isUp && !it.isLoopback }
                .flatMap { iface ->
                    iface.inetAddresses.asSequence()
                        .filterIsInstance<Inet4Address>()
                        .filter { !it.isLoopbackAddress && !it.isLinkLocalAddress && it.isSiteLocalAddress }
                        .map { iface.name to it.hostAddress }
                }
                .toList()
        }.getOrDefault(emptyList())
        val preferred = addrs.firstOrNull { it.first.startsWith("wlan") }?.second
            ?: addrs.firstOrNull()?.second
            ?: "127.0.0.1"
        return "$preferred:0"
    }

    fun startHosting(workspaceRoot: String, bindAddress: String = defaultBindAddress(), extraWorkspaces: List<String> = emptyList()): JSONObject {
        val effectiveBind = if (bindAddress.isBlank() || bindAddress.startsWith("0.0.0.0:") || bindAddress.startsWith("[::]:")) {
            defaultBindAddress()
        } else {
            bindAddress
        }
        val future = executor.submit<JSONObject> {
            unregisterNsd()
            if (hostHandle != 0L) {
                VaultorRust.nativeHostStop(hostHandle)
                hostHandle = 0L
            }
            val accessDir = File(noBackupFilesDir, "host-access").apply { mkdirs() }
            val result = VaultorRust.startHostSealedWithKeystore(accessDir, workspaceRoot, effectiveBind)
            hostHandle = result.getLong("handle")
            for (extra in extraWorkspaces) {
                if (extra != workspaceRoot) {
                    runCatching { VaultorRust.unwrapOk(VaultorRust.nativeHostOwnerCommand(hostHandle, "share $extra")) }
                }
            }
            val boundAddr = result.getString("address")
            val port = boundAddr.substringAfterLast(':').toIntOrNull() ?: 0
            val advIp = detectAdvertisedIp(boundAddr)
            if (advIp != null) {
                result.put("advertisedUrl", "https://$advIp:$port")
            } else {
                result.put("advertisedUrl", "https://$boundAddr")
            }
            currentStatus = result
            if (!boundAddr.startsWith("127.0.0.1") && port > 0) {
                registerNsd(port, result.getString("hostId"))
            }
            val nm = getSystemService(NotificationManager::class.java)
            nm?.notify(
                NOTIFICATION_ID,
                buildNotification("Hosting at ${result.optString("advertisedUrl", boundAddr)}"),
            )
            result
        }
        return future.get()
    }

    fun pairingQrPayload(validitySeconds: Long = 300): String? {
        val st = currentStatus ?: return null
        val url = st.optString("advertisedUrl").ifBlank { "https://${st.getString("address")}" }
        val payload = JSONObject()
            .put("v", 1)
            .put("expires", (System.currentTimeMillis() / 1000L) + validitySeconds)
            .put("hostId", st.getString("hostId"))
            .put("fingerprint", st.getString("fingerprint"))
            .put("address", url)
        return "vaultor-next:$payload"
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
            unregisterNsd()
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
            unregisterNsd()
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
        unregisterNsd()
        if (hostHandle != 0L) {
            runCatching { VaultorRust.nativeHostStop(hostHandle) }
            hostHandle = 0L
        }
        executor.shutdown()
        super.onDestroy()
    }

    private fun detectAdvertisedIp(bound: String): String? {
        val hostPart = bound.substringBeforeLast(':')
        if (hostPart != "0.0.0.0" && hostPart != "::" && hostPart != "[::]") {
            return hostPart
        }
        return runCatching {
            NetworkInterface.getNetworkInterfaces().asSequence()
                .filter { it.isUp && !it.isLoopback }
                .flatMap { it.inetAddresses.asSequence() }
                .filterIsInstance<Inet4Address>()
                .firstOrNull { !it.isLoopbackAddress && !it.isLinkLocalAddress }
                ?.hostAddress
        }.getOrNull()
    }

    private fun registerNsd(port: Int, hostId: String) {
        runCatching {
            val mgr = getSystemService(Context.NSD_SERVICE) as? NsdManager ?: return
            val info = NsdServiceInfo().apply {
                serviceName = "VaultorNext-${hostId.take(8)}"
                serviceType = NSD_TYPE
                setPort(port)
                setAttribute("hostId", hostId)
            }
            val listener = object : NsdManager.RegistrationListener {
                override fun onServiceRegistered(serviceInfo: NsdServiceInfo) {}
                override fun onRegistrationFailed(serviceInfo: NsdServiceInfo, errorCode: Int) {}
                override fun onServiceUnregistered(serviceInfo: NsdServiceInfo) {}
                override fun onUnregistrationFailed(serviceInfo: NsdServiceInfo, errorCode: Int) {}
            }
            mgr.registerService(info, NsdManager.PROTOCOL_DNS_SD, listener)
            nsdManager = mgr
            nsdListener = listener
        }
    }

    private fun unregisterNsd() {
        val mgr = nsdManager
        val listener = nsdListener
        if (mgr != null && listener != null) {
            runCatching { mgr.unregisterService(listener) }
        }
        nsdManager = null
        nsdListener = null
    }

    private fun ensureChannel() {
        val nm = getSystemService(NotificationManager::class.java) ?: return
        if (nm.getNotificationChannel(CHANNEL_ID) == null) {
            nm.createNotificationChannel(
                NotificationChannel(
                    CHANNEL_ID,
                    "Vaultor Workspace Hosting",
                    NotificationManager.IMPORTANCE_LOW,
                ),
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
