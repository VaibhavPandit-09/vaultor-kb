package com.vaultor.next.synced

import androidx.annotation.Keep
import com.vaultor.next.security.KeystoreSealedStore
import java.io.File

/** Native GitHub grant storage. Separate workspace and App keys bind the account credentials and selected repository grant. */
@Keep
internal class GitHubGrantVault(private val directory: File) {
    private fun target(scope: String): File {
        require(scope.matches(Regex("[0-9a-f]{64}"))) { "Invalid grant scope." }
        return File(directory, "$scope.sealed")
    }

    private fun store(file: File) = KeystoreSealedStore(file, "vaultor_next_github_grants_v1")

    fun readGrant(scope: String): ByteArray? {
        val bytes = store(target(scope)).readBytes() ?: return null
        return try {
            val binding = scope.encodeToByteArray()
            check(bytes.size in (binding.size + 1)..(binding.size + MAX_GRANT_BYTES))
            check(binding.indices.all { bytes[it] == binding[it] })
            bytes.copyOfRange(binding.size, bytes.size)
        } finally {
            bytes.fill(0)
        }
    }

    fun replaceGrant(scope: String, data: ByteArray) {
        try {
            require(data.size in 1..MAX_GRANT_BYTES)
            // Including the scope in the authenticated plaintext also rejects file swaps.
            val bound = scope.encodeToByteArray() + data
            try {
                store(target(scope)).writeBytes(bound)
            } finally {
                bound.fill(0)
            }
        } finally {
            data.fill(0)
        }
    }

    fun removeGrant(scope: String) {
        val file = target(scope)
        store(file).clear()
        check(!file.exists() && !File("$file.bak").exists() && !File("$file.new").exists())
    }

    private companion object {
        const val MAX_GRANT_BYTES = 4096
    }
}
