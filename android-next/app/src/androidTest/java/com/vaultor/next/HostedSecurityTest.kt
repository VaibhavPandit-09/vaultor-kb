package com.vaultor.next

import android.content.Context
import android.util.Log
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.vaultor.next.gateway.*
import com.vaultor.next.nativebridge.VaultorRust
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.util.UUID
import javax.net.ssl.SSLException

@RunWith(AndroidJUnit4::class)
class HostedSecurityTest {
    private val context: Context
        get() = InstrumentationRegistry.getInstrumentation().targetContext

    private fun startTestHost(accessDir: File, wsDir: File): JSONObject =
        VaultorRust.startHostSealedWithKeystore(accessDir, wsDir.absolutePath, "127.0.0.1:0")

    private fun completeVerifiedPairing(
        gateway: HostedWorkspaceGateway,
        hostHandle: Long,
        baseUrl: String,
        fingerprint: String,
        wsId: String,
        grantWrite: Boolean = true,
    ): PairedHostProfile {
        val pending = gateway.enrollWithVerifiedFingerprint(baseUrl, fingerprint, "SecurityTestDevice")
        VaultorRust.unwrapOk(
            VaultorRust.nativeHostOwnerCommand(hostHandle, "approve ${pending.id} ${pending.code}"),
        )
        val approved = gateway.pollPairing(pending, "SecurityTestDevice")
        assertNotNull("Expected approved profile", approved)

        val devicesArr = VaultorRust.unwrapOk(
            VaultorRust.nativeHostOwnerCommand(hostHandle, "devices"),
        ).getJSONArray("ok")
        assertTrue(devicesArr.length() >= 1)
        val deviceId = devicesArr.getJSONObject(0).getString("id")
        VaultorRust.unwrapOk(
            VaultorRust.nativeHostOwnerCommand(
                hostHandle,
                "grant-perms $deviceId $wsId true $grantWrite $grantWrite false false",
            ),
        )
        return approved!!
    }

