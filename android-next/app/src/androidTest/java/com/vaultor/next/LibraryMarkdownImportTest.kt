package com.vaultor.next

import android.app.Activity
import android.app.Instrumentation
import android.content.Intent
import android.content.IntentFilter
import androidx.compose.ui.test.junit4.createEmptyComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.core.content.FileProvider
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.vaultor.next.ui.MainActivity
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File

@RunWith(AndroidJUnit4::class)
class LibraryMarkdownImportTest {
    @get:Rule val compose = createEmptyComposeRule()

    @Test
    fun libraryImportLaunchesDocumentPickerAndUsesItsResult() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val context = instrumentation.targetContext
        val fixture = File.createTempFile(
            "library-import-", ".md", File(context.cacheDir, "test-update").apply { mkdirs() },
        )
        val title = "Disposable Library Import"
        try {
            fixture.writeText("# $title\n\nOnly import after choosing this document.\n")
            val uri = FileProvider.getUriForFile(context, "${context.packageName}.test-updates", fixture)
            val filter = IntentFilter(Intent.ACTION_OPEN_DOCUMENT).apply { addDataType("*/*") }
            fun launchImport(result: Instrumentation.ActivityResult) {
                val monitor = instrumentation.addMonitor(filter, result, true)
                try {
                    compose.onNodeWithContentDescription("Library options").performClick()
                    compose.onNodeWithText("Import Markdown").performClick()
                    compose.waitUntil(10_000) { monitor.hits == 1 }
                } finally {
                    instrumentation.removeMonitor(monitor)
                }
            }

            ActivityScenario.launch(MainActivity::class.java).use {
                compose.waitUntil(10_000) {
                    compose.onAllNodesWithText("Library").fetchSemanticsNodes().isNotEmpty()
                }
                launchImport(Instrumentation.ActivityResult(Activity.RESULT_CANCELED, null))
                compose.onNodeWithContentDescription("Library options").assertExists()
                compose.onNodeWithText("Import, export & backups").assertDoesNotExist()
                compose.onNodeWithText(title).assertDoesNotExist()

                launchImport(Instrumentation.ActivityResult(Activity.RESULT_OK, Intent().setData(uri)))
                compose.waitUntil(10_000) {
                    compose.onAllNodesWithText(title).fetchSemanticsNodes().isNotEmpty()
                }
                assertEquals(1, compose.onAllNodesWithText(title).fetchSemanticsNodes().size)
                compose.onNodeWithContentDescription("Library options").assertExists()
                compose.onNodeWithText("Imported \"$title\".").assertExists()
            }
        } finally {
            fixture.delete()
        }
    }
}
