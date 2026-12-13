package com.vaultor.next.legacy

import android.content.Context
import org.json.JSONObject
import java.io.File
import java.io.OutputStream
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream

data class LegacyInspection(
    val markerCompleted: Boolean,
    val legacyArtifactsPresent: Boolean,
    val foundItems: List<String>,
)

/**
 * Authorized one-time fresh-start guard for alpha.29 app-owned state.
 * Never touches `workspaces/` Next SQLite stores, `host-access/`, external/SAF originals,
 * or separately exported user backups.
 */
object LegacyResetManager {
    private val PROTECTED_DIRS = setOf("workspaces", "host-access", "profile-backups")
    private val LEGACY_MARKERS = listOf(
        "VaultorCompanions",
        "RKStorage",
        "ReactNativeAsyncStorage",
        "mmkv",
        "reader-presentation-v1",
        "vaultor_host_trust",
    )

    private fun markerFile(context: Context): File =
        File(context.noBackupFilesDir, "next_migration_v1.json")

    fun inspect(context: Context): LegacyInspection {
        val marker = markerFile(context)
        if (marker.exists()) {
            return LegacyInspection(markerCompleted = true, legacyArtifactsPresent = false, foundItems = emptyList())
        }
        val found = mutableListOf<String>()
        val prefsDir = File(context.dataDir, "shared_prefs")
        for (name in LEGACY_MARKERS) {
            if (File(context.filesDir, name).exists() || File(context.noBackupFilesDir, name).exists()) {
                found.add(name)
            }
            if (File(prefsDir, "$name.xml").exists()) {
                found.add("prefs:$name")
            }
            if (context.getDatabasePath("$name.db").exists() || context.getDatabasePath(name).exists()) {
                found.add("db:$name")
            }
        }
        return LegacyInspection(
            markerCompleted = false,
            legacyArtifactsPresent = found.isNotEmpty(),
            foundItems = found.distinct(),
        )
    }

    /** Export legacy app-owned artifacts (excluding Next workspaces) into a user-chosen SAF stream before wipe. */
    fun exportLegacySnapshot(context: Context, out: OutputStream) {
        ZipOutputStream(out).use { zip ->
            val manifest = JSONObject()
                .put("exportedAt", System.currentTimeMillis())
                .put("scope", "legacy-alpha29-app-owned")
                .toString(2)
            zip.putNextEntry(ZipEntry("manifest.json"))
            zip.write(manifest.toByteArray())
            zip.closeEntry()

            for (name in LEGACY_MARKERS) {
                val f = File(context.filesDir, name)
                if (f.exists()) addFileTree(zip, f, "files/$name")
                val pref = File(File(context.dataDir, "shared_prefs"), "$name.xml")
                if (pref.exists()) addFileTree(zip, pref, "shared_prefs/${pref.name}")
                val db = context.getDatabasePath(name)
                if (db.exists()) addFileTree(zip, db, "databases/${db.name}")
            }
        }
    }

    /** Consented one-time wipe of app-owned alpha.29 state; marks completion idempotently. */
    fun performConsentedFreshStart(context: Context): LegacyInspection {
        val prefsDir = File(context.dataDir, "shared_prefs")
        for (name in LEGACY_MARKERS) {
            File(context.filesDir, name).deleteRecursively()
            File(context.noBackupFilesDir, name).deleteRecursively()
            File(prefsDir, "$name.xml").delete()
            context.deleteDatabase(name)
            context.deleteDatabase("$name.db")
        }
        // Remove stale non-Next files directly in filesDir without touching Next directories
        context.filesDir.listFiles()?.forEach { entry ->
            if (entry.name !in PROTECTED_DIRS && !entry.name.startsWith("next_")) {
                entry.deleteRecursively()
            }
        }
        markCompleted(context, "fresh_start_completed")
        return inspect(context)
    }

    fun markCleanInstallIfNoLegacy(context: Context) {
        val inspection = inspect(context)
        if (!inspection.markerCompleted && !inspection.legacyArtifactsPresent) {
            markCompleted(context, "clean_install")
        }
    }

    private fun markCompleted(context: Context, outcome: String) {
        val payload = JSONObject()
            .put("version", 1)
            .put("outcome", outcome)
            .put("completedAt", System.currentTimeMillis())
            .toString()
        markerFile(context).writeText(payload)
    }

    private fun addFileTree(zip: ZipOutputStream, file: File, entryPath: String) {
        if (file.isDirectory) {
            file.listFiles()?.forEach { child ->
                addFileTree(zip, child, "$entryPath/${child.name}")
            }
        } else if (file.isFile && file.length() <= 16L * 1024L * 1024L) {
            zip.putNextEntry(ZipEntry(entryPath))
            file.inputStream().use { it.copyTo(zip) }
            zip.closeEntry()
        }
    }
}
