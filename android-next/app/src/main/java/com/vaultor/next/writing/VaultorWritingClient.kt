package com.vaultor.next.writing

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.ServiceConnection
import android.os.Bundle
import android.os.Handler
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

enum class SuggestionKind(val wire: String) {
    REPLACE("replace"),
    REMOVE("remove"),
    INSERT_AFTER("insertAfter");

    companion object {
        fun fromWire(value: String?): SuggestionKind? = entries.firstOrNull { it.wire == value }
    }
}

data class WritingSuggestion(
    val kind: SuggestionKind,
    val text: String,
) {
    fun displayLabel(): String = when (kind) {
        SuggestionKind.REPLACE -> text
        SuggestionKind.REMOVE -> "Remove word/phrase"
        SuggestionKind.INSERT_AFTER -> if (text.isBlank()) "Insert space" else "Insert \"$text\""
    }
}

data class WritingLint(
    val id: String = "",
    val documentRevision: Long = 0L,
    val checkEpoch: Long = 0L,
    val rule: String,
    val kind: String,
    val message: String,
    val blockPath: String,
    val utf16Start: Int,
    val utf16End: Int,
    val problemText: String,
    val contextHash: String,
    val suggestions: List<WritingSuggestion>,
)

class VaultorWritingClient(private val context: Context) {
    private val epochGen = AtomicLong(0L)
    private var messenger: Messenger? = null
    private var connection: ServiceConnection? = null

    @Volatile
    var isWarmed: Boolean = false
        private set

    fun currentEpoch(): Long = epochGen.get()

    fun invalidateEpoch(): Long = epochGen.incrementAndGet()

    private suspend fun ensureBound(): Messenger = suspendCancellableCoroutine { cont ->
        messenger?.let {
            cont.resume(it)
            return@suspendCancellableCoroutine
        }
        val appCtx = context.applicationContext
        val conn = object : ServiceConnection {
            override fun onServiceConnected(name: ComponentName?, service: IBinderAdapter) {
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
        chunkOffset: Int = 0,
        chunkLimit: Int = 100,
        checkTables: Boolean = true,
        checkHeadings: Boolean = true,
        disabledRules: List<String> = emptyList(),
        words: List<String> = emptyList(),
        ignoredHashes: List<String> = emptyList(),
    ): WritingCheckResponse {
        val epoch = epochGen.incrementAndGet()
        val m = ensureBound()
        val req = JSONObject()
            .put("noteId", noteId)
            .put("documentRevision", revision)
            .put("checkEpoch", epoch)
            .put("mode", mode)
            .put("dialect", dialect)
            .put("blockPaths", JSONArray(blockPaths))
            .put("chunkOffset", chunkOffset)
            .put("chunkLimit", chunkLimit)
            .put("checkTables", checkTables)
            .put("checkHeadings", checkHeadings)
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
            return WritingCheckResponse(epoch = epoch, stale = true)
        }
        val ok = VaultorRust.unwrapOk(resultJson).getJSONObject("ok")
        val arr = ok.optJSONArray("lints") ?: JSONArray()
        val lints = List(arr.length()) { i ->
            val l = arr.getJSONObject(i)
            val span = l.optJSONObject("utf16Span")
            val sugs = l.optJSONArray("suggestions") ?: JSONArray()
            WritingLint(
                id = l.optString("id", "lint-$epoch-$i"),
                documentRevision = revision,
                checkEpoch = epoch,
                rule = l.optString("rule", ""),
                kind = l.optString("kind", ""),
                message = l.optString("message", ""),
                blockPath = l.optString("blockPath", "0"),
                utf16Start = span?.optInt("start", 0) ?: 0,
                utf16End = span?.optInt("end", 0) ?: 0,
                problemText = l.optString("problemText", ""),
                contextHash = l.optString("contextHash", ""),
                suggestions = parseSuggestions(sugs),
            )
        }
        return WritingCheckResponse(
            epoch = epoch,
            stale = false,
            durationMs = ok.optDouble("durationMs", 0.0),
            truncated = ok.optBoolean("truncated", false),
            hasMore = ok.optBoolean("hasMore", false),
            lints = lints,
        )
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

    companion object {
        fun parseSuggestions(array: JSONArray?): List<WritingSuggestion> {
            if (array == null) return emptyList()
            val out = mutableListOf<WritingSuggestion>()
            for (j in 0 until array.length()) {
                val obj = array.optJSONObject(j)
                if (obj != null) {
                    val kind = SuggestionKind.fromWire(obj.optString("kind", "")) ?: continue
                    val text = obj.optString("text", "")
                    if (kind == SuggestionKind.REPLACE && text.isEmpty()) continue
                    if (kind == SuggestionKind.INSERT_AFTER && text.isEmpty()) continue
                    out.add(WritingSuggestion(kind = kind, text = text))
                } else {
                    val str = array.optString(j, "").trim()
                    if (str.isNotEmpty() && !str.startsWith("{")) {
                        out.add(WritingSuggestion(kind = SuggestionKind.REPLACE, text = str))
                    }
                }
            }
            return out
        }
    }
}

private typealias IBinderAdapter = android.os.IBinder

data class WritingCheckResponse(
    val epoch: Long,
    val stale: Boolean = false,
    val durationMs: Double = 0.0,
    val truncated: Boolean = false,
    val hasMore: Boolean = false,
    val lints: List<WritingLint> = emptyList(),
)
