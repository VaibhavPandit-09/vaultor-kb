package com.vaultor.next.synced

import androidx.annotation.Keep
import com.vaultor.next.BuildConfig
import okhttp3.Interceptor
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.Request
import okhttp3.HttpUrl.Companion.toHttpUrl

/** One bounded provider operation for an already verified native grant. */
internal class GitHubGraphqlHttps private constructor(
    private val calls: GitHubHttpsCall,
    private val bearer: String,
) {
    suspend fun <T> run(operation: () -> T): T = calls.run(operation)

    @Keep
    fun post(json: ByteArray, maxResponse: Int): ByteArray? =
        post(calls, bearer, json, maxResponse)

    companion object {
        private const val MAX_REQUEST = 256 * 1024
        private const val MAX_RESPONSE = 1024 * 1024
        private val ENDPOINT = "https://api.github.com/graphql".toHttpUrl()
        private val JSON = "application/json; charset=utf-8".toMediaType()
        private val tokenPattern = Regex("[A-Za-z0-9_-]{1,516}")

        fun forVerifiedGrant(bearer: String): GitHubGraphqlHttps {
            require(tokenPattern.matches(bearer)) { "Invalid GitHub grant." }
            return GitHubGraphqlHttps(GitHubHttpsCall(), bearer)
        }

        fun forSyntheticFixture(interceptor: Interceptor): GitHubGraphqlHttps {
            check(BuildConfig.DEBUG && BuildConfig.SYNCED_LIBRARY_FIXTURE)
            val client = GitHubHttpsCall.defaultClient.newBuilder().addInterceptor(interceptor).build()
            return GitHubGraphqlHttps(GitHubHttpsCall(client), "vaultor-fixture")
        }

        internal fun post(
            calls: GitHubHttpsCall,
            bearer: String,
            json: ByteArray,
            maxResponse: Int,
        ): ByteArray? {
            if (json.size !in 1..MAX_REQUEST || maxResponse !in 1..MAX_RESPONSE) return ByteArray(0)
            if (!tokenPattern.matches(bearer)) return null
            val request = Request.Builder()
                .url(ENDPOINT)
                .header("Authorization", "Bearer $bearer")
                .header("Accept", "application/json")
                .header("User-Agent", "Vaultor-Android")
                .post(GitHubHttpsCall.oneShot(json, JSON))
                .build()
            return calls.execute(request, maxResponse)
        }
    }
}
