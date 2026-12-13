package com.vaultor.next.security

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.AtomicFile
import java.io.File
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * Crash-safe AES-256-GCM envelope backed by Android Keystore (`AtomicFile`).
 * Format: [12-byte GCM IV][ciphertext + 128-bit authentication tag].
 */
class KeystoreSealedStore(
    private val targetFile: File,
    private val keyAlias: String = DEFAULT_KEY_ALIAS,
) {
    private val lock = Any()

    companion object {
        private const val ANDROID_KEYSTORE = "AndroidKeyStore"
        private const val TRANSFORMATION = "AES/GCM/NoPadding"
        private const val IV_LENGTH = 12
        private const val TAG_BITS = 128
        private const val MAX_BLOB_BYTES = 24 * 1024 * 1024
        const val DEFAULT_KEY_ALIAS = "vaultor_next_master_v1"
    }

    private fun getOrCreateKey(): SecretKey {
        val ks = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
        if (!ks.containsAlias(keyAlias)) {
            val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, ANDROID_KEYSTORE)
            generator.init(
                KeyGenParameterSpec.Builder(
                    keyAlias,
                    KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
                )
                    .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                    .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                    .setKeySize(256)
                    .build(),
            )
            generator.generateKey()
        }
        return ks.getKey(keyAlias, null) as SecretKey
    }

    fun exists(): Boolean = synchronized(lock) { targetFile.exists() }

    fun readBytes(): ByteArray? = synchronized(lock) {
        val atomic = AtomicFile(targetFile)
        if (!atomic.baseFile.exists()) return null
        val blob = atomic.readFully()
        require(blob.size in (IV_LENGTH + 16)..MAX_BLOB_BYTES) {
            "Sealed Keystore file is malformed (${blob.size} bytes)"
        }
        val iv = blob.copyOfRange(0, IV_LENGTH)
        val ciphertext = blob.copyOfRange(IV_LENGTH, blob.size)
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.DECRYPT_MODE, getOrCreateKey(), GCMParameterSpec(TAG_BITS, iv))
        cipher.doFinal(ciphertext)
    }

    fun readText(): String? = readBytes()?.toString(Charsets.UTF_8)

    fun writeBytes(plaintext: ByteArray) = synchronized(lock) {
        val parent = targetFile.parentFile
        if (parent != null && !parent.exists()) {
            check(parent.mkdirs()) { "Unable to create directory for sealed storage" }
        }
        val cipher = Cipher.getInstance(TRANSFORMATION).apply {
            init(Cipher.ENCRYPT_MODE, getOrCreateKey())
        }
        val encrypted = cipher.iv + cipher.doFinal(plaintext)
        val atomic = AtomicFile(targetFile)
        val out = atomic.startWrite()
        try {
            out.write(encrypted)
            out.flush()
            atomic.finishWrite(out)
        } catch (e: Exception) {
            atomic.failWrite(out)
            throw e
        }
    }

    fun writeText(plaintext: String) = writeBytes(plaintext.toByteArray(Charsets.UTF_8))

    fun clear() = synchronized(lock) {
        AtomicFile(targetFile).delete()
    }
}
