package com.vaultor.next

import com.vaultor.next.storage.publishArchiveWorkspace
import java.io.File
import java.nio.file.Files
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class ArchiveDestinationTest {
    @get:Rule val temporary = TemporaryFolder()

    @Test fun reserveFreshNamesAndPreserveExistingContents() {
        val root = temporary.newFolder("workspaces")
        val first = File(root, "Trips (Restored)").apply { mkdir() }
        File(first, "original").writeText("protected")
        val names = (1..2).map { index ->
            publishArchiveWorkspace(root, "Trips") { stage ->
                val data = Files.createDirectory(File(stage, "data").toPath()).toFile()
                File(data, "note").writeText("copy $index")
            }
        }
        assertEquals(listOf("Trips (Restored 2)", "Trips (Restored 3)"), names)
        assertEquals("protected", File(first, "original").readText())
        assertEquals("copy 1", File(root, names.first() + "/note").readText())
    }

    @Test fun failedWriteLeavesNoPublishedWorkspaceOrStage() {
        val root = temporary.newFolder("workspaces")
        assertThrows(IllegalStateException::class.java) {
            publishArchiveWorkspace(root, "Trips") { stage ->
                File(stage, "data").mkdir()
                error("fixture write failed")
            }
        }
        assertEquals(emptyList<String>(), root.list()?.toList())
        assertEquals(listOf("workspaces"), temporary.root.list()?.toList())
    }
}
