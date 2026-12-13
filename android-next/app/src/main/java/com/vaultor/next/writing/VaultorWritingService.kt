package com.vaultor.next.writing

import android.app.Service
import android.content.Intent
import android.os.Bundle
import android.os.Debug
import android.os.Handler
import android.os.HandlerThread
import android.os.IBinder
import android.os.Looper
import android.os.Message
import android.os.Messenger
import android.os.Process
import com.vaultor.next.nativebridge.VaultorRust
import kotlin.system.exitProcess

/**
 * Isolated `:writing` process hosting harper-core so static dictionary memory (~160-220 MiB)
 * is never retained in the main UI process and is 100% reclaimed when unbound/stopped.
 */
class VaultorWritingService : Service() {
    companion object {
        const val MSG_CHECK = 1
        const val MSG_RULES = 2
        const val MSG_PING_MEMORY = 3
        const val MSG_SHUTDOWN = 4

        const val KEY_PAYLOAD = "payload"
        const val KEY_MODE = "mode"
        const val KEY_DIALECT = "dialect"
        const val KEY_RESULT = "result"
        const val KEY_PSS_KB = "pssKb"
        const val KEY_PID = "pid"
    }

    private lateinit var workerThread: HandlerThread
    private lateinit var messenger: Messenger

    override fun onCreate() {
        super.onCreate()
        workerThread = HandlerThread("vaultor-writing-worker").apply { start() }
        val handler = object : Handler(workerThread.looper) {
            override fun handleMessage(msg: Message) {
                val reply = msg.replyTo
                val out = Message.obtain(null, msg.what)
                val data = Bundle()
                when (msg.what) {
                    MSG_CHECK -> {
                        val payload = msg.data.getString(KEY_PAYLOAD) ?: "{}"
                        data.putString(KEY_RESULT, VaultorRust.nativeWritingCheck(payload))
                        data.putInt(KEY_PSS_KB, currentPssKb())
                        data.putInt(KEY_PID, Process.myPid())
                    }
                    MSG_RULES -> {
                        val mode = msg.data.getString(KEY_MODE) ?: "essential"
                        val dialect = msg.data.getString(KEY_DIALECT) ?: "american"
                        data.putString(KEY_RESULT, VaultorRust.nativeWritingRules(mode, dialect))
                        data.putInt(KEY_PSS_KB, currentPssKb())
                        data.putInt(KEY_PID, Process.myPid())
                    }
                    MSG_PING_MEMORY -> {
                        data.putInt(KEY_PSS_KB, currentPssKb())
                        data.putInt(KEY_PID, Process.myPid())
                    }
                    MSG_SHUTDOWN -> {
                        VaultorRust.nativeWritingShutdown()
                        data.putInt(KEY_PID, Process.myPid())
                        out.data = data
                        runCatching { reply?.send(out) }
                        stopSelf()
                        Handler(Looper.getMainLooper()).postDelayed({
                            Process.killProcess(Process.myPid())
                            exitProcess(0)
                        }, 50)
                        return
                    }
                }
                out.data = data
                runCatching { reply?.send(out) }
            }
        }
        messenger = Messenger(handler)
    }

    private fun currentPssKb(): Int {
        val info = Debug.MemoryInfo()
        Debug.getMemoryInfo(info)
        return info.totalPss
    }

    override fun onBind(intent: Intent?): IBinder = messenger.binder

    override fun onDestroy() {
        runCatching { VaultorRust.nativeWritingShutdown() }
        workerThread.quitSafely()
        super.onDestroy()
    }
}
