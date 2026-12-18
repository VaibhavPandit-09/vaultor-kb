package com.vaultor.next.synced

import androidx.annotation.Keep
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.Request

/** Closed list of OAuth and grant-verification requests available to the native setup service. */
@Keep
internal class GitHubSetupHttps(
    private val calls: GitHubHttpsCall,
    private val networkAvailable: () -> Boolean,
) {
    suspend fun <T> run(operation: () -> T): T = calls.run(operation)

    fun exchange(operation: Int, installation: String, form: ByteArray, access: ByteArray?): ByteArray? {
        try {
            if (!networkAvailable()) return null
            val request = Request.Builder()
                .header("Accept", "application/json")
                .header("User-Agent", "Vaultor-Android")
            when (operation) {
                DEVICE, TOKEN -> {
                    if (access != null || installation.isNotEmpty() || form.size !in 1..4096) return null
                    request.url(if (operation == DEVICE) DEVICE_URL else TOKEN_URL)
                        .post(GitHubHttpsCall.oneShot(form, FORM))
                }
                ACCOUNT, INSTALLATIONS, REPOSITORIES -> {
                    if (!isAccessToken(access)) return null
                    val page = if (operation == ACCOUNT) {
                        if (form.isNotEmpty()) return null
                        null
                    } else {
                        if (form.size !in 17..18) return null
                        PAGE.matchEntire(form.decodeToString())?.groupValues?.get(1) ?: return null
                    }
                    val url = when (operation) {
                        ACCOUNT -> ACCOUNT_URL
                        INSTALLATIONS -> INSTALLATIONS_URL
                        else -> {
                            if (!installation.matches(INSTALLATION_ID)) return null
                            INSTALLATIONS_URL.newBuilder()
                                .addPathSegment(installation)
                                .addPathSegment("repositories")
                                .build()
                        }
                    }
                    if (operation != REPOSITORIES && installation.isNotEmpty()) return null
                    val endpoint = if (page == null) url else url.newBuilder()
                        .addQueryParameter("per_page", "5").addQueryParameter("page", page).build()
                    request.url(endpoint)
                        .header("Authorization", "Bearer ${requireNotNull(access).decodeToString()}")
                        .header("X-GitHub-Api-Version", "2026-03-10")
                        .get()
                }
                else -> return null
            }
            return calls.execute(request.build(), MAX_OAUTH_REPLY)
        } finally {
            form.fill(0)
            access?.fill(0)
        }
    }

    fun createPrivateRepository(body: ByteArray, access: ByteArray): ByteArray? {
        try {
            if (!networkAvailable() || !isAccessToken(access) || body.size !in 1..512) return null
            return calls.execute(Request.Builder().url("https://api.github.com/user/repos")
                .header("Accept", "application/vnd.github+json")
                .header("User-Agent", "Vaultor-Android")
                .header("Authorization", "Bearer ${access.decodeToString()}")
                .header("X-GitHub-Api-Version", "2026-03-10")
                .post(GitHubHttpsCall.oneShot(body, JSON)).build(), MAX_OAUTH_REPLY, success = 201)
        } finally {
            access.fill(0)
            body.fill(0)
        }
    }

    fun createStarterNote(owner: String, name: String, body: ByteArray, access: ByteArray): ByteArray? {
        try {
            if (!networkAvailable() || !isAccessToken(access) || !owner.matches(OWNER) ||
                !name.matches(REPOSITORY) || name == "." || name == ".." || body.size !in 1..512) return null
            val url = REPOSITORIES_URL.newBuilder().addPathSegment(owner).addPathSegment(name)
                .addPathSegment("contents").addPathSegment("Welcome.md").build()
            return calls.execute(Request.Builder().url(url)
                .header("Accept", "application/vnd.github+json")
                .header("User-Agent", "Vaultor-Android")
                .header("Authorization", "Bearer ${access.decodeToString()}")
                .header("X-GitHub-Api-Version", "2026-03-10")
                .put(GitHubHttpsCall.oneShot(body, JSON)).build(), 4096)
        } finally {
            access.fill(0)
            body.fill(0)
        }
    }

    fun graph(json: ByteArray, access: ByteArray, maximum: Int): ByteArray? =
        try {
            if (networkAvailable() && isAccessToken(access)) GitHubGraphqlHttps.post(calls, access.decodeToString(), json, maximum)
            else null
        } finally {
            access.fill(0)
        }

    companion object {
        private const val DEVICE = 0
        private const val TOKEN = 1
        private const val ACCOUNT = 2
        private const val INSTALLATIONS = 3
        private const val REPOSITORIES = 4
        private const val MAX_OAUTH_REPLY = 64 * 1024
        private val DEVICE_URL = "https://github.com/login/device/code".toHttpUrl()
        private val TOKEN_URL = "https://github.com/login/oauth/access_token".toHttpUrl()
        private val ACCOUNT_URL = "https://api.github.com/user".toHttpUrl()
        private val INSTALLATIONS_URL = "https://api.github.com/user/installations".toHttpUrl()
        private val PAGE = Regex("page=([1-9]|1[0-9]|20)&per_page=5")
        private val INSTALLATION_ID = Regex("[1-9][0-9]{0,19}")
        private val ACCESS_TOKEN = Regex("ghu_[A-Za-z0-9_]{1,512}")
        private val REPOSITORIES_URL = "https://api.github.com/repos".toHttpUrl()
        private val OWNER = Regex("[A-Za-z0-9-]{1,255}")
        private val REPOSITORY = Regex("[A-Za-z0-9_.-]{1,255}")
        private val JSON = "application/json".toMediaType()
        private val FORM = "application/x-www-form-urlencoded".toMediaType()

        private fun isAccessToken(access: ByteArray?): Boolean =
            access != null && access.size in 5..516 && ACCESS_TOKEN.matches(access.decodeToString())

        fun production() = GitHubSetupHttps(GitHubHttpsCall()) { true }

    }
}
