package com.vaultor.next.linked

import android.content.Context
import android.net.Uri
import android.provider.DocumentsContract
import androidx.documentfile.provider.DocumentFile
import java.io.File
import java.security.MessageDigest

data class SafDocumentInspection(
    val uri: String,
    val displayName: String,
    val mimeType: String,
    val sizeBytes: Long,
    val lastModified: Long,
    val flags: Int,
    val supportsWrite: Boolean,
    val supportsSafeExplicitSave: Boolean,
    val sha256: String,
    val refusalReason: String?,
)

/**
 * A0-S6 SAF safety probe: checks provider flags, reads bounded UTF-8 Markdown,
 * validates external revision (size + lastModified + SHA-256), and rejects unsafe writes.
 */
object SafProbe {
    const val MAX_LINKED_BYTES = 1024 * 1024

    fun inspect(context: Context, uri: Uri): SafDocumentInspection {
        val resolver = context.contentResolver
        var flags = 0
        var lastMod = 0L
        var size = 0L
        var mime = "text/markdown"
        var name = "untitled.md"
        val supportsWrite: Boolean
        val isVirtual: Boolean

        if (uri.scheme == "file") {
            val file = File(requireNotNull(uri.path) { "Missing file path for $uri" })
            val doc = DocumentFile.fromFile(file)
            name = file.name
            size = file.length()
            lastMod = file.lastModified()
            supportsWrite = file.canWrite() && doc.canWrite()
            isVirtual = false
        } else {
            val doc = DocumentFile.fromSingleUri(context, uri)
                ?: error("DocumentFile unavailable for $uri")
            mime = doc.type ?: "application/octet-stream"
            name = doc.name ?: name
            resolver.query(
                uri,
                arrayOf(
                    DocumentsContract.Document.COLUMN_DISPLAY_NAME,
                    DocumentsContract.Document.COLUMN_MIME_TYPE,
                    DocumentsContract.Document.COLUMN_SIZE,
                    DocumentsContract.Document.COLUMN_LAST_MODIFIED,
                    DocumentsContract.Document.COLUMN_FLAGS,
                ),
                null,
                null,
                null,
            )?.use { c ->
                if (c.moveToFirst()) {
                    name = c.getString(0) ?: name
                    mime = c.getString(1) ?: mime
                    size = c.getLong(2)
                    lastMod = c.getLong(3)
                    flags = c.getInt(4)
                }
            }
            supportsWrite = (flags and DocumentsContract.Document.FLAG_SUPPORTS_WRITE) != 0
            isVirtual = (flags and DocumentsContract.Document.FLAG_VIRTUAL_DOCUMENT) != 0
        }
        val bytes = resolver.openInputStream(uri)?.use { input ->
            val raw = input.readNBytes(MAX_LINKED_BYTES + 1)
            require(raw.size <= MAX_LINKED_BYTES) { "Linked Markdown exceeds 1 MiB limit" }
            raw
        } ?: error("Cannot open input stream for $uri")

        val digest = MessageDigest.getInstance("SHA-256")
            .digest(bytes)
            .joinToString("") { "%02x".format(it) }

        val safeWrite = supportsWrite && !isVirtual && uri.scheme in setOf("content", "file")
        val reason = when {
            isVirtual -> "Virtual provider document cannot be safely published in place."
            !supportsWrite -> "Provider reports read-only document (FLAG_SUPPORTS_WRITE absent)."
            else -> null
        }

        return SafDocumentInspection(
            uri = uri.toString(),
            displayName = name,
            mimeType = mime,
            sizeBytes = bytes.size.toLong().coerceAtLeast(size),
            lastModified = lastMod,
            flags = flags,
            supportsWrite = supportsWrite,
            supportsSafeExplicitSave = safeWrite,
            sha256 = digest,
            refusalReason = reason,
        )
    }

    fun writeChecked(
        context: Context,
        uri: Uri,
        expectedSha256: String,
        newBytes: ByteArray,
    ): SafDocumentInspection {
        require(newBytes.size <= MAX_LINKED_BYTES) { "Linked Markdown exceeds 1 MiB limit" }
        val before = inspect(context, uri)
        require(before.supportsSafeExplicitSave) {
            before.refusalReason ?: "Provider does not support safe write"
        }
        require(before.sha256 == expectedSha256) {
            "External file changed before Save (revision conflict)"
        }
        val mode = if (uri.scheme == "file") "wt" else "rwt"
        val out = context.contentResolver.openOutputStream(uri, mode)
            ?: error("ContentResolver refused output stream")
        out.use { stream ->
            stream.write(newBytes)
            stream.flush()
        }
        return inspect(context, uri)
    }
}
