package com.vaultor.next.storage

import java.io.File
import java.nio.file.Files
import java.nio.file.StandardCopyOption

/** Publish a completed staged directory into a freshly reserved workspace name. */
internal fun publishArchiveWorkspace(baseDir: File, safeBaseName: String, populate: (File) -> Unit): String {
    require(safeBaseName.isNotBlank() && File(safeBaseName).name == safeBaseName)
    check(baseDir.isDirectory || baseDir.mkdirs()) { "Unable to open workspace storage." }
    val staging = Files.createTempDirectory(requireNotNull(baseDir.absoluteFile.parentFile).toPath(), ".vaultor-restore-").toFile()
    try {
        populate(staging)
        var number = 1
        while (true) {
            val suffix = if (number == 1) " (Restored)" else " (Restored $number)"
            val name = safeBaseName + suffix
            val destination = File(baseDir, name)
            if (destination.mkdir()) {
                try {
                    Files.move(File(staging, "data").toPath(), destination.toPath(), StandardCopyOption.ATOMIC_MOVE)
                } catch (failure: Exception) {
                    // Only remove our empty reservation. Never recurse into the destination.
                    destination.delete()
                    throw failure
                }
                return name
            }
            check(destination.exists()) { "Unable to create a new restore destination." }
            number++
        }
    } finally {
        staging.deleteRecursively()
    }
}
