package com.vaultor.next.writing

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.ServiceConnection
import android.os.Bundle
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.Message
import android.os.Messenger
import com.vaultor.next.nativebridge.VaultorRust
import kotlinx.coroutines.suspendCancellableCoroutine
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.atomic.AtomicLong
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

data class WritingLint(
    val rule: String,
    val kind: String,
    val message: String,
    val blockPath: String,
    val utf16Start: Int,
    val utf16End: Int,
    val problemText: String,
    val contextHash: String,
    val suggestions: List<String>,
)

/**
 * Isolated `:writing` Harper client controller with monotonic check epoch fencing
 * and clean 100% static PSS reclamation on shutdown.
 */
class VaultorWritingClient(private val context: Context) {
    private val epochGen = AtomicLong(0L)
    private var messenger: Messenger? = null
    private var connection: ServiceConnection? = null
    var isWarmed: Boolean = false
        private set

    private suspend fun ensureBound(): Messenger = suspendCancellableCoroutine { cont ->
        messenger?.let {
            cont.resume(it)
            return@suspendCancellableCoroutine
        }
        val appCtx = context.applicationContext
        val conn = object : ServiceConnection {
            override fun onServiceConnected(name: ComponentName?, service: IBinder?) {
                val m = Messenger(service)
                messenger = m
                if (cont.isActive) cont.resume(m)
            }

            override fun onServiceDisconnected(name: ComponentName?) {
                messenger = null
                isWarmed = false
            }
        }
        connection = conn
        val bound = appCtx.bindService(Intent(appCtx, VaultorWritingService::class.java), conn, Context.BIND_AUTO_CREATE)
        if (!bound && cont.isActive) {
            cont.resumeWithException(IllegalStateException("Unable to bind isolated :writing service"))
        }
    }

    suspend fun checkDocument(
        noteId: String,
        revision: Long,
        mode: String,
        dialect: String,
        content: JSONObject,
        blockPaths: List<String> = emptyList(),
        disabledRules: List<String> = emptyList(),
        words: List<String> = emptyList(),
        ignoredHashes: List<String> = emptyList(),
    ): List<WritingLint> {
        val epoch = epochGen.incrementAndGet()
        val m = ensureBound()
        val req = JSONObject()
            .put("noteId", noteId)
            .put("documentRevision", revision)
            .put("checkEpoch", epoch)
            .put("mode", mode)
            .put("dialect", dialect)
            .put("blockPaths", JSONArray(blockPaths))
            .put("disabledRules", JSONArray(disabledRules))
            .put("words", JSONArray(words))
            .put("ignoredHashes", JSONArray(ignoredHashes))
            .put("content", content)
            .toString()

        val resultJson = suspendCancellableCoroutine<String> { cont ->
            val reply = Messenger(object : Handler(Looper.getMainLooper()) {
                override fun handleMessage(msg: Message) {
                    val raw = msg.data.getString(VaultorWritingService.KEY_RESULT)
                    if (cont.isActive) {
                        if (raw != null) cont.resume(raw) else cont.resumeWithException(IllegalStateException("Empty writing response"))
                    }
                }
            })
            val msg = Message.obtain(null, VaultorWritingService.MSG_CHECK).apply {
                data = Bundle().apply { putString(VaultorWritingService.KEY_PAYLOAD, req) }
                replyTo = reply
            }
            m.send(msg)
        }
        isWarmed = true
        if (epochGen.get() != epoch) {
            return emptyList()
        }
        val ok = VaultorRust.unwrapOk(resultJson).getJSONObject("ok")
        val arr = ok.optJSONArray("lints") ?: JSONArray()
        return List(arr.length()) { i ->
            val l = arr.getJSONObject(i)
            val span = l.optJSONObject("utf16Span")
            val sugs = l.optJSONArray("suggestions") ?: JSONArray()
            WritingLint(
                rule = l.optString("rule", ""),
                kind = l.optString("kind", ""),
                message = l.optString("message", ""),
                blockPath = l.optString("blockPath", "0"),
                utf16Start = span?.optInt("start", 0) ?: 0,
                utf16End = span?.optInt("end", 0) ?: 0,
                problemText = l.optString("problemText", ""),
                contextHash = l.optString("contextHash", ""),
                suggestions = List(sugs.length()) { j -> sugs.getString(j) },
            )
        }
    }

    fun shutdownAndReclaim() {
        epochGen.incrementAndGet()
        isWarmed = false
        val m = messenger
        val c = connection
        messenger = null
        connection = null
        if (m != null) {
            runCatching { m.send(Message.obtain(null, VaultorWritingService.MSG_SHUTDOWN)) }
        }
        if (c != null) {
            runCatching { context.applicationContext.unbindService(c) }
        }
    }
}
