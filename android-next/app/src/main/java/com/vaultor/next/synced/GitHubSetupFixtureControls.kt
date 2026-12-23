package com.vaultor.next.synced

internal interface GitHubSetupFixtureControls {
    fun approveDevice()
    fun grantSelectedAccess()
    fun removeWriteAccess(enabled: Boolean)
    fun removeReviewHead(enabled: Boolean)
    fun operation(networkAvailable: () -> Boolean): GitHubSetupHttps
}
