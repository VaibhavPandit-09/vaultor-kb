package com.vaultor.next.synced

import android.app.Activity
import android.content.Context
import com.microsoft.identity.client.AcquireTokenParameters
import com.microsoft.identity.client.AcquireTokenSilentParameters
import com.microsoft.identity.client.AuthenticationCallback
import com.microsoft.identity.client.IAuthenticationResult
import com.microsoft.identity.client.IMultipleAccountPublicClientApplication
import com.microsoft.identity.client.Prompt
import com.microsoft.identity.client.PublicClientApplication
import com.microsoft.identity.client.SilentAuthenticationCallback
import com.microsoft.identity.client.exception.MsalException
import com.microsoft.identity.client.exception.MsalUiRequiredException
import com.vaultor.next.security.KeystoreSealedStore
import java.io.File
import java.security.MessageDigest
import java.util.UUID
import java.util.concurrent.TimeUnit
import kotlin.coroutines.resume
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONObject

private const val authority = "https://login.microsoftonline.com/consumers"
private const val scope = "https://graph.microsoft.com/Files.ReadWrite.AppFolder"
private const val redirect = "msauth://com.vaultor.app.next.dev/Xo8WBi6jzSxKDVR4drqm84yr9iU%3D"

internal enum class OneDriveAuthStatus { CONNECTED, CANCELLED, RECONNECT, WRONG_ACCOUNT, UNAVAILABLE }

internal class SdkGrant(val account: String, val bearer: String)
internal data class OneDriveRoot(val drive: String, val root: String)
internal class OneDriveAuthFailure(val status: OneDriveAuthStatus) : Exception()

internal interface OneDriveSdk {
    suspend fun interactive(activity: Activity, consent: Boolean): SdkGrant
    suspend fun refresh(account: String): SdkGrant
    suspend fun forget(account: String)
}

internal fun interface OneDriveRoots {
    suspend fun read(bearer: String): OneDriveRoot
}

/** MSAL owns its encrypted credential cache. Vaultor seals only the account and
 * exact app-root binding, separately from notes and pending edits. */
internal class OneDriveNativeAuth(
    private val sdk: OneDriveSdk,
    private val graph: OneDriveRoots,
    private val binding: KeystoreSealedStore,
    private val slot: String,
) {
    private val lock = Mutex()

    private suspend fun operation(block: suspend () -> Unit): OneDriveAuthStatus = lock.withLock {
        try {
            block()
            OneDriveAuthStatus.CONNECTED
        } catch (failure: OneDriveAuthFailure) {
            failure.status
        } catch (failure: kotlinx.coroutines.CancellationException) {
            throw failure
        } catch (_: Exception) {
            OneDriveAuthStatus.UNAVAILABLE
        }
    }

    suspend fun connect(activity: Activity, consent: Boolean) = operation {
        val previous = read()
        val grant = sdk.interactive(activity, consent)
        if (previous != null && grant.account != previous.getString("account")) {
            sdk.forget(grant.account)
            throw OneDriveAuthFailure(OneDriveAuthStatus.WRONG_ACCOUNT)
        }
        saveVerified(grant, previous)
    }

    suspend fun refresh() = operation {
        val previous = read() ?: throw OneDriveAuthFailure(OneDriveAuthStatus.RECONNECT)
        val account = previous.getString("account")
        try {
            saveVerified(sdk.refresh(account), previous)
        } catch (failure: OneDriveAuthFailure) {
            if (failure.status == OneDriveAuthStatus.RECONNECT) sdk.forget(account)
            throw failure
        }
    }

    suspend fun boundRoot(): OneDriveRoot? = lock.withLock {
        read()?.let { OneDriveRoot(it.getString("drive"), it.getString("root")) }
    }

    suspend fun <T> readOnline(action: suspend (OneDriveRoot, OneDriveReadTransport) -> T): T = lock.withLock {
        val previous = read() ?: throw OneDriveAuthFailure(OneDriveAuthStatus.RECONNECT)
        val account = previous.getString("account")
        val grant = try {
            sdk.refresh(account).also { saveVerified(it, previous) }
        } catch (failure: OneDriveAuthFailure) {
            if (failure.status == OneDriveAuthStatus.RECONNECT) sdk.forget(account)
            throw failure
        }
        action(OneDriveRoot(previous.getString("drive"), previous.getString("root")), OneDriveReadTransport(grant.bearer))
    }

    private suspend fun read(): JSONObject? = withContext(Dispatchers.IO) {
        val plaintext = binding.readBytes() ?: return@withContext null
        try {
            JSONObject(plaintext.decodeToString()).also {
                check(it.getString("slot") == slot)
            }
        } finally {
            plaintext.fill(0)
        }
    }

    private suspend fun saveVerified(grant: SdkGrant, previous: JSONObject?) {
        val root = graph.read(grant.bearer)
        if (previous != null &&
            (previous.getString("account") != grant.account ||
                previous.getString("drive") != root.drive || previous.getString("root") != root.root)
        ) throw OneDriveAuthFailure(OneDriveAuthStatus.WRONG_ACCOUNT)
        val bytes = JSONObject().put("slot", slot).put("account", grant.account)
            .put("drive", root.drive).put("root", root.root).toString().encodeToByteArray()
        try {
            withContext(Dispatchers.IO) { binding.writeBytes(bytes) }
        } finally {
            bytes.fill(0)
        }
    }

    companion object {
        suspend fun open(context: Context, client: UUID, workspace: UUID): OneDriveNativeAuth =
            withContext(Dispatchers.IO) {
                check(context.packageName == "com.vaultor.app.next.dev")
                val config = JSONObject().put("client_id", client.toString()).put("redirect_uri", redirect)
                    .put("authorization_user_agent", "BROWSER").put("broker_redirect_uri_registered", false)
                    .put("account_mode", "MULTIPLE")
                    .put("authorities", org.json.JSONArray().put(JSONObject().put("type", "AAD")
                        .put("audience", JSONObject().put("type", "PersonalMicrosoftAccount")).put("default", true)))
                val file = File.createTempFile("onedrive-qualification", ".json", context.cacheDir)
                val app = try {
                    file.writeText(config.toString())
                    PublicClientApplication.createMultipleAccountPublicClientApplication(context.applicationContext, file)
                } finally {
                    file.delete()
                }
                val slot = MessageDigest.getInstance("SHA-256")
                    .digest("vaultor-onedrive-personal-v1/$client/$workspace".encodeToByteArray())
                    .joinToString("") { "%02x".format(it) }
                OneDriveNativeAuth(MsalOneDriveSdk(app), HttpOneDriveRoots(),
                    KeystoreSealedStore(File(context.noBackupFilesDir, "onedrive-qualification/$slot.sealed"),
                        "vaultor_onedrive_qualification_v1"), slot)
            }
    }
}