    @Test
    fun hosted_tls_pinning_qr_revocation_address_change_and_keystore() {
        val sandbox = File(context.noBackupFilesDir, "host-sec-test-${UUID.randomUUID()}").apply { mkdirs() }
        val accessA = File(sandbox, "access-a").apply { mkdirs() }
        val wsDirA = File(sandbox, "ws-a").apply { mkdirs() }
        val accessB = File(sandbox, "access-b").apply { mkdirs() }
        val wsDirB = File(sandbox, "ws-b").apply { mkdirs() }
        val storeDir = File(context.noBackupFilesDir, "paired-hosts-v2.enc")
        val legacyPlain = File(context.noBackupFilesDir, "paired-hosts-v1.json")

        var handleA = 0L
        var handleB = 0L
        try {
            storeDir.delete()
            legacyPlain.delete()

            val infoA = startTestHost(accessA, wsDirA)
            assertFalse("Plaintext ca-key.pem must NEVER be written on disk", File(accessA, "ca-key.pem").exists())
            assertTrue("Sealed ca-key-v2.enc must protect host CA private key", File(accessA, "ca-key-v2.enc").exists())
            assertFalse("Sealed CA key must not expose PEM header", File(accessA, "ca-key-v2.enc").readText().contains("BEGIN PRIVATE KEY"))
            handleA = infoA.getLong("handle")
            val addrA = infoA.getString("address")
            val fpA = infoA.getString("fingerprint")
            val hostIdA = infoA.getString("hostId")
            val wsIdA = infoA.getString("workspaceId")
            val urlA = "https://$addrA"

            val infoB = startTestHost(accessB, wsDirB)
            handleB = infoB.getLong("handle")
            val addrB = infoB.getString("address")
            val urlB = "https://$addrB"

            val gateway = HostedWorkspaceGateway()
            val store = HostProfileStore(context)

            // 1. Candidate probe discovers metadata without trusting or persisting credentials
            val probe = gateway.probeCandidateHost(urlA)
            assertTrue(probe.untrustedCandidateOnly)
            assertEquals(fpA, probe.candidateFingerprint)
            assertEquals(hostIdA, probe.candidateHostId)
            assertTrue("Probe must NOT write Keystore profiles", store.list().isEmpty())

            // 2. Mismatched fingerprint MUST be rejected before pairing
            val wrongFp = "0".repeat(64)
            var rejectedMismatch = false
            try {
                gateway.enrollWithVerifiedFingerprint(urlA, wrongFp, "BadFP")
            } catch (_: HostConnectionSecurityException) {
                rejectedMismatch = true
            }
            assertTrue("Mismatched fingerprint must be rejected", rejectedMismatch)
            assertFalse("Failed enrollment must not create sealed credential file", storeDir.exists())

            // 3. Interrupted / rejected pairing leaves ZERO Keystore credentials
            val interruptedPending = gateway.enrollWithVerifiedFingerprint(urlA, fpA, "CancelledDev")
            VaultorRust.unwrapOk(
                VaultorRust.nativeHostOwnerCommand(handleA, "reject ${interruptedPending.id} ${interruptedPending.code}"),
            )
            var failedRejected = false
            try {
                gateway.pollPairing(interruptedPending, "CancelledDev")
            } catch (_: IllegalStateException) {
                failedRejected = true
            }
            assertTrue("Rejected pairing must fail", failedRejected)
            assertTrue("No credential persisted after interrupted pairing", store.list().isEmpty())

            // 4. Legitimate QR validation & expired QR refusal
            val nowSec = System.currentTimeMillis() / 1000L
            val expiredQr = "vaultor-next:" + JSONObject()
                .put("v", 1)
                .put("expires", nowSec - 60)
                .put("hostId", hostIdA)
                .put("fingerprint", fpA)
                .put("address", urlA)
                .toString()
            var expiredRejected = false
            try {
                gateway.enrollFromPairingQr(expiredQr, "ExpiredQrDev")
            } catch (_: IllegalArgumentException) {
                expiredRejected = true
            }
            assertTrue("Expired QR must be refused", expiredRejected)

            // 5. Verified pairing + Keystore AES-GCM encrypted persistence
            val profileA = completeVerifiedPairing(gateway, handleA, urlA, fpA, wsIdA)
            store.upsert(profileA)
            assertTrue("Sealed Keystore file must exist", storeDir.exists())
            val encryptedRaw = storeDir.readText()
            assertFalse(
                "Bearer token must NEVER appear in plaintext inside sealed file",
                encryptedRaw.contains(profileA.token),
            )
            assertEquals(1, store.list().size)
            assertEquals(profileA.token, store.list().first().token)

            gateway.attachProfile(profileA)
            val remoteWss = gateway.listHostWorkspaces(profileA)
            assertEquals(1, remoteWss.size)

            // 6. Substituted certificate / wrong host on same IP MUST be rejected
            var substitutedRejected = false
            try {
                gateway.updateHostAddress(profileA, urlB, store)
            } catch (e: Exception) {
                if (e is SSLException || e is HostConnectionSecurityException) {
                    substitutedRejected = true
                }
            }
            assertTrue("Substituted CA on target URL must be rejected", substitutedRejected)

            var directMitmRejected = false
            try {
                gateway.listHostWorkspaces(profileA.copy(baseUrl = urlB))
            } catch (e: Exception) {
                if (e is SSLException || e is HostConnectionSecurityException) {
                    directMitmRejected = true
                }
            }
            assertTrue("Pinned client must reject substituted server cert on requests", directMitmRejected)

            // 7. Mismatched SAN/hostname (`localhost` vs cert SAN `127.0.0.1`) MUST be rejected
            val portA = addrA.substringAfter(':').toInt()
            var wrongSanRejected = false
            try {
                gateway.listHostWorkspaces(profileA.copy(baseUrl = "https://localhost:$portA"))
            } catch (e: Exception) {
                if (e is SSLException || e is HostConnectionSecurityException) {
                    wrongSanRejected = true
                }
            }
            assertTrue("Leaf cert without matching SAN hostname must be rejected", wrongSanRejected)

            // 8. Changed address with SAME CA + valid SAN succeeds
            VaultorRust.nativeHostStop(handleA)
            handleA = 0L
            val infoA2 = startTestHost(accessA, wsDirA)
            handleA = infoA2.getLong("handle")
            val urlA2 = "https://${infoA2.getString("address")}"
            val updated = gateway.updateHostAddress(profileA, urlA2, store)
            assertEquals(urlA2, updated.baseUrl)
            assertEquals(1, gateway.listHostWorkspaces(updated).size)

            // 9. Revoked grant rejected immediately via 401/403
            var revokedCallbackFired = false
            gateway.onAuthorizationRevoked = { _, _ -> revokedCallbackFired = true }
            val devicesArr = VaultorRust.unwrapOk(VaultorRust.nativeHostOwnerCommand(handleA, "devices")).getJSONArray("ok")
            val devId = devicesArr.getJSONObject(0).getString("id")
            VaultorRust.unwrapOk(VaultorRust.nativeHostOwnerCommand(handleA, "revoke $devId"))

            var revokedRejected = false
            try {
                gateway.listHostWorkspaces(updated)
            } catch (_: HostAuthorizationRevokedException) {
                revokedRejected = true
            }
            assertTrue("Revoked token must throw HostAuthorizationRevokedException", revokedRejected)
            assertTrue("Revocation callback must trigger", revokedCallbackFired)

            // 10. Plaintext v1 migration deletes unencrypted JSON after sealing
            storeDir.delete()
            val v1Arr = JSONArray().put(
                JSONObject()
                    .put("hostId", profileA.hostId)
                    .put("label", profileA.label)
                    .put("baseUrl", urlA2)
                    .put("caPem", profileA.caPem)
                    .put("fingerprint", profileA.fingerprint)
                    .put("token", profileA.token),
            )
            legacyPlain.writeText(v1Arr.toString())
            val migrated = store.list()
            assertEquals(1, migrated.size)
            assertFalse("Plaintext paired-hosts-v1.json must be removed after sealing", legacyPlain.exists())
            assertTrue("Sealed paired-hosts-v2.enc must exist after migration", storeDir.exists())

            Log.i("VaultorA0", "HOSTED-SECURITY PASS: probe, mismatch, mitm, san, qr, revoke, addrChange, keystore")
        } finally {
            if (handleA != 0L) VaultorRust.nativeHostStop(handleA)
            if (handleB != 0L) VaultorRust.nativeHostStop(handleB)
            storeDir.delete()
            legacyPlain.delete()
            sandbox.deleteRecursively()
        }
    }
}
