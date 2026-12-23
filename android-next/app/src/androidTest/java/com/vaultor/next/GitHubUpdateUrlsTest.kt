package com.vaultor.next

import com.vaultor.next.update.TestUpdateUrls
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.net.URI

class GitHubUpdateUrlsTest {
    @Test
    fun onlyDedicatedFeedCanUseCanonicalAndroidReleaseAssets() {
        val feed = URI(TestUpdateUrls.GITHUB_MANIFEST)
        val loopback = URI("https://127.0.0.1:38443/manifest.json")
        val asset = TestUpdateUrls.apk(feed, "0.2.0", "vaultor-android-next.apk")

        assertEquals(
            "https://github.com/VaibhavPandit-09/vaultor-kb/releases/download/android-next-v0.2.0/vaultor-android-next.apk",
            asset.toString(),
        )
        assertTrue(TestUpdateUrls.isGitHubAsset(feed, asset))
        assertFalse(TestUpdateUrls.isGitHubAsset(loopback, asset))
        assertFalse(TestUpdateUrls.isGitHubAsset(feed, URI(asset.toString().replace("android-next-v", "v"))))
        assertFalse(TestUpdateUrls.isGitHubAsset(feed, URI("$asset?token=synthetic")))
        assertFalse(TestUpdateUrls.sameOrigin(feed, asset))
        assertEquals("https://127.0.0.1:38443/example.apk", TestUpdateUrls.apk(loopback, "fixture", "example.apk").toString())
        rejects { TestUpdateUrls.apk(feed, "latest", "example.apk") }
        rejects { TestUpdateUrls.apk(feed, "0.2.0", "../example.apk") }
    }

    @Test
    fun acceptsOnlyThePinnedRepositoryAssetCdn() {
        val good = "https://release-assets.githubusercontent.com/github-production-release-asset/1191589527/1234-abcd?opaque=value"
        assertEquals(good, TestUpdateUrls.gitHubRedirect(good).toString())
        for (bad in listOf(
            null, "/relative", good.replace("https:", "http:"),
            good.replace(".com/", ".com.example/"), good.replace(".com/", ".com:444/"),
            good.replace("1191589527", "1191589528"),
            good.replace("1234-abcd", "%2e%2e"), "$good#fragment",
            good.replace("://", "://user@"),
        )) {
            rejects { TestUpdateUrls.gitHubRedirect(bad) }
        }
    }

    private fun rejects(body: () -> Any) {
        assertTrue(runCatching(body).exceptionOrNull() is IllegalArgumentException)
    }
}
