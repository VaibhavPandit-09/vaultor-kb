package com.vaultor.next.synced

import androidx.annotation.Keep
import com.vaultor.next.BuildConfig
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import okhttp3.Call
import okhttp3.Interceptor
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.HttpUrl.Companion.toHttpUrl
import okio.BufferedSink
import java.io.IOException
import java.util.concurrent.TimeUnit
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

/** One bounded provider operation. The native credential owner supplies an already verified grant. */
internal class GitHubGraphqlHttps private constructor(
    private val client: OkHttpClient,
    private val bearer: String,
) {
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

    /** JNI wire format is big-endian HTTP status followed by payload. Null is interrupted, empty is over limit. */
    @Keep
    fun post(json: ByteArray, maxResponse: Int): ByteArray? {
        if (json.size !in 1..MAX_REQUEST || maxResponse !in 1..MAX_RESPONSE) return ByteArray(0)
        val request = Request.Builder()
            .url(ENDPOINT)
            .header("Authorization", "Bearer $bearer")
            .header("Accept", "application/json")
            .header("User-Agent", "Vaultor-Android")
            .post(object : RequestBody() {
                override fun contentType() = JSON
                override fun contentLength() = json.size.toLong()
                // A lost mutation reply must be reconciled by the store, never replayed by HTTP.
                override fun isOneShot() = true
                override fun writeTo(sink: BufferedSink) { sink.write(json) }
            })
            .build()
        val call = synchronized(lock) {
            if (cancelled || active != null) return null
            val now = System.nanoTime()
            val start = startedAt ?: now.also { startedAt = it }
            val remaining = OPERATION_NANOS - (now - start)
            if (remaining <= 0) return null
            client.newCall(request).also {
                it.timeout().timeout(minOf(remaining, CALL_NANOS), TimeUnit.NANOSECONDS)
                active = it
            }
        }

        try {
            call.execute().use { response ->
                val status = byteArrayOf((response.code ushr 8).toByte(), response.code.toByte())
                if (response.code != 200) return status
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

    companion object {
        private const val MAX_REQUEST = 256 * 1024
        private const val MAX_RESPONSE = 1024 * 1024
        private val OPERATION_NANOS = TimeUnit.SECONDS.toNanos(60)
        private val CALL_NANOS = TimeUnit.SECONDS.toNanos(15)
        private val ENDPOINT = "https://api.github.com/graphql".toHttpUrl()
        private val JSON = "application/json; charset=utf-8".toMediaType()
        private val tokenPattern = Regex("[A-Za-z0-9_\\-]{1,512}")
        private val client = OkHttpClient.Builder()
            .followRedirects(false)
            .followSslRedirects(false)
            .retryOnConnectionFailure(false)
            .connectTimeout(8, TimeUnit.SECONDS)
            .readTimeout(10, TimeUnit.SECONDS)
            .writeTimeout(10, TimeUnit.SECONDS)
            .callTimeout(15, TimeUnit.SECONDS)
            .build()

        // Platform certificate and hostname verification are left at their defaults.
        fun forVerifiedGrant(bearer: String): GitHubGraphqlHttps {
            require(tokenPattern.matches(bearer)) { "Invalid GitHub grant." }
            return GitHubGraphqlHttps(client, bearer)
        }

        // The debug interceptor short-circuits the network and can only receive this synthetic token.
        fun forSyntheticFixture(interceptor: Interceptor): GitHubGraphqlHttps {
            check(BuildConfig.DEBUG && BuildConfig.SYNCED_LIBRARY_FIXTURE)
            return GitHubGraphqlHttps(client.newBuilder().addInterceptor(interceptor).build(), "vaultor-fixture")
        }
    }
}
