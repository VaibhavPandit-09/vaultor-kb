package com.vaultor.next.nativebridge

import com.vaultor.next.security.KeystoreSealedStore
import org.json.JSONObject
import java.io.File

object VaultorRust {
    init {
        System.loadLibrary("vaultor_android")
    }

    external fun nativeOpenWorkspace(rootPath: String): String
    external fun nativeCloseWorkspace(handle: Long)
    external fun nativeSyncedFixture(
        databasePath: String,
        workspaceId: String,
        requestJson: String,
        mockGithub: Boolean,
        transport: Any? = null,
    ): String
    external fun nativeGitHubAuthorizationFixture(
        databasePath: String,
        workspaceId: String,
        requestJson: String,
        vault: Any,
    ): String
    external fun nativeGitHubSetupAvailable(): Boolean
    external fun nativeGitHubSetup(lease: Long, request: String, database: String, client: Any, vault: Any): String
    external fun nativeGitHubSetupFixture(lease: Long, request: String, database: String, client: Any, vault: Any): String
    external fun nativeCloudProviderFixture(lease: Long, database: String, request: String): String
    external fun nativeGoogleDriveAvailable(): Boolean
    external fun nativeGoogleDrive(lease: Long, database: String, session: String, request: String, wire: Any?): String
    external fun nativeOneDriveBrowse(lease: Long, database: String, drive: String, root: String, request: String, wire: Any?): String
    external fun nativeWorkspaceRequest(handle: Long, requestJson: String): String

    external fun nativeImportManagedMedia(handle: Long, filename: String, data: ByteArray): String
    external fun nativeReadManagedMedia(handle: Long, resourceId: String): ByteArray?
    external fun nativePurgeTrashedResource(handle: Long, resourceId: String): String

    external fun nativeWritingCheck(inputJson: String): String
    external fun nativeWritingRules(mode: String, dialect: String): String
    external fun nativeWritingShutdown()

    external fun nativeHostStartSealed(
        accessDir: String,
        workspaceRoot: String,
        address: String,
        sealedCaKeyPem: String,
    ): String
    external fun nativeHostOwnerCommand(handle: Long, command: String): String
    external fun nativeHostStop(handle: Long)

    /**
     * Starts an isolated or production Vaultor host whose CA private key is sealed at rest
     * in Android Keystore (`ca-key-v2.enc`) and never stored as plaintext `ca-key.pem`.
     */
    fun startHostSealedWithKeystore(
        accessDir: File,
        workspaceRoot: String,
        bindAddress: String,
    ): JSONObject {
        accessDir.mkdirs()
        val caKeyStore = KeystoreSealedStore(File(accessDir, "ca-key-v2.enc"), "vaultor_next_host_ca_v1")
        val legacyPlainKey = File(accessDir, "ca-key.pem")
        val grantsEmpty = File(accessDir, "grants").listFiles()?.isEmpty() ?: true
        if (!caKeyStore.exists() && !legacyPlainKey.exists() && File(accessDir, "ca.pem").exists() && grantsEmpty) {
            File(accessDir, "ca.pem").delete()
            File(accessDir, "identity.json").delete()
            File(accessDir, "chain.pem").delete()
            File(accessDir, "server-key.pem").delete()
        }
        if (!caKeyStore.exists() && legacyPlainKey.exists()) {
            val pem = legacyPlainKey.readText()
            if (pem.isNotBlank()) {
                caKeyStore.writeText(pem)
            }
            legacyPlainKey.delete()
        }
        val existingKeyPem = caKeyStore.readText() ?: ""
        val raw = nativeHostStartSealed(accessDir.absolutePath, workspaceRoot, bindAddress, existingKeyPem)
        val ok = unwrapOk(raw).getJSONObject("ok")
        val generated = ok.optString("generatedCaKeyPem", "")
        if (generated.isNotBlank()) {
            caKeyStore.writeText(generated)
            ok.remove("generatedCaKeyPem")
        }
        return ok
    }

    fun unwrapOk(raw: String): JSONObject {
        val obj = JSONObject(raw)
        if (obj.has("error")) {
            error(obj.getString("error"))
        }
        return obj
    }
}
