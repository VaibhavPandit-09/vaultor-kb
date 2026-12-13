package com.vaultor.next

import com.vaultor.next.storage.parentFirstCollections
import org.json.JSONArray
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

class ArchiveCollectionsTest {
    @Test fun childrenCanPrecedeTheirParentsInTheArchive() {
        val rows = JSONArray("""[{"id":"C","parentId":"B"},{"id":"A","parentId":null},{"id":"B","parentId":"A"},{"id":"D"}]""")
        assertEquals(listOf("A", "D", "B", "C"), parentFirstCollections(rows).map { it.getString("id") })
    }

    @Test fun invalidForestsFailBeforeRestore() {
        for (wire in listOf("""[{"id":"A","parentId":"A"}]""", """[{"id":"A","parentId":"B"}]""",
            """[{"id":"A"},{"id":"A"}]""", """[{"id":"A","parentId":"B"},{"id":"B","parentId":"A"}]""")) {
            assertThrows(IllegalArgumentException::class.java) { parentFirstCollections(JSONArray(wire)) }
        }
    }
}
