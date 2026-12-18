package com.vaultor.next.synced

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import okhttp3.Call
import okhttp3.MediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okio.BufferedSink
import java.io.IOException
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

/** One bounded native operation. Endpoint selection belongs to the typed callers. */
internal class GitHubHttpsCall(private val client: OkHttpClient = defaultClient) {
    private val lock = Any()
    private var active: Call? = null
    private var cancelled = false
    // Elapsed time uses a monotonic clock across all requests made by this provider operation.
    private var startedAt: Long? = null

    fun cancel() {
        val call = synchronized(lock) {
            cancelled = true
            active
        }
        call?.cancel()
    }

    /** Run the synchronous JNI provider on a worker and cancel its current call when the scope ends. */
    suspend fun <T> run(operation: () -> T): T = withContext(Dispatchers.IO) {
        suspendCancellableCoroutine { continuation ->
            continuation.invokeOnCancellation { cancel() }
            if (continuation.isActive) {
                try {
                    continuation.resume(operation())
                } catch (failure: Exception) {
                    continuation.resumeWithException(failure)
                } finally {
                    cancel()
                }
            }
        }
    }

    /** Big-endian HTTP status and payload. Null is interrupted; empty is over the response limit. */
    fun execute(request: Request, maxResponse: Int, success: Int = 200): ByteArray? {
        val call = synchronized(lock) {
            if (cancelled || active != null) return null
            val now = System.nanoTime()
            val start = startedAt ?: now.also { startedAt = it }
            val remaining = OPERATION_NANOS - (now - start)
            if (remaining <= 0) return null
            client.newCall(request.newBuilder().tag(Exchange::class.java, Exchange()).build()).also {
                it.timeout().timeout(minOf(remaining, CALL_NANOS), TimeUnit.NANOSECONDS)
                active = it
            }
        }

        try {
            call.execute().use { response ->
                val statusCode = if (response.code == 403 &&
                    (response.header("Retry-After") != null || response.header("x-ratelimit-remaining") == "0")
                ) 429 else response.code
                val status = byteArrayOf((statusCode ushr 8).toByte(), statusCode.toByte())
                if (response.code != success) return status
                val body = response.body ?: return null
                if (body.contentLength() > maxResponse) return ByteArray(0)
                val source = body.source()
                if (source.request(maxResponse.toLong() + 1)) return ByteArray(0)
                return status + source.readByteArray()
            }
        } catch (_: IOException) {
            return null
        } finally {
            synchronized(lock) { active = null }
        }
    }

    private class Exchange {
        val sent = AtomicBoolean()
    }

    companion object {
        private val OPERATION_NANOS = TimeUnit.SECONDS.toNanos(60)
        private val CALL_NANOS = TimeUnit.SECONDS.toNanos(15)
        internal val defaultClient = OkHttpClient.Builder()
            .followRedirects(false)
            .followSslRedirects(false)
            .retryOnConnectionFailure(false)
            .connectTimeout(8, TimeUnit.SECONDS)
            .readTimeout(10, TimeUnit.SECONDS)
            .writeTimeout(10, TimeUnit.SECONDS)
            .callTimeout(15, TimeUnit.SECONDS)
            .addNetworkInterceptor { chain ->
                val exchange = chain.request().tag(Exchange::class.java)
                if (exchange == null || !exchange.sent.compareAndSet(false, true)) {
                    throw IOException("Additional GitHub HTTP exchange refused")
                }
                chain.proceed(chain.request())
            }
            .build()

        fun oneShot(bytes: ByteArray, type: MediaType): RequestBody = object : RequestBody() {
            override fun contentType() = type
            override fun contentLength() = bytes.size.toLong()
            override fun isOneShot() = true
            override fun writeTo(sink: BufferedSink) { sink.write(bytes) }
        }
    }
}
