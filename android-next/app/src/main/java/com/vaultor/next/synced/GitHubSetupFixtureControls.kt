package com.vaultor.next.synced

internal interface GitHubSetupFixtureControls {
    fun useWrongRepository(enabled: Boolean)
    fun removeReviewHead(enabled: Boolean)
    fun operation(networkAvailable: () -> Boolean): GitHubSetupHttps
}
