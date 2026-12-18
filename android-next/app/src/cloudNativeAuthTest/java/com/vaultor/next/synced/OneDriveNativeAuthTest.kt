package com.vaultor.next.synced

import android.app.Activity
import android.content.pm.PackageManager
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.vaultor.next.security.KeystoreSealedStore
import java.io.File
import java.security.MessageDigest
import java.util.UUID
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class OneDriveNativeAuthTest {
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
        val sdk = object : OneDriveSdk {
            override suspend fun interactive(activity: Activity, consent: Boolean): SdkGrant {
                if (cancelled) throw OneDriveAuthFailure(OneDriveAuthStatus.CANCELLED)
                return SdkGrant(account, "disposable-token")
            }
            override suspend fun refresh(account: String): SdkGrant {
                if (revoked) throw OneDriveAuthFailure(OneDriveAuthStatus.RECONNECT)
                assertEquals(original, account)
                return SdkGrant(account, "disposable-token")
            }
            override suspend fun forget(account: String) { forgotten = account }
        }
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
                assertEquals(OneDriveAuthStatus.CONNECTED, open().refresh())
                assertEquals("# preserve local edit", edit.readText())
            }
        } finally {
            dir.deleteRecursively()
        }
    }
}
