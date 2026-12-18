package com.vaultor.next.synced

import androidx.annotation.Keep
import java.net.Proxy
import java.util.concurrent.TimeUnit
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.OkHttpClient
import okhttp3.Request

/** Short-lived JNI read transport. The token remains on the native platform boundary. */
@Keep
internal class OneDriveReadTransport(private val bearer: String) {
    @Keep
    fun read(raw: String, graph: Boolean, limit: Int): ByteArray {
        val url = raw.toHttpUrl()
        check(url.isHttps && url.port == 443 && url.username.isEmpty() && url.password.isEmpty()
            && url.fragment == null && limit in 0..1048576)
        val request = Request.Builder().url(url)
        if (graph) {
            check(url.host == "graph.microsoft.com" && url.encodedPath.startsWith("/v1.0/"))
            request.header("Authorization", "Bearer $bearer")
        } else {
            check(url.host.endsWith(".files.1drv.com") || url.host.endsWith(".storage.live.com"))
        }
        return client.newCall(request.build()).execute().use { response ->
            check(response.isSuccessful)
            val body = response.body ?: error("OneDrive returned no content")
            check(body.contentLength() <= limit)
            val source = body.source()
            source.request(limit.toLong() + 1)
            check(source.buffer.size <= limit)
            source.readByteArray()
        }
    }

    private companion object {
        val client = OkHttpClient.Builder().proxy(Proxy.NO_PROXY).retryOnConnectionFailure(false)
            .followRedirects(false).followSslRedirects(false)
            .connectTimeout(8, TimeUnit.SECONDS).callTimeout(25, TimeUnit.SECONDS).build()
    }
}
