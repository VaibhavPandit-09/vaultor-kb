package com.vaultor.next.legacy

import android.content.Context
import android.util.AtomicFile
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.io.OutputStream
import java.nio.file.Files
import java.security.KeyStore
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream

enum class LegacyRoot {
    FILES_DIR,
    NO_BACKUP_DIR,
    SHARED_PREFS,
    DATABASES,
    KEYSTORE_ALIAS,
}

data class LegacyArtifactSpec(
    val root: LegacyRoot,
    val name: String,
    val exportable: Boolean,
    val zipPrefix: String,
    val note: String,
)

data class LegacyExportSummary(
    val exportedEntries: List<String>,
    val excludedSensitiveItems: List<String>,
)

data class LegacyInspection(
    val markerCompleted: Boolean,
    val legacyArtifactsPresent: Boolean,
    val foundItems: List<String>,
    val sensitiveItems: List<String> = emptyList(),
    val failedDeletions: List<String> = emptyList(),
)

/**
 * Authorized one-time fresh-start guard for alpha.29 app-owned state.
 *
 * Uses an explicit, audited deletion allowlist (never wildcard `filesDir` cleanup),
 * excludes legacy credentials / Keystore aliases / encrypted auth blobs from recovery ZIP exports,
 * preserves `workspaces/`, `host-access/`, Next Keystore/host stores, external SAF originals,
 * and writes completion markers crash-safely with `AtomicFile`.
 */
object LegacyResetManager {
    private const val MAX_EXPORT_FILE_BYTES = 16L * 1024L * 1024L
    private const val MAX_MARKER_BYTES = 64 * 1024

    /** Explicit alpha.29 app-owned storage inventory verified from legacy Kotlin modules. */
    val ALLOWLIST: List<LegacyArtifactSpec> = listOf(
        // Non-secret legacy reader & companion data (safe to export in user-selected SAF ZIP)
        LegacyArtifactSpec(LegacyRoot.NO_BACKUP_DIR, "companions-v1", true, "no_backup/companions-v1", "Legacy reading cache"),
        LegacyArtifactSpec(LegacyRoot.NO_BACKUP_DIR, "exports-v1", true, "no_backup/exports-v1", "Legacy staged exports"),
        LegacyArtifactSpec(LegacyRoot.NO_BACKUP_DIR, "media-inputs", true, "no_backup/media-inputs", "Legacy cached reader media"),
        LegacyArtifactSpec(LegacyRoot.FILES_DIR, "VaultorCompanions", true, "files/VaultorCompanions", "Legacy companion folder"),
        LegacyArtifactSpec(LegacyRoot.FILES_DIR, "ReactNativeAsyncStorage", true, "files/ReactNativeAsyncStorage", "Legacy AsyncStorage folder"),
        LegacyArtifactSpec(LegacyRoot.SHARED_PREFS, "reader-presentation-v1.xml", true, "shared_prefs/reader-presentation-v1.xml", "Reader typography preferences"),
        LegacyArtifactSpec(LegacyRoot.SHARED_PREFS, "companion-policy-v1.xml", true, "shared_prefs/companion-policy-v1.xml", "Companion presentation policy"),
        LegacyArtifactSpec(LegacyRoot.SHARED_PREFS, "export-handoff-v1.xml", true, "shared_prefs/export-handoff-v1.xml", "Legacy export handoff marker"),
        LegacyArtifactSpec(LegacyRoot.SHARED_PREFS, "collected-import-policy-v1.xml", true, "shared_prefs/collected-import-policy-v1.xml", "Legacy import policy"),
        LegacyArtifactSpec(LegacyRoot.SHARED_PREFS, "RKStorage.xml", true, "shared_prefs/RKStorage.xml", "React Native storage prefs"),
        LegacyArtifactSpec(LegacyRoot.SHARED_PREFS, "VaultorCompanions.xml", true, "shared_prefs/VaultorCompanions.xml", "Companion preferences"),
        LegacyArtifactSpec(LegacyRoot.DATABASES, "RKStorage", true, "databases/RKStorage", "React Native AsyncStorage DB"),
        LegacyArtifactSpec(LegacyRoot.DATABASES, "RKStorage-journal", true, "databases/RKStorage-journal", "AsyncStorage DB journal"),
        LegacyArtifactSpec(LegacyRoot.DATABASES, "RKStorage-wal", true, "databases/RKStorage-wal", "AsyncStorage DB WAL"),
        LegacyArtifactSpec(LegacyRoot.DATABASES, "RKStorage-shm", true, "databases/RKStorage-shm", "AsyncStorage DB SHM"),
        // Sensitive / opaque / credential-bearing legacy stores: wiped on consent, NEVER exported
        LegacyArtifactSpec(LegacyRoot.NO_BACKUP_DIR, "vaultor-state.bin", false, "no_backup/vaultor-state.bin", "Encrypted host credentials & bearer tokens"),
        LegacyArtifactSpec(LegacyRoot.NO_BACKUP_DIR, "vaultor-reviews.bin", false, "no_backup/vaultor-reviews.bin", "Keystore-bound legacy review cache"),
        LegacyArtifactSpec(LegacyRoot.NO_BACKUP_DIR, "collected-imports-v1", false, "no_backup/collected-imports-v1", "Keystore-bound legacy collected imports"),
        LegacyArtifactSpec(LegacyRoot.NO_BACKUP_DIR, "updates-v1", false, "no_backup/updates-v1", "Stale legacy update staging"),
        LegacyArtifactSpec(LegacyRoot.FILES_DIR, "mmkv", false, "files/mmkv", "Legacy MMKV store"),
        LegacyArtifactSpec(LegacyRoot.KEYSTORE_ALIAS, "vaultor-local-v1", false, "keystore/vaultor-local-v1", "Legacy Android Keystore master key"),
        LegacyArtifactSpec(LegacyRoot.KEYSTORE_ALIAS, "vaultor-collected-imports-v1", false, "keystore/vaultor-collected-imports-v1", "Legacy Keystore import key"),
    )