internal class MsalOneDriveSdk(private val app: IMultipleAccountPublicClientApplication) : OneDriveSdk {
    override suspend fun interactive(activity: Activity, consent: Boolean): SdkGrant =
        withContext(Dispatchers.Main.immediate) {
            suspendCancellableCoroutine<Result<SdkGrant>> { result ->
                val callback = object : AuthenticationCallback {
                    override fun onSuccess(value: IAuthenticationResult) {
                        if (result.isActive) result.resume(Result.success(SdkGrant(value.account.id, value.accessToken)))
                    }
                    override fun onError(error: MsalException) {
                        if (result.isActive) result.resume(Result.failure(failure(error)))
                    }
                    override fun onCancel() {
                        if (result.isActive) result.resume(Result.failure(OneDriveAuthFailure(OneDriveAuthStatus.CANCELLED)))
                    }
                }
                val parameters = AcquireTokenParameters.Builder().startAuthorizationFromActivity(activity)
                    .fromAuthority(authority).withScopes(listOf(scope))
                    .withPrompt(if (consent) Prompt.CONSENT else Prompt.SELECT_ACCOUNT)
                    .withCallback(callback).build()
                app.acquireToken(parameters)
            }.getOrThrow()
        }

    override suspend fun refresh(account: String): SdkGrant = withContext(Dispatchers.IO) {
        val known = app.getAccount(account) ?: throw OneDriveAuthFailure(OneDriveAuthStatus.RECONNECT)
        suspendCancellableCoroutine<Result<SdkGrant>> { result ->
            val callback = object : SilentAuthenticationCallback {
                override fun onSuccess(value: IAuthenticationResult) {
                    if (result.isActive) result.resume(Result.success(SdkGrant(value.account.id, value.accessToken)))
                }
                override fun onError(error: MsalException) {
                    if (result.isActive) result.resume(Result.failure(failure(error)))
                }
            }
            app.acquireTokenSilentAsync(AcquireTokenSilentParameters.Builder().forAccount(known)
                .fromAuthority(authority).withScopes(listOf(scope)).forceRefresh(true)
                .withCallback(callback).build())
        }.getOrThrow()
    }

    override suspend fun forget(account: String) {
        withContext(Dispatchers.IO) { app.getAccount(account)?.let { app.removeAccount(it) } }
    }

    private fun failure(error: MsalException) = OneDriveAuthFailure(
        if (error is MsalUiRequiredException) OneDriveAuthStatus.RECONNECT else OneDriveAuthStatus.UNAVAILABLE
    )
}

private class HttpOneDriveRoots : OneDriveRoots {
    private val http = OkHttpClient.Builder().followRedirects(false).followSslRedirects(false)
        .retryOnConnectionFailure(false).callTimeout(15, TimeUnit.SECONDS).build()
    private val root = "https://graph.microsoft.com/v1.0/me/drive/special/approot?\$select=id,parentReference,folder,remoteItem,deleted"

    override suspend fun read(bearer: String): OneDriveRoot = withContext(Dispatchers.IO) {
        http.newCall(Request.Builder().url(root).header("Authorization", "Bearer $bearer").build()).execute().use { reply ->
            if (reply.code == 401 || reply.code == 403) throw OneDriveAuthFailure(OneDriveAuthStatus.RECONNECT)
            if (!reply.isSuccessful) throw OneDriveAuthFailure(OneDriveAuthStatus.UNAVAILABLE)
            val reader = checkNotNull(reply.body).source()
            val data = reader.readByteArrayAtMost(65537)
            check(data.size <= 65536)
            val json = JSONObject(data.decodeToString())
            val parent = json.getJSONObject("parentReference")
            if (parent.optString("driveType") != "personal" || json.optJSONObject("folder") == null ||
                !json.isNull("remoteItem") || !json.isNull("deleted")) throw OneDriveAuthFailure(OneDriveAuthStatus.WRONG_ACCOUNT)
            OneDriveRoot(parent.getString("driveId"), json.getString("id")).also { value ->
                val id = Regex("[A-Za-z0-9!_.-]{1,256}")
                check(id.matches(value.drive) && id.matches(value.root))
            }
        }
    }

    private fun okio.BufferedSource.readByteArrayAtMost(max: Long): ByteArray {
        request(max)
        return readByteArray(minOf(max, buffer.size))
    }
}
