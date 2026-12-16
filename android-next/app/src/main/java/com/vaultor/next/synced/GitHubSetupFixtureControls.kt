package com.vaultor.next.synced

internal interface GitHubSetupFixtureControls {
    fun removeWriteAccess(enabled: Boolean)
    fun removeReviewHead(enabled: Boolean)
    fun operation(networkAvailable: () -> Boolean): GitHubSetupHttps
}