    private val SENSITIVE_PATH_PATTERNS = listOf(
        "credential",
        "token",
        "private",
        "secret",
        "ca-key",
        "vaultor-state.bin",
        ".pem",
        ".key",
    )

    private fun markerAtomicFile(context: Context): AtomicFile =
        AtomicFile(File(context.noBackupFilesDir, "next_migration_v1.json"))

    private fun resolveTarget(context: Context, spec: LegacyArtifactSpec): File? = when (spec.root) {
        LegacyRoot.FILES_DIR -> File(context.filesDir, spec.name)
        LegacyRoot.NO_BACKUP_DIR -> File(context.noBackupFilesDir, spec.name)
        LegacyRoot.SHARED_PREFS -> File(File(context.dataDir, "shared_prefs"), spec.name)
        LegacyRoot.DATABASES -> context.getDatabasePath(spec.name)
        LegacyRoot.KEYSTORE_ALIAS -> null
    }

    private fun isKeystoreAliasPresent(alias: String): Boolean = runCatching {
        val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        ks.containsAlias(alias)
    }.getOrDefault(false)

    private fun deleteKeystoreAlias(alias: String): Boolean = runCatching {
        val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        if (ks.containsAlias(alias)) {
            ks.deleteEntry(alias)
        }
        !ks.containsAlias(alias)
    }.getOrDefault(false)

    private fun isMarkerValid(context: Context): Boolean {
        val atomic = markerAtomicFile(context)
        if (!atomic.baseFile.exists()) return false
        return runCatching {
            val bytes = atomic.readFully()
            if (bytes.size > MAX_MARKER_BYTES) return false
            val obj = JSONObject(String(bytes, Charsets.UTF_8))
            obj.optInt("version", 0) >= 1 && obj.optString("outcome").isNotBlank()
        }.getOrDefault(false)
    }

    fun inspect(context: Context): LegacyInspection {
        if (isMarkerValid(context)) {
            return LegacyInspection(markerCompleted = true, legacyArtifactsPresent = false, foundItems = emptyList())
        }
        val found = mutableListOf<String>()
        val sensitive = mutableListOf<String>()
        for (spec in ALLOWLIST) {
            val exists = when (spec.root) {
                LegacyRoot.KEYSTORE_ALIAS -> isKeystoreAliasPresent(spec.name)
                else -> resolveTarget(context, spec)?.exists() == true
            }
            if (exists) {
                found.add(spec.zipPrefix)
                if (!spec.exportable) {
                    sensitive.add(spec.zipPrefix)
                }
            }
        }
        return LegacyInspection(
            markerCompleted = false,
            legacyArtifactsPresent = found.isNotEmpty(),
            foundItems = found.distinct(),
            sensitiveItems = sensitive.distinct(),
        )
    }

    /**
     * Export non-sensitive legacy artifacts into a user-chosen SAF stream before wiping.
     * Excludes credentials, private keys, Keystore aliases, and encrypted state blobs.
     * Throws [IOException] on any stream or file read failure so callers never show false success.
     */
    @Throws(IOException::class)
    fun exportLegacySnapshot(context: Context, out: OutputStream): LegacyExportSummary {
        val exported = mutableListOf<String>()
        val excluded = mutableListOf<String>()

        ZipOutputStream(out).use { zip ->
            for (spec in ALLOWLIST) {
                if (!spec.exportable) {
                    val exists = when (spec.root) {
                        LegacyRoot.KEYSTORE_ALIAS -> isKeystoreAliasPresent(spec.name)
                        else -> resolveTarget(context, spec)?.exists() == true
                    }
                    if (exists) excluded.add("${spec.zipPrefix} (${spec.note})")
                    continue
                }
                val file = resolveTarget(context, spec) ?: continue
                if (!file.exists()) continue
                addFileTree(file, spec.zipPrefix, zip, exported, excluded)
            }

            val manifest = JSONObject()
                .put("version", 2)
                .put("exportedAt", System.currentTimeMillis())
                .put("scope", "legacy-alpha29-non-secret-allowlist")
                .put("exportedEntries", JSONArray(exported))
                .put("excludedSensitiveItems", JSONArray(excluded))
                .toString(2)
            zip.putNextEntry(ZipEntry("manifest.json"))
            zip.write(manifest.toByteArray(Charsets.UTF_8))
            zip.closeEntry()
            zip.finish()
        }
        return LegacyExportSummary(exportedEntries = exported, excludedSensitiveItems = excluded)
    }

