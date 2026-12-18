package com.vaultor.next.synced

internal interface GitHubSetupFixtureControls {
    fun grantSelectedAccess()
    fun removeWriteAccess(enabled: Boolean)
    fun removeReviewHead(enabled: Boolean)
    fun operation(networkAvailable: () -> Boolean): GitHubSetupHttps
}
