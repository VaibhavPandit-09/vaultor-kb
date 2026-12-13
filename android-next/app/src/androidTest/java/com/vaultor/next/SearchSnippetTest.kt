package com.vaultor.next

import com.vaultor.next.gateway.SearchSnippet
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class SearchSnippetTest {
    private fun decode(wire: String) = SearchSnippet.fromRow(JSONObject(wire))

    @Test fun repeatedTermsAfterEmojiKeepTheirUtf16Offsets() {
        val snippet = requireNotNull(decode("""{"searchSnippet":{"text":"😀 atomicity, atomicity.","highlights":[{"start":3,"end":12},{"start":14,"end":23}]}}"""))
        assertEquals("😀 atomicity, atomicity.", snippet.text)
        assertEquals(listOf(3..11, 14..22), snippet.matches)
        assertEquals(listOf("atomicity", "atomicity"), snippet.matches.map { snippet.text.substring(it) })
    }

    @Test fun absentAndMalformedPayloadsLeaveMetadataFallback() {
        for (wire in listOf("{}", """{"searchSnippet":null}""", """{"searchSnippet":"{}"}""",
            """{"searchSnippet":{"text":{}}}""", """{"searchSnippet":{"text":" "}}""")) {
            assertNull(decode(wire))
        }
    }

    @Test fun malformedOffsetsDoNotSplitEmojiOrDiscardReadableText() {
        val snippet = requireNotNull(decode("""{"searchSnippet":{"text":"😀 ok","highlights":[{"start":1,"end":2},{"start":-1,"end":5},{"start":"3","end":4},{"start":3,"end":30},{"start":5,"end":2},{"start":3,"end":5}]}}"""))
        assertEquals(listOf(3..4), snippet.matches)
        assertEquals("😀 ok", snippet.text)
    }
}
