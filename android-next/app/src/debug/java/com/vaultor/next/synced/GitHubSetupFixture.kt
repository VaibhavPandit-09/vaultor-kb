package com.vaultor.next.synced

import com.vaultor.next.BuildConfig
import okhttp3.Interceptor
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import okio.Buffer
import org.json.JSONObject
import java.net.URLDecoder
import java.util.concurrent.atomic.AtomicBoolean

// In this isolated host test, another activity instance reconnects to the same simulated
// GitHub account. Its consent survives recreation just as it does outside the app.
private val simulatedRemoteAccount by lazy { GitHubSetupFixture() }
internal fun newGitHubSetupFixture(): GitHubSetupFixtureControls = simulatedRemoteAccount

private class GitHubSetupFixture : Interceptor, GitHubSetupFixtureControls {
    private val writeRemoved = AtomicBoolean()
    private val deletedReview = AtomicBoolean()

    private val deviceApproved = AtomicBoolean()
    private val granted = AtomicBoolean()
    private val prepared = AtomicBoolean()

    override fun approveDevice() { deviceApproved.set(true) }
    override fun grantSelectedAccess() { granted.set(true) }
    override fun removeWriteAccess(enabled: Boolean) { writeRemoved.set(enabled) }
    override fun removeReviewHead(enabled: Boolean) { deletedReview.set(enabled) }
    override fun operation(networkAvailable: () -> Boolean): GitHubSetupHttps {
        check(BuildConfig.DEBUG && BuildConfig.SYNCED_LIBRARY_FIXTURE)
        val client = GitHubHttpsCall.defaultClient.newBuilder().addInterceptor(this).build()
        return GitHubSetupHttps(GitHubHttpsCall(client), networkAvailable)
    }

    override fun intercept(chain: Interceptor.Chain): Response {
        val request = chain.request()
        val url = request.url
        check(url.isHttps && url.port == 443)
        val reply = when (url.host) {
            "github.com" -> oauth(request)
            "api.github.com" -> when (url.encodedPath) {
                "/graphql" -> graph(request)
                "/repos/fixture-owner/empty-library/contents/Welcome.md" -> {
                    check(granted.get() && !writeRemoved.get())
                    check(request.method == "PUT" && request.body?.isOneShot() == true && request.url.query == null)
                    check(request.header("Authorization") == "Bearer ghu_setup_rotated")
                    check(request.header("X-GitHub-Api-Version") == "2026-03-10")
                    val body = JSONObject(read(request))
                    check(body.keys().asSequence().toSet() == setOf("message", "content"))
                    check(String(android.util.Base64.decode(body.getString("content"), android.util.Base64.DEFAULT))
                        .startsWith("# Welcome to your Synced Library"))
                    check(prepared.compareAndSet(false, true))
                    return response(request, 201, "{}")
                }
                else -> rest(request)
            }
            else -> error("Unexpected fixture host")
        }
        return response(request, 200, reply)
    }

    private fun response(request: Request, status: Int, reply: String) =
        Response.Builder()
            .request(request).protocol(Protocol.HTTP_1_1).code(status).message("Fixture response")
            .body(reply.toResponseBody("application/json".toMediaType())).build()

    private fun read(request: Request): String =
        Buffer().also { requireNotNull(request.body).writeTo(it) }.readUtf8()

    private fun oauth(request: Request): String {
        check(request.method == "POST" && request.body?.isOneShot() == true)
        check(request.header("Authorization") == null && request.url.query == null)
        val form = read(request).split("&").associate { entry ->
            val (name, value) = entry.split("=", limit = 2)
            name to URLDecoder.decode(value, Charsets.UTF_8)
        }
        check(form["client_id"] == "VaultorSetupFixture")
        return when (request.url.encodedPath) {
            "/login/device/code" -> {
                check(form.keys == setOf("client_id"))
                deviceApproved.set(false)
                """{"device_code":"fixture_setup_device","user_code":"DEMO-SETUP","verification_uri":"https://github.com/login/device","expires_in":60,"interval":2}"""
            }
            "/login/oauth/access_token" -> when (form["grant_type"]) {
                "urn:ietf:params:oauth:grant-type:device_code" -> {
                    check(form.keys == setOf("client_id", "device_code", "grant_type"))
                    check(form["device_code"] == "fixture_setup_device")
                    if (!deviceApproved.get()) return """{"error":"authorization_pending"}"""
                    """{"access_token":"ghu_setup_first","refresh_token":"ghr_setup_first","expires_in":25,"refresh_token_expires_in":600,"token_type":"bearer"}"""
                }
                "refresh_token" -> {
                    check(form.keys == setOf("client_id", "grant_type", "refresh_token"))
                    check(form["refresh_token"] == "ghr_setup_first")
                    """{"access_token":"ghu_setup_rotated","refresh_token":"ghr_setup_rotated","expires_in":540,"refresh_token_expires_in":600,"token_type":"bearer"}"""
                }
                else -> error("Unexpected GitHub fixture grant type")
            }
            else -> error("Unexpected GitHub fixture OAuth path")
        }
    }

