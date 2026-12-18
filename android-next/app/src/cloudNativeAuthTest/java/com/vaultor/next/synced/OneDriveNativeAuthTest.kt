package com.vaultor.next.synced

import android.app.Activity
import android.content.pm.PackageManager
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.vaultor.next.security.KeystoreSealedStore
import com.microsoft.identity.client.AcquireTokenParameters
import com.microsoft.identity.client.AcquireTokenSilentParameters
import com.microsoft.identity.client.IAccount
import com.microsoft.identity.client.IAuthenticationResult
import com.microsoft.identity.client.IMultipleAccountPublicClientApplication
import com.microsoft.identity.client.Prompt
import com.microsoft.identity.client.exception.MsalUiRequiredException
import java.io.File
import java.lang.reflect.Proxy
import java.security.MessageDigest
import java.util.UUID
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class OneDriveNativeAuthTest {
    private inline fun <reified T> proxy(crossinline call: (String, Array<out Any?>) -> Any?): T =
        Proxy.newProxyInstance(T::class.java.classLoader, arrayOf(T::class.java)) { _, method, args ->
            call(method.name, args ?: emptyArray())
        } as T

    @Test fun verifiesQualificationCertificateAndSealedAccountAcrossRevocation() = runBlocking {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        assertEquals("com.vaultor.app.next.dev", context.packageName)
        val apk = context.packageManager.getPackageInfo(context.packageName, PackageManager.GET_SIGNING_CERTIFICATES)
        val signer = checkNotNull(apk.signingInfo).apkContentsSigners.single().toByteArray()
        val sha1 = MessageDigest.getInstance("SHA-1").digest(signer).joinToString("") { "%02x".format(it) }
        assertEquals("5e8f16062ea3cd2c4a0d547876baa6f38cabf625", sha1)

        val dir = File(context.noBackupFilesDir, "auth-test-" + UUID.randomUUID()).apply { mkdirs() }
        val binding = File(dir, "binding.sealed")
        val edit = File(dir, "offline.md").apply { writeText("# preserve local edit") }
        val original = "disposable-account-one"
        var account = original
        var cancelled = true
        var revoked = false
        var forgotten: String? = null
        var rootId = "root-a"
        var shownPrompt: Prompt? = null
        fun sdkAccount(id: String) = proxy<IAccount> { method, _ ->
            when (method) {
                "getId" -> id
                else -> error("Unexpected fake MSAL account method: $method")
            }
        }
        fun sdkResult(id: String) = proxy<IAuthenticationResult> { method, _ ->
            when (method) {
                "getAccount" -> sdkAccount(id)
                "getAccessToken" -> "disposable-token"
                else -> error("Unexpected fake MSAL result method: $method")
            }
        }
        val app = proxy<IMultipleAccountPublicClientApplication> { method, args ->
            when (method) {
                "acquireToken" -> {
                    val parameters = args.single() as AcquireTokenParameters
                    shownPrompt = parameters.prompt
                    if (cancelled) parameters.callback.onCancel()
                    else parameters.callback.onSuccess(sdkResult(account))
                    null
                }
                "getAccount" -> sdkAccount(args.single() as String)
                "removeAccount" -> {
                    forgotten = (args.single() as IAccount).id
                    true
                }
                "acquireTokenSilentAsync" -> {
                    val parameters = args.single() as AcquireTokenSilentParameters
                    assertEquals(true, parameters.forceRefresh)
                    assertEquals(original, parameters.account.id)
                    if (revoked) parameters.callback.onError(MsalUiRequiredException("invalid_grant"))
                    else parameters.callback.onSuccess(sdkResult(original))
                    null
                }
                else -> error("Unexpected fake MSAL method: $method")
            }
        }
        val sdk = MsalOneDriveSdk(app)
        val graph = OneDriveRoots { token ->
            assertEquals("disposable-token", token)
            OneDriveRoot("disposable-drive", rootId)
        }
        fun open(slot: String = "fixture-slot") = OneDriveNativeAuth(
            sdk, graph, KeystoreSealedStore(binding, "vaultor_onedrive_auth_instrumentation_v1"), slot,
        )
        try {
            androidx.test.core.app.ActivityScenario.launch(com.vaultor.next.ui.MainActivity::class.java).use { scenario ->
                lateinit var activity: Activity
                scenario.onActivity { activity = it }
                assertEquals(OneDriveAuthStatus.CANCELLED, open().connect(activity, false))
                assertFalse(binding.exists())
                assertEquals(Prompt.SELECT_ACCOUNT, shownPrompt)
                cancelled = false
                assertEquals(OneDriveAuthStatus.CONNECTED, open().connect(activity, false))
                assertFalse(binding.readBytes().decodeToString().contains(original))
                assertFalse(binding.readBytes().decodeToString().contains("disposable-token"))
                assertEquals(OneDriveAuthStatus.CONNECTED, open().refresh())
                assertEquals(OneDriveAuthStatus.UNAVAILABLE, open("another-slot").refresh())
                revoked = true
                assertEquals(OneDriveAuthStatus.RECONNECT, open().refresh())
                assertEquals(original, forgotten)
                account = "other-account"
                assertEquals(OneDriveAuthStatus.WRONG_ACCOUNT, open().connect(activity, true))
                assertEquals(account, forgotten)
                account = original
                rootId = "replacement-root"
                assertEquals(OneDriveAuthStatus.WRONG_ACCOUNT, open().connect(activity, true))
                rootId = "root-a"
                revoked = false
                assertEquals(OneDriveAuthStatus.CONNECTED, open().connect(activity, true))
                assertEquals(Prompt.CONSENT, shownPrompt)
                assertEquals(OneDriveAuthStatus.CONNECTED, open().refresh())
                assertEquals("# preserve local edit", edit.readText())
            }
        } finally {
            dir.deleteRecursively()
        }
    }
}