    /**
     * Consented one-time wipe of allowlisted alpha.29 app-owned artifacts.
     * Checks every deletion result; refuses to write completion marker if any target remains present.
     */
    fun performConsentedFreshStart(context: Context): LegacyInspection {
        val deleted = mutableListOf<String>()
        val excluded = mutableListOf<String>()
        val failed = mutableListOf<String>()

        for (spec in ALLOWLIST) {
            if (!spec.exportable) {
                excluded.add(spec.zipPrefix)
            }
            when (spec.root) {
                LegacyRoot.KEYSTORE_ALIAS -> {
                    if (isKeystoreAliasPresent(spec.name)) {
                        if (deleteKeystoreAlias(spec.name)) deleted.add(spec.zipPrefix) else failed.add(spec.zipPrefix)
                    }
                }
                LegacyRoot.DATABASES -> {
                    val dbFile = resolveTarget(context, spec)
                    if (dbFile != null && dbFile.exists()) {
                        val removed = if (spec.name == "RKStorage") {
                            context.deleteDatabase("RKStorage") || dbFile.delete()
                        } else {
                            dbFile.delete()
                        }
                        if (removed && !dbFile.exists()) deleted.add(spec.zipPrefix) else failed.add(spec.zipPrefix)
                    }
                }
                else -> {
                    val target = resolveTarget(context, spec)
                    if (target != null && target.exists()) {
                        val ok = target.deleteRecursively() && !target.exists()
                        if (ok) deleted.add(spec.zipPrefix) else failed.add(spec.zipPrefix)
                    }
                }
            }
        }

        if (failed.isEmpty()) {
            markCompleted(context, "fresh_start_completed", deleted, excluded)
        }
        val post = inspect(context)
        return post.copy(failedDeletions = failed)
    }

    fun markCleanInstallIfNoLegacy(context: Context) {
        val inspection = inspect(context)
        if (!inspection.markerCompleted && !inspection.legacyArtifactsPresent) {
            markCompleted(context, "clean_install", emptyList(), emptyList())
        }
    }

    private fun markCompleted(
        context: Context,
        outcome: String,
        deleted: List<String>,
        excludedSensitive: List<String>,
    ) {
        val parent = markerAtomicFile(context).baseFile.parentFile
        if (parent != null && !parent.exists()) {
            check(parent.mkdirs()) { "Unable to initialize Next marker directory" }
        }
        val payload = JSONObject()
            .put("version", 1)
            .put("outcome", outcome)
            .put("completedAt", System.currentTimeMillis())
            .put("deletedAllowlistCount", deleted.size)
            .put("excludedSensitiveCount", excludedSensitive.size)
            .toString()
            .toByteArray(Charsets.UTF_8)

        val atomic = markerAtomicFile(context)
        val stream = atomic.startWrite()
        try {
            stream.write(payload)
            stream.flush()
            atomic.finishWrite(stream)
        } catch (e: Exception) {
            atomic.failWrite(stream)
            throw e
        }
    }

    private fun isSensitiveFilename(name: String): Boolean {
        val lower = name.lowercase()
        return SENSITIVE_PATH_PATTERNS.any { lower.contains(it) }
    }

    private fun addFileTree(
        file: File,
        entryPath: String,
        zip: ZipOutputStream,
        exported: MutableList<String>,
        excluded: MutableList<String>,
    ) {
        if (runCatching { Files.isSymbolicLink(file.toPath()) }.getOrDefault(false)) {
            excluded.add("$entryPath (symlink skipped)")
            return
        }
        if (isSensitiveFilename(file.name)) {
            excluded.add("$entryPath (sensitive filename)")
            return
        }
        if (file.isDirectory) {
            val children = file.listFiles() ?: throw IOException("Unreadable directory during legacy export: $entryPath")
            for (child in children) {
                addFileTree(child, "$entryPath/${child.name}", zip, exported, excluded)
            }
        } else if (file.isFile) {
            if (file.length() > MAX_EXPORT_FILE_BYTES) {
                excluded.add("$entryPath (exceeds ${MAX_EXPORT_FILE_BYTES / (1024 * 1024)} MiB export cap)")
                return
            }
            zip.putNextEntry(ZipEntry(entryPath))
            file.inputStream().use { it.copyTo(zip) }
            zip.closeEntry()
            exported.add(entryPath)
        }
    }
}