    private fun rest(request: Request): String {
        check(request.method == "GET" && request.body == null)
        check(request.header("Authorization") in setOf("Bearer ghu_setup_first", "Bearer ghu_setup_rotated"))
        check(request.header("X-GitHub-Api-Version") == "2026-03-10")
        return when (request.url.encodedPath) {
            "/user" -> {
                check(request.url.query == null)
                """{"id":101}"""
            }
            "/user/installations" -> {
                check(request.url.query == "per_page=5&page=1")
                if (!granted.get()) return """{"total_count":0,"installations":[]}"""
                """{"total_count":1,"installations":[{"id":103,"app_id":102,"account":{"id":201,"login":"fixture-owner"},"repository_selection":"selected","suspended_at":null,"permissions":{"contents":"write","metadata":"read"}}]}"""
            }
            "/user/installations/103/repositories" -> {
                val page = requireNotNull(request.url.queryParameter("page"))
                check(page in setOf("1", "2") && request.url.query == "per_page=5&page=$page")
                fun repo(id: Int, name: String, node: String, visibility: String, push: Boolean) =
                    """{"id":$id,"name":"$name","node_id":"$node","owner":{"id":201,"login":"fixture-owner"},"full_name":"fixture-owner/$name","visibility":"$visibility","archived":false,"disabled":false,"permissions":{"push":$push}}"""
                val rows = if (page == "1") listOf(
                    repo(104, "private-notes", "R_vaultor_disposable_notes", "private", !writeRemoved.get()),
                ) + (110..113).map { repo(it, "read-only-$it", "R_read_$it", "private", false) }
                else listOf(repo(105, "public-notes", "R_vaultor_public_notes", "public", true),
                    repo(106, "empty-library", "R_vaultor_empty_library", "private", !writeRemoved.get()))
                """{"total_count":7,"repositories":[${rows.joinToString(",")}]}"""
            }
            else -> error("Unexpected GitHub fixture REST path")
        }
    }

    private fun graph(request: Request): String {
        check(request.method == "POST" && request.body?.isOneShot() == true && request.url.query == null)
        check(request.header("Authorization") == "Bearer ghu_setup_rotated")
        val payload = JSONObject(read(request))
        val variables = payload.getJSONObject("variables")
        val node = variables.getString("repo")
        check(node in setOf("R_vaultor_disposable_notes", "R_vaultor_public_notes", "R_vaultor_empty_library"))
        val visibility = if (node == "R_vaultor_public_notes") "PUBLIC" else "PRIVATE"
        val identity = """"id":"$node","visibility":"$visibility","viewerPermission":"WRITE""""
        return when {
            payload.getString("query").startsWith("query SyncedSetup") -> {
                if (node == "R_vaultor_empty_library") {
                    val default = if (prepared.get()) """{"name":"main"}""" else "null"
                    val branches = if (prepared.get()) """{"name":"main","prefix":"refs/heads/"}""" else ""
                    return """{"data":{"viewer":{"login":"fixture-account"},"node":{$identity,"nameWithOwner":"fixture-owner/empty-library","defaultBranchRef":$default,"refs":{"nodes":[$branches],"pageInfo":{"hasNextPage":false,"endCursor":null}}}}}"""
                }
                val first = variables.isNull("after")
                check(first || variables.getString("after") == "fixture-page-two")
                val branch = if (first) "main" else "review"
                val cursor = if (first) "\"fixture-page-two\"" else "null"
                """{"data":{"viewer":{"login":"fixture-account"},"node":{$identity,"nameWithOwner":"fixture-owner/${visibility.lowercase()}-notes","defaultBranchRef":{"name":"main"},"refs":{"nodes":[{"name":"$branch","prefix":"refs/heads/"}],"pageInfo":{"hasNextPage":$first,"endCursor":$cursor}}}}}"""
            }
            payload.getString("query").startsWith("query SyncedHead") -> {
                val branch = variables.getString("ref").removePrefix("refs/heads/")
                check(branch in setOf("main", "review"))
                val ref = if (branch == "review" && deletedReview.get()) "null" else
                    """{"id":"REF_$branch","name":"$branch","prefix":"refs/heads/","target":{"oid":"${"a".repeat(40)}","tree":{"oid":"${"b".repeat(40)}"}}}"""
                """{"data":{"node":{$identity,"branch":$ref}}}"""
            }
            else -> error("Setup must never issue a mutation")
        }
    }
}
