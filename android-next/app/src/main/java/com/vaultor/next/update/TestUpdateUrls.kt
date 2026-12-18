package com.vaultor.next.update

import java.net.URI

internal object TestUpdateUrls {
    const val GITHUB_MANIFEST =
        "https://raw.githubusercontent.com/VaibhavPandit-09/vaultor-kb/refs/heads/release/android-next/android-update.json"
    private const val releasePath = "/VaibhavPandit-09/vaultor-kb/releases/download"
    private val versionPattern = Regex("(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)")
    private val apkPattern = Regex("[A-Za-z0-9][A-Za-z0-9._-]{0,119}\\.apk")
    private val releaseAssetPath =
        Regex("$releasePath/android-next-v[0-9]+\\.[0-9]+\\.[0-9]+/[A-Za-z0-9][A-Za-z0-9._-]{0,119}\\.apk")
    // GitHub repository ID for VaibhavPandit-09/vaultor-kb.
    private val cdnAssetPath = Regex("/github-production-release-asset/1191589527/[a-f0-9-]+")

    private fun safeHttps(url: URI) =
        url.scheme == "https" && url.userInfo == null && url.rawFragment == null && url.host != null

    fun sameOrigin(manifest: URI, url: URI) =
        safeHttps(url) && url.host.equals(manifest.host, ignoreCase = true) && url.port == manifest.port

    fun apk(manifest: URI, version: String, filename: String): URI {
        require(apkPattern.matches(filename)) { "Invalid update filename." }
        if (manifest.toString() != GITHUB_MANIFEST) return manifest.resolve(filename)
        require(versionPattern.matches(version)) { "Invalid Android release version." }
        return URI("https://github.com$releasePath/android-next-v$version/$filename")
    }

    fun isGitHubAsset(manifest: URI, url: URI) =
        manifest.toString() == GITHUB_MANIFEST &&
            safeHttps(url) && url.host == "github.com" && url.port == -1 &&
            url.rawQuery == null && releaseAssetPath.matches(url.rawPath)

    fun gitHubRedirect(location: String?): URI {
        val target = location?.let { runCatching { URI(it) }.getOrNull() }
        require(target != null && safeHttps(target) &&
            target.host == "release-assets.githubusercontent.com" && target.port == -1 &&
            cdnAssetPath.matches(target.rawPath)) {
            "GitHub returned an untrusted release asset redirect."
        }
        return target
    }
}
