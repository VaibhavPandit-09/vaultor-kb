package com.vaultor.next.update

import android.content.Context
import android.content.Intent
import android.content.pm.ApplicationInfo
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.content.FileProvider
import com.android.apksig.ApkVerifier
import com.vaultor.next.BuildConfig
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.io.File
import java.net.URI
import java.security.KeyStore
import java.security.MessageDigest
import java.security.cert.CertificateFactory
import java.util.Base64
import java.util.zip.ZipFile
import javax.net.ssl.HttpsURLConnection
import javax.net.ssl.SSLContext
import javax.net.ssl.TrustManagerFactory

internal data class TestUpdate(
    val versionCode: Long,
    val versionName: String,
    val size: Long,
    val sha256: String,
    val apk: URI,
)

internal class TestUpdates(private val context: Context) {
    private val manifest = URI(BuildConfig.TEST_UPDATE_MANIFEST)
    private val storage = File(context.cacheDir, "test-update")
    private val candidate = File(storage, "candidate.apk")
    private val flags = PackageManager.PackageInfoFlags.of(PackageManager.GET_SIGNING_CERTIFICATES.toLong())
    private val installed get() = context.packageManager.getPackageInfo(context.packageName, flags)
    private val installedSigner get() = installed.signingInfo?.apkContentsSigners?.singleOrNull()?.toByteArray()
        ?: error("The installed app must have exactly one signer.")
    private val fixtureSocketFactory by lazy {
        BuildConfig.TEST_UPDATE_FIXTURE_CA.takeIf(String::isNotEmpty)?.let { encoded ->
            check(manifest.host == "127.0.0.1")
            val certificate = CertificateFactory.getInstance("X.509")
                .generateCertificate(ByteArrayInputStream(Base64.getDecoder().decode(encoded)))
            val trust = KeyStore.getInstance(KeyStore.getDefaultType()).apply {
                load(null)
                setCertificateEntry("fixture", certificate)
            }
            val managers = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm()).apply { init(trust) }
            SSLContext.getInstance("TLS").apply { init(null, managers.trustManagers, null) }.socketFactory
        }
    }

    private fun <T> read(url: URI, block: (HttpsURLConnection) -> T): T {
        val githubAsset = TestUpdateUrls.isGitHubAsset(manifest, url)
        require(TestUpdateUrls.sameOrigin(manifest, url) || githubAsset) {
            "Update address is outside the configured test origin."
        }
        val connection = open(url)
        try {
            val response = connection.responseCode
            if (githubAsset && response in setOf(302, 303, 307, 308)) {
                val target = TestUpdateUrls.gitHubRedirect(connection.getHeaderField("Location"))
                val asset = open(target)
                try {
                    check(asset.responseCode == 200) { "GitHub did not return the requested release asset." }
                    return block(asset)
                } finally {
                    asset.disconnect()
                }
            }
            check(response == 200) { "The test update server did not return the requested file." }
            return block(connection)
        } finally {
            connection.disconnect()
        }
    }

    private fun open(url: URI): HttpsURLConnection =
        (url.toURL().openConnection() as HttpsURLConnection).apply {
            fixtureSocketFactory?.let { sslSocketFactory = it }
            instanceFollowRedirects = false
            connectTimeout = 10_000
            readTimeout = 20_000
        }

    fun discover(): TestUpdate {
        check(BuildConfig.TEST_UPDATE_MANIFEST.isNotBlank()) { "A test update channel has not been configured." }
        val info = read(manifest) { connection ->
            val bytes = connection.inputStream.use { it.readNBytes(16_385) }
            require(bytes.size <= 16_384) { "Update metadata is too large." }
            JSONObject(bytes.toString(Charsets.UTF_8))
        }
        require(info.getString("applicationId") == context.packageName) { "Update package differs from this app." }
        require(info.getString("signerSha256") == digest(installedSigner)) { "Update signer differs from this app." }
        val code = info.getLong("versionCode")
        check(code > installed.longVersionCode) { "No newer test build is available." }
        require(info.getInt("minimumApi") <= Build.VERSION.SDK_INT && info.getString("abi") in Build.SUPPORTED_ABIS) {
            "This test build does not support this device."
        }
        val apk = info.getString("apk")
        require(apk.matches(Regex("[A-Za-z0-9][A-Za-z0-9._-]{0,119}\\.apk"))) { "Invalid update filename." }
        val hash = info.getString("sha256")
        val size = info.getLong("size")
        require(hash.matches(Regex("[0-9a-f]{64}")) && size in 1..MAX_BYTES) { "Invalid update metadata." }
        val version = info.getString("versionName")
        return TestUpdate(code, version, size, hash, TestUpdateUrls.apk(manifest, version, apk))
    }

    fun download(update: TestUpdate) {
        check(storage.isDirectory || storage.mkdirs()) { "Update storage is unavailable." }
        check(storage.usableSpace >= update.size + 16L * 1024 * 1024) { "Free up space to download the test update." }
        val partial = File.createTempFile("update-", ".part", storage)
        try {
            read(update.apk) { connection ->
                connection.inputStream.use { input ->
                    partial.outputStream().use { output ->
                        val buffer = ByteArray(64 * 1024)
                        var remaining = update.size
                        while (remaining > 0) {
                            val count = input.read(buffer, 0, minOf(remaining, buffer.size.toLong()).toInt())
                            check(count >= 0) { "The APK download was incomplete." }
                            output.write(buffer, 0, count)
                            remaining -= count
                        }
                        check(input.read() == -1) { "The APK exceeded its advertised size." }
                    }
                }
            }
            verify(partial, update)
            check(partial.renameTo(candidate)) { "The verified update could not be staged." }
        } finally {
            partial.delete()
        }
    }

    fun installerIntent(update: TestUpdate): Intent {
        verify(candidate, update)
        return Intent(Intent.ACTION_VIEW)
            .setDataAndType(FileProvider.getUriForFile(context, "${context.packageName}.test-updates", candidate),
                "application/vnd.android.package-archive")
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    }

    fun permissionIntent() = Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${context.packageName}"))

    private fun verify(apk: File, update: TestUpdate) {
        check(apk.isFile && apk.length() == update.size && digest(apk) == update.sha256) {
            "The APK does not match the update checksum."
        }
        val verified = ApkVerifier.Builder(apk)
            .setMinCheckedPlatformVersion(Build.VERSION.SDK_INT)
            .setMaxCheckedPlatformVersion(Build.VERSION.SDK_INT)
            .build().verify()
        require(verified.isVerified && verified.signerCertificates.singleOrNull()?.encoded?.contentEquals(installedSigner) == true) {
            "The APK signature does not match this app."
        }
        val info = context.packageManager.getPackageArchiveInfo(apk.path, flags) ?: error("The APK could not be read.")
        val app = info.applicationInfo ?: error("The APK has no application details.")
        require(info.packageName == context.packageName && info.longVersionCode == update.versionCode &&
            info.versionName == update.versionName && info.longVersionCode > installed.longVersionCode &&
            app.minSdkVersion <= Build.VERSION.SDK_INT && app.flags and ApplicationInfo.FLAG_DEBUGGABLE == 0) {
            "The APK is not a compatible newer test build."
        }
        ZipFile(apk).use { entries ->
            require(entries.entries().asSequence().any { entry ->
                entry.name.endsWith("/libvaultor_android.so") &&
                    Build.SUPPORTED_ABIS.any { abi -> entry.name == "lib/$abi/libvaultor_android.so" }
            }) { "The APK has no Vaultor library for this device." }
        }
    }

    private fun digest(bytes: ByteArray) = hex(MessageDigest.getInstance("SHA-256").digest(bytes))

    private fun digest(file: File): String {
        val digest = MessageDigest.getInstance("SHA-256")
        file.inputStream().use { input ->
            val buffer = ByteArray(64 * 1024)
            while (true) {
                val count = input.read(buffer)
                if (count < 0) break
                digest.update(buffer, 0, count)
            }
        }
        return hex(digest.digest())
    }

    private fun hex(bytes: ByteArray) = bytes.joinToString("") { "%02x".format(it) }

    private companion object {
        const val MAX_BYTES = 256L * 1024 * 1024
    }
}
