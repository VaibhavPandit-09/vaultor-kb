package com.vaultor.next.synced

import com.vaultor.next.BuildConfig
import okhttp3.Interceptor
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody
import okhttp3.ResponseBody.Companion.toResponseBody
import okio.Buffer
import okio.BufferedSource
import java.io.IOException

internal fun fixtureHttpsFailure(mode: String): GitHubGraphqlHttps {
    check(BuildConfig.DEBUG && BuildConfig.SYNCED_LIBRARY_FIXTURE)
    val interceptor = Interceptor { chain ->
        val request = chain.request()
        check(request.url.toString() == "https://api.github.com/graphql")
        check(request.method == "POST" && request.body?.isOneShot() == true)
        check(request.header("Authorization") == "Bearer vaultor-fixture")
        if (mode == "interrupted") throw IOException("Synthetic TLS interruption")

        val status = when (mode) {
            "denied" -> 401
            "redirect" -> 307
            "oversized" -> 200
            else -> error("Unknown HTTPS fixture mode.")
        }
        val body = if (mode == "oversized") {
            // An unknown Content-Length must still be bounded.
            object : ResponseBody() {
                private val bytes = Buffer().write(ByteArray(1024 * 1024 + 1))
                override fun contentType() = "application/json".toMediaType()
                override fun contentLength() = -1L
                override fun source(): BufferedSource = bytes
            }
        } else {
            "".toResponseBody()
        }
        Response.Builder()
            .request(request)
            .protocol(Protocol.HTTP_1_1)
            .code(status)
            .message("Synthetic response")
            .apply { if (status == 307) header("Location", "https://example.invalid/graphql") }
            .body(body)
            .build()
    }
    val client = GitHubHttpsCall.defaultClient.newBuilder().addInterceptor(interceptor).build()
    return GitHubGraphqlHttps(GitHubHttpsCall(client), "vaultor-fixture")
}
