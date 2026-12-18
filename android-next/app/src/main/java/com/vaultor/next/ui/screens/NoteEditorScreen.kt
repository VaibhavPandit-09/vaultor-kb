package com.vaultor.next.ui.screens

import android.annotation.SuppressLint
import android.provider.OpenableColumns
import android.view.View
import android.webkit.WebView
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.filled.FormatListBulleted
import androidx.compose.material.icons.automirrored.filled.Redo
import androidx.compose.material.icons.automirrored.filled.Undo
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.ArrowDropDown
import androidx.compose.material.icons.filled.CheckBox
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Code
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.Edit
import androidx.compose.material.icons.filled.FormatBold
import androidx.compose.material.icons.filled.FormatClear
import androidx.compose.material.icons.filled.FormatItalic
import androidx.compose.material.icons.filled.FormatListNumbered
import androidx.compose.material.icons.filled.FormatQuote
import androidx.compose.material.icons.filled.FormatStrikethrough
import androidx.compose.material.icons.filled.FormatUnderlined
import androidx.compose.material.icons.filled.Image
import androidx.compose.material.icons.filled.Info
import androidx.compose.material.icons.filled.Link
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material.icons.filled.Spellcheck
import androidx.compose.material.icons.filled.Star
import androidx.compose.material.icons.filled.TableChart
import androidx.compose.material.icons.filled.Tune
import androidx.compose.material.icons.filled.Visibility
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Checkbox
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.ListItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SuggestionChip
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import com.vaultor.next.editor.EditorBridgeListener
import com.vaultor.next.editor.EditorSaveCoordinator
import com.vaultor.next.editor.EditorSelectionState
import com.vaultor.next.editor.EditorWebViewPool
import com.vaultor.next.gateway.CollectionSummary
import com.vaultor.next.gateway.MediaAttachment
import com.vaultor.next.gateway.NoteSummary
import com.vaultor.next.gateway.OpenNoteState
import com.vaultor.next.gateway.SaveOutcome
import com.vaultor.next.gateway.TagSummary
import com.vaultor.next.gateway.WritingDataSnapshot
import com.vaultor.next.haptics.VaultorNextHaptics
import com.vaultor.next.ui.components.StatusTone
import com.vaultor.next.ui.components.VaultorColorPaletteGrid
import com.vaultor.next.ui.components.VaultorSearchBar
import com.vaultor.next.ui.components.VaultorSheet
import com.vaultor.next.ui.components.VaultorStatusBadge
import com.vaultor.next.ui.components.highlightSwatchColor
import com.vaultor.next.ui.components.textSwatchColor
import com.vaultor.next.ui.theme.LocalVaultorColors
import com.vaultor.next.ui.theme.ThemeMode
import com.vaultor.next.ui.theme.VaultorTokens
import com.vaultor.next.writing.VaultorWritingClient
import com.vaultor.next.writing.WritingLint
import com.vaultor.next.writing.WritingSuggestion
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject

private data class SlashOption(val label: String, val cmd: String, val arg: String? = null)

private val SLASH_OPTIONS = listOf(
    SlashOption("Heading 1", "heading", "1"),
    SlashOption("Heading 2", "heading", "2"),
    SlashOption("Heading 3", "heading", "3"),
    SlashOption("Bullet List", "bulletList", null),
    SlashOption("Numbered List", "orderedList", null),
    SlashOption("Task List", "taskList", null),
    SlashOption("Quote", "blockquote", null),
    SlashOption("Code Block", "codeBlock", null),
    SlashOption("Table", "insertTable", null),
    SlashOption("Divider", "horizontalRule", null),
)

private val COMMON_SYMBOLS = listOf("→", "⇒", "←", "≤", "≥", "≠", "—", "…", "•", "✓", "§", "°")

private enum class FormatPanelTab(val label: String) {
    Text("Text"),
    Blocks("Blocks"),
    Insert("Insert"),
    Table("Table"),
}

@SuppressLint("SetJavaScriptEnabled")
@Composable
fun NoteEditorScreen(
    note: OpenNoteState,
    workspaceId: String,
    workspaceName: String,
    isHostedWorkspace: Boolean,
    theme: ThemeMode,
    pool: EditorWebViewPool,
    appScope: CoroutineScope,
    collections: List<CollectionSummary>,
    tags: List<TagSummary>,
    libraryNotes: List<NoteSummary>,
    haptics: VaultorNextHaptics,
    originLabel: String? = null,
    initialHighlightColor: String = "yellow",
    initialTextColor: String = "blue",
    writingLiveDefault: Boolean = false,
    writingModePref: String = "essential",
    writingDialectPref: String = "american",
    onPersistPreferencesColors: (hl: String, tc: String) -> Unit = { _, _ -> },
    onBack: () -> Unit,
    onSave: suspend (noteId: String, rev: Long, token: String, seq: Long, opId: String, title: String, content: JSONObject) -> SaveOutcome,
    onSavedSuccess: (revision: Long, title: String) -> Unit = { _, _ -> },
    onOpenLinkedNote: (String) -> Unit,
    onTogglePin: (OpenNoteState) -> Unit,
    onToggleMembership: (OpenNoteState, String, Boolean) -> Unit,
    onToggleTag: (OpenNoteState, String, Boolean) -> Unit,
    onMoveToTrash: (OpenNoteState) -> Unit,
    onSaveCopy: suspend (String, JSONObject) -> Unit,
    onExportMarkdown: (OpenNoteState) -> Unit = {},
    onImportImage: suspend (String, ByteArray) -> MediaAttachment? = { _, _ -> null },
    onReadMedia: suspend (String) -> Pair<ByteArray, String>? = { null },
    onLoadWritingData: suspend (String) -> WritingDataSnapshot = { WritingDataSnapshot() },
    onAddDictionaryWord: suspend (String) -> Unit = {},
    onIgnoreLintHash: suspend (String, String) -> Unit = { _, _ -> },
    onOpenFullHighlightsForNote: (String) -> Unit = {},
    onOpenConflictReview: () -> Unit = {},
    initialHighlightId: String? = null,
    initialBlockPath: String? = null,
    initialOccurrenceIdx: Int = 0,
    showBackButton: Boolean = true,
    syncedActions: (@Composable (canSync: Boolean) -> Unit)? = null,
) {
    val c = LocalVaultorColors.current
    val context = LocalContext.current
    val view: View = LocalView.current
    val uiScope = rememberCoroutineScope()

    val coordinator = remember(workspaceId, note.id) {
        EditorSaveCoordinator(
            workspaceId = workspaceId,
            isHostedWorkspace = isHostedWorkspace,
            noteId = note.id,
            initialRevision = note.revision,
            initialTitle = note.title,
            initialContent = note.content,
            initialStatus = note.saveStatus,
            appScope = appScope,
            onPersist = onSave,
            onSavedCallback = onSavedSuccess,
        )
    }
    val saveState by coordinator.state.collectAsState()
    val portableMarkdown = syncedActions != null

    val writingClient = remember { VaultorWritingClient(context) }
    var titleHasFocus by remember(workspaceId, note.id) { mutableStateOf(false) }
    var editable by remember(workspaceId, note.id) { mutableStateOf(note.editable) }
    var documentLoaded by remember(workspaceId, note.id) { mutableStateOf(false) }
    var documentFailed by remember(workspaceId, note.id) { mutableStateOf(false) }
    var webReady by remember { mutableStateOf(pool.isReady) }
    var webViewRef by remember { mutableStateOf<WebView?>(null) }
    var selectionState by remember { mutableStateOf(EditorSelectionState()) }
    var composing by remember { mutableStateOf(false) }

    var writingLiveEnabled by remember { mutableStateOf(writingLiveDefault) }
    var writingBusy by remember { mutableStateOf(false) }
    var writingError by remember { mutableStateOf<String?>(null) }
    var writingTruncated by remember { mutableStateOf(false) }
    var writingSnapshotStale by remember { mutableStateOf(false) }
    var writingData by remember(note.id) {
        mutableStateOf(WritingDataSnapshot(mode = writingModePref, dialect = writingDialectPref))
    }
    var writingLints by remember(note.id) { mutableStateOf<List<WritingLint>>(emptyList()) }
    var focusedLint by remember(note.id) { mutableStateOf<WritingLint?>(null) }
    var showFullWritingReview by remember { mutableStateOf(false) }
    var showWritingPopover by remember { mutableStateOf(false) }

    var showFormatDrawer by remember { mutableStateOf(false) }
    var formatTab by remember { mutableStateOf(FormatPanelTab.Blocks) }
    var showColorSheet by remember { mutableStateOf<String?>(null) }
    var showOverflowSheet by remember { mutableStateOf(false) }
    var showOverflowMenu by remember { mutableStateOf(false) }
    var showLinkPicker by remember { mutableStateOf(false) }
    var showSymbolSheet by remember { mutableStateOf(false) }
    var showNoteInfoDialog by remember { mutableStateOf(false) }
    var imagePreviewTarget by remember { mutableStateOf<Pair<String, String>?>(null) }
    var imageStatusMsg by remember { mutableStateOf<String?>(null) }

    var lastHighlight by remember { mutableStateOf(initialHighlightColor) }
    var lastTextColor by remember { mutableStateOf(initialTextColor) }

    DisposableEffect(Unit) {
        onDispose { writingClient.shutdownAndReclaim() }
    }

    val pushDecorations: (List<WritingLint>) -> Unit = { list ->
        val json = JSONArray().apply {
            list.forEach { l ->
                put(
                    JSONObject()
                        .put("id", l.id)
                        .put("kind", l.kind)
                        .put("blockPath", l.blockPath)
                        .put("start", l.utf16Start)
                        .put("end", l.utf16End)
                        .put("contextHash", l.contextHash),
                )
            }
        }.toString()
        webViewRef?.evaluateJavascript("window.VaultorEditor && window.VaultorEditor.command('setWritingDecorations', ${JSONObject.quote(json)});", null)
    }

    suspend fun runWritingReview(blockPaths: List<String>) {
        writingBusy = true
        writingError = null
        try {
            val snap = withContext(Dispatchers.IO) { onLoadWritingData(note.id) }
            val effMode = if (snap.mode == "off" || snap.mode == "reviewOnly") writingModePref else snap.mode
            val effDialect = snap.dialect.ifBlank { writingDialectPref }
            writingData = snap.copy(mode = effMode, dialect = effDialect)
            val resp = writingClient.checkDocument(
                noteId = note.id,
                revision = saveState.currentRevision,
                mode = effMode,
                dialect = effDialect,
                content = coordinator.latestContentSnapshot(),
                blockPaths = blockPaths,
                disabledRules = snap.disabledRules,
                words = snap.words,
                ignoredHashes = snap.ignoredHashes,
            )
            if (!resp.stale) {
                writingTruncated = resp.truncated
                writingSnapshotStale = false
                if (blockPaths.isEmpty()) {
                    writingLints = resp.lints
                } else {
                    val scopeSet = blockPaths.toSet()
                    writingLints = writingLints.filterNot { it.blockPath in scopeSet } + resp.lints
                }
                pushDecorations(writingLints)
            }
        } catch (ce: CancellationException) {
            throw ce
        } catch (_: Throwable) {
            writingError = "Writing check unavailable — Try again"
        } finally {
            writingBusy = false
        }
    }

    fun applySuggestionSafe(lint: WritingLint, sug: WritingSuggestion) {
        val wv = webViewRef ?: return
        val arg = JSONObject()
            .put("blockPath", lint.blockPath)
            .put("start", lint.utf16Start)
            .put("end", lint.utf16End)
            .put("kind", sug.kind.wire)
            .put("expectedText", lint.problemText)
            .put("replacement", sug.text)
            .toString()
        wv.evaluateJavascript(
            "window.VaultorEditor && window.VaultorEditor.command('applyWritingSuggestion', ${JSONObject.quote(arg)});",
        ) { res ->
            if (res == "true") {
                haptics.emit(view, VaultorNextHaptics.SemanticEvent.ACTION_COMPLETE)
                writingLints = writingLints.filterNot { it.id == lint.id }
                focusedLint = null
                pushDecorations(writingLints)
            } else {
                writingSnapshotStale = true
            }
        }
    }

    LaunchedEffect(writingLiveEnabled, saveState.dirty, composing) {
        if (writingLiveEnabled && !composing && editable) {
            delay(360)
            if (!composing && writingLiveEnabled) {
                val bp = selectionState.activeBlockPath
                runWritingReview(if (writingClient.isWarmed && bp.isNotBlank()) listOf(bp) else emptyList())
            }
        }
    }

    BackHandler(enabled = showBackButton && !showFullWritingReview) {
        appScope.launch {
            coordinator.flushAndAwait(explicitUserAction = true)
            if (syncedActions == null || !coordinator.state.value.dirty) onBack()
        }
    }

    DisposableEffect(pool, workspaceId, note.id) {
        val listener = object : EditorBridgeListener {
            override fun onReady() {
                webReady = true
            }

            override fun onLoaded(noteId: String, valid: Boolean) {
                if (noteId != note.id) return
                documentLoaded = valid
                documentFailed = !valid
                if (!valid) {
                    editable = false
                } else if (initialHighlightId != null || initialBlockPath != null) {
                    val jumpArg = JSONObject()
                        .put("highlightId", initialHighlightId ?: JSONObject.NULL)
                        .put("blockPath", initialBlockPath ?: "0")
                        .put("occurrenceIdx", initialOccurrenceIdx)
                        .toString()
                    webViewRef?.evaluateJavascript(
                        "window.VaultorEditor && window.VaultorEditor.command('scrollToBlock', ${JSONObject.quote(jumpArg)});",
                        null,
                    )
                }
            }

            override fun onContentChanged(noteId: String, content: JSONObject) {
                if (noteId == note.id) {
                    writingClient.invalidateEpoch()
                    writingSnapshotStale = true
                    focusedLint = null
                    coordinator.updateDraft(content = content)
                }
            }

            override fun onSelectionChanged(state: EditorSelectionState) {
                selectionState = state
                composing = state.composing
            }

            override fun onContentError(noteId: String) {
                if (noteId != note.id) return
                documentLoaded = false
                documentFailed = true
                editable = false
            }

            override fun onOpenResourceLink(resourceId: String, title: String) {
                if (resourceId.isNotBlank()) {
                    appScope.launch {
                        coordinator.flushAndAwait(explicitUserAction = false)
                        onOpenLinkedNote(resourceId)
                    }
                }
            }

            override fun onOpenImagePreview(resourceId: String, caption: String) {
                if (resourceId.isNotBlank()) {
                    imagePreviewTarget = resourceId to caption
                }
            }

            override fun onLintClicked(lintId: String, contextHash: String) {
                focusedLint = writingLints.firstOrNull { it.id == lintId || it.contextHash == contextHash }
            }

            override fun onCompositionChanged(active: Boolean) {
                composing = active
            }
        }
        pool.listener = listener
        onDispose {
            if (pool.listener === listener) {
                pool.listener = null
            }
        }
    }

    LaunchedEffect(webReady, webViewRef, workspaceId, note.id) {
        if (webReady) {
            val payload = JSONObject.quote(note.content.toString())
            val idLit = JSONObject.quote(note.id)
            webViewRef?.evaluateJavascript(
                "window.VaultorEditor && (window.VaultorEditor.setTheme('${theme.jsName}'), window.VaultorEditor.load($idLit, JSON.parse($payload), $editable));",
                null,
            )
        }
    }

    LaunchedEffect(theme, webReady) {
        if (webReady) {
            webViewRef?.evaluateJavascript("window.VaultorEditor && window.VaultorEditor.setTheme('${theme.jsName}');", null)
        }
    }

    val execCmd: (String, String?) -> Unit = { name, arg ->
        val argLit = if (arg == null) "null" else JSONObject.quote(arg)
        webViewRef?.evaluateJavascript("window.VaultorEditor && window.VaultorEditor.command('$name', $argLit);", null)
    }

    val imagePicker = rememberLauncherForActivityResult(ActivityResultContracts.GetContent()) { uri ->
        if (uri == null) return@rememberLauncherForActivityResult
        uiScope.launch {
            imageStatusMsg = "Importing image…"
            runCatching {
                withContext(Dispatchers.IO) {
                    val bytes = context.contentResolver.openInputStream(uri)?.use { it.readBytes() }
                        ?: error("Unable to read image")
                    val resolvedName = context.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cur ->
                        if (cur.moveToFirst()) cur.getString(0) else null
                    }?.takeIf { it.isNotBlank() }
                        ?: "image-${System.currentTimeMillis() % 10000}.png"
                    onImportImage(resolvedName, bytes)
                }
            }.onSuccess { media ->
                imageStatusMsg = null
                if (media != null) {
                    val cleanAlt = media.name.substringBeforeLast('.')
                    val payload = JSONObject()
                        .put("resourceId", media.resourceId)
                        .put("alt", cleanAlt)
                        .put("caption", cleanAlt)
                        .toString()
                    execCmd("insertImage", payload)
                    haptics.emit(view, VaultorNextHaptics.SemanticEvent.ACTION_COMPLETE)
                }
            }.onFailure { err ->
                imageStatusMsg = "Image import failed: ${err.message}"
            }
        }
    }

    if (showFullWritingReview) {
        ReviewWritingScreen(
            noteTitle = saveState.title,
            lints = writingLints,
            busy = writingBusy,
            truncated = writingTruncated,
            snapshotStale = writingSnapshotStale,
            errorMsg = writingError,
            dialectLabel = writingData.dialect.replaceFirstChar { it.uppercase() },
            onRecheck = { uiScope.launch { runWritingReview(emptyList()) } },
            onApplySuggestion = { lint, sug -> applySuggestionSafe(lint, sug) },
            onIgnoreLint = { lint ->
                uiScope.launch {
                    runCatching { withContext(Dispatchers.IO) { onIgnoreLintHash(note.id, lint.contextHash) } }
                    writingLints = writingLints.filterNot { it.contextHash == lint.contextHash }
                    pushDecorations(writingLints)
                }
            },
            onAddWord = { lint ->
                uiScope.launch {
                    runCatching { withContext(Dispatchers.IO) { onAddDictionaryWord(lint.problemText) } }
                    writingLints = writingLints.filterNot { it.problemText == lint.problemText }
                    pushDecorations(writingLints)
                }
            },
            onShowInNote = { lint ->
                showFullWritingReview = false
                focusedLint = lint
                val arg = JSONObject().put("blockPath", lint.blockPath).toString()
                webViewRef?.evaluateJavascript("window.VaultorEditor && window.VaultorEditor.command('scrollToBlock', ${JSONObject.quote(arg)});", null)
            },
            onBack = { showFullWritingReview = false },
        )
        return
    }

    Scaffold(
        containerColor = c.contentSurface,
        topBar = {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .background(c.contentSurface)
                    .statusBarsPadding(),
            ) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 6.dp, vertical = 4.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    if (showBackButton) {
                        IconButton(onClick = {
                            appScope.launch {
                                coordinator.flushAndAwait(explicitUserAction = true)
                                if (syncedActions == null || !coordinator.state.value.dirty) onBack()
                            }
                        }) {
                            Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Back", tint = c.primaryText)
                        }
                    }
                    Text(
                        text = originLabel ?: workspaceName,
                        style = MaterialTheme.typography.labelLarge,
                        color = c.secondaryText,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f).padding(start = if (showBackButton) 0.dp else 10.dp),
                    )
                    if (editable) {
                        Box {
                            IconButton(onClick = { showWritingPopover = !showWritingPopover }) {
                                Icon(
                                    Icons.Default.Spellcheck,
                                    contentDescription = "Writing Assistant",
                                    tint = if (writingLiveEnabled || writingLints.isNotEmpty()) c.accent else c.primaryText,
                                )
                            }
                            DropdownMenu(
                                expanded = showWritingPopover,
                                onDismissRequest = { showWritingPopover = false },
                                containerColor = c.overlaySurface,
                            ) {
                                DropdownMenuItem(
                                    text = { Text("Live writing check (${if (writingLiveEnabled) "On" else "Off"})") },
                                    trailingIcon = {
                                        Switch(
                                            checked = writingLiveEnabled,
                                            onCheckedChange = {
                                                writingLiveEnabled = it
                                                if (!it) {
                                                    writingLints = emptyList()
                                                    focusedLint = null
                                                    pushDecorations(emptyList())
                                                    writingClient.shutdownAndReclaim()
                                                }
                                            },
                                        )
                                    },
                                    onClick = { writingLiveEnabled = !writingLiveEnabled },
                                )
                                DropdownMenuItem(
                                    text = { Text("Review full note") },
                                    onClick = {
                                        showWritingPopover = false
                                        showFullWritingReview = true
                                        uiScope.launch { runWritingReview(emptyList()) }
                                    },
                                )
                            }
                        }
                    }
                    IconButton(onClick = {
                        editable = !editable
                        if (!editable) showFormatDrawer = false
                        webViewRef?.evaluateJavascript("window.VaultorEditor && window.VaultorEditor.setEditable($editable);", null)
                    }) {
                        Icon(
                            if (editable) Icons.Default.Visibility else Icons.Default.Edit,
                            contentDescription = if (editable) "Read mode" else "Edit mode",
                            tint = if (!editable) c.accent else c.primaryText,
                        )
                    }
                    if (syncedActions == null) Box {
                        IconButton(onClick = { showOverflowMenu = true }) {
                            Icon(Icons.Default.MoreVert, contentDescription = "More note options", tint = c.primaryText)
                        }
                        DropdownMenu(
                            expanded = showOverflowMenu,
                            onDismissRequest = { showOverflowMenu = false },
                            containerColor = c.overlaySurface,
                        ) {
                            DropdownMenuItem(
                                text = { Text("Pin, Collections & Tags") },
                                leadingIcon = { Icon(Icons.Default.Star, null) },
                                onClick = { showOverflowMenu = false; showOverflowSheet = true },
                            )
                            DropdownMenuItem(
                                text = { Text("Review writing") },
                                leadingIcon = { Icon(Icons.Default.Spellcheck, null) },
                                onClick = {
                                    showOverflowMenu = false
                                    showFullWritingReview = true
                                    uiScope.launch { runWritingReview(emptyList()) }
                                },
                            )
                            DropdownMenuItem(
                                text = { Text("Note highlights") },
                                onClick = { showOverflowMenu = false; onOpenFullHighlightsForNote(note.id) },
                            )
                            DropdownMenuItem(
                                text = { Text("Export Markdown") },
                                onClick = { showOverflowMenu = false; onExportMarkdown(note) },
                            )
                            DropdownMenuItem(
                                text = { Text("Note info & revision") },
                                leadingIcon = { Icon(Icons.Default.Info, null) },
                                onClick = { showOverflowMenu = false; showNoteInfoDialog = true },
                            )
                            if (note.editable) {
                                DropdownMenuItem(
                                    text = { Text("Move to Trash", color = c.error) },
                                    leadingIcon = { Icon(Icons.Default.Delete, null, tint = c.error) },
                                    onClick = { showOverflowMenu = false; onMoveToTrash(note) },
                                )
                            }
                        }
                    }
                }
                HorizontalDivider(color = c.divider, thickness = 0.5.dp)
            }
        },
        bottomBar = {
            if (editable) {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .background(c.contentSurface)
                        .navigationBarsPadding()
                        .imePadding(),
                ) {
                    val activeLint = focusedLint
                    AnimatedVisibility(visible = activeLint != null, enter = fadeIn(), exit = fadeOut()) {
                        if (activeLint != null) {
                            Surface(
                                color = c.overlaySurface,
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .border(1.dp, c.divider),
                            ) {
                                Column(Modifier.padding(horizontal = 14.dp, vertical = 10.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                                        Text(
                                            "\"${activeLint.problemText}\" · ${activeLint.kind}",
                                            style = MaterialTheme.typography.titleSmall,
                                            color = c.primaryText,
                                            modifier = Modifier.weight(1f),
                                        )
                                        TextButton(onClick = { showFullWritingReview = true }) { Text("Review all") }
                                        IconButton(onClick = { focusedLint = null }, modifier = Modifier.size(32.dp)) {
                                            Icon(Icons.Default.Close, contentDescription = "Dismiss finding", modifier = Modifier.size(16.dp))
                                        }
                                    }
                                    Text(activeLint.message, style = MaterialTheme.typography.bodySmall, color = c.secondaryText)
                                    Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                        activeLint.suggestions.take(3).forEach { sug ->
                                            Button(
                                                onClick = { applySuggestionSafe(activeLint, sug) },
                                                contentPadding = PaddingValues(horizontal = 12.dp, vertical = 6.dp),
                                            ) { Text(sug.displayLabel()) }
                                        }
                                        OutlinedButton(onClick = {
                                            uiScope.launch {
                                                withContext(Dispatchers.IO) { onIgnoreLintHash(note.id, activeLint.contextHash) }
                                                writingLints = writingLints.filterNot { it.contextHash == activeLint.contextHash }
                                                focusedLint = null
                                                pushDecorations(writingLints)
                                            }
                                        }) { Text("Ignore") }
                                    }
                                }
                            }
                        }
                    }

                    val slashQuery = selectionState.slashQuery
                    val matchedSlash = remember(slashQuery, portableMarkdown) {
                        if (slashQuery == null) emptyList()
                        else SLASH_OPTIONS.filter {
                            (!portableMarkdown || it.cmd != "insertTable") && it.label.contains(slashQuery, ignoreCase = true)
                        }
                    }
                    AnimatedVisibility(visible = slashQuery != null && matchedSlash.isNotEmpty()) {
                        Surface(
                            color = c.overlaySurface,
                            modifier = Modifier
                                .fillMaxWidth()
                                .border(0.75.dp, c.divider),
                        ) {
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .horizontalScroll(rememberScrollState())
                                    .padding(horizontal = 10.dp, vertical = 6.dp),
                                horizontalArrangement = Arrangement.spacedBy(6.dp),
                            ) {
                                matchedSlash.forEach { opt ->
                                    SuggestionChip(
                                        onClick = {
                                            val payload = JSONObject()
                                                .put("cmd", opt.cmd)
                                                .put("cmdArg", opt.arg ?: JSONObject.NULL)
                                                .toString()
                                            execCmd("slashReplace", payload)
                                        },
                                        label = { Text(opt.label) },
                                    )
                                }
                            }
                        }
                    }

                    AnimatedVisibility(visible = showFormatDrawer) {
                        FormatExpandedDrawer(
                            activeTab = formatTab,
                            portableMarkdown = portableMarkdown,
                            onSelectTab = { formatTab = it },
                            selection = selectionState,
                            execCmd = execCmd,
                            onOpenImage = { imagePicker.launch("image/*") },
                            onOpenLink = { showLinkPicker = true },
                            onOpenSymbols = { showSymbolSheet = true },
                        )
                    }

                    HorizontalDivider(color = c.divider, thickness = 0.75.dp)
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 6.dp, vertical = 4.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.SpaceBetween,
                    ) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            AccessoryIconButton(Icons.AutoMirrored.Filled.Undo, "Undo", active = false) { execCmd("undo", null) }
                            AccessoryIconButton(Icons.AutoMirrored.Filled.Redo, "Redo", active = false) { execCmd("redo", null) }
                            AccessoryIconButton(Icons.Default.FormatBold, "Bold", active = selectionState.bold) { execCmd("bold", null) }
                            AccessoryIconButton(Icons.Default.FormatItalic, "Italic", active = selectionState.italic) { execCmd("italic", null) }
                            if (!portableMarkdown) {
                                AccessoryIconButton(Icons.Default.FormatUnderlined, "Underline", active = selectionState.underline) { execCmd("underline", null) }
                            }
                        }
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                            if (!portableMarkdown) {
                                ColorSplitButton(
                                    label = "Highlight",
                                    swatchColor = highlightSwatchColor(lastHighlight),
                                    active = selectionState.highlight != null,
                                    onApplyLast = { execCmd("highlight", lastHighlight) },
                                    onChoosePalette = { showColorSheet = "highlight" },
                                )
                                ColorSplitButton(
                                    label = "Text color",
                                    swatchColor = textSwatchColor(lastTextColor, c.isDark),
                                    active = selectionState.textColor != null,
                                    onApplyLast = { execCmd("textColor", lastTextColor) },
                                    onChoosePalette = { showColorSheet = "textColor" },
                                )
                            }
                            AccessoryIconButton(
                                icon = Icons.Default.Tune,
                                contentDesc = "More formatting tools",
                                active = showFormatDrawer || selectionState.inTable,
                                onClick = {
                                    if (!portableMarkdown && !showFormatDrawer && selectionState.inTable) formatTab = FormatPanelTab.Table
                                    showFormatDrawer = !showFormatDrawer
                                },
                            )
                        }
                    }
                }
            }
        },
    ) { padding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
                .background(c.contentSurface),
        ) {
            val canvasMaxW = VaultorTokens.editorExpandedMaxWidth
            Column(
                modifier = Modifier
                    .widthIn(max = canvasMaxW)
                    .align(Alignment.CenterHorizontally)
                    .fillMaxWidth()
                    .padding(horizontal = 16.dp, vertical = 10.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                syncedActions?.invoke(!saveState.dirty && !saveState.saving && !composing)
                Box(modifier = Modifier.fillMaxWidth()) {
                    if (saveState.title.isBlank() && !titleHasFocus) {
                        Text(
                            text = "Untitled note",
                            style = MaterialTheme.typography.headlineSmall.copy(fontSize = androidx.compose.ui.unit.TextUnit(25f, androidx.compose.ui.unit.TextUnitType.Sp)),
                            color = c.secondaryText,
                        )
                    }
                    BasicTextField(
                        value = saveState.title,
                        onValueChange = { if (editable && documentLoaded && syncedActions == null) coordinator.updateDraft(title = it) },
                        readOnly = !editable || !documentLoaded || syncedActions != null,
                        maxLines = 3,
                        textStyle = MaterialTheme.typography.headlineSmall.copy(
                            color = c.primaryText,
                            fontSize = androidx.compose.ui.unit.TextUnit(25f, androidx.compose.ui.unit.TextUnitType.Sp),
                        ),
                        cursorBrush = SolidColor(c.accent),
                        modifier = Modifier.fillMaxWidth()
                            .onFocusChanged { titleHasFocus = it.isFocused }
                            .testTag("note_title"),
                    )
                }
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    val statusTone = when {
                        saveState.isError -> StatusTone.Error
                        saveState.saving -> StatusTone.Accent
                        saveState.statusText.contains("Offline") -> StatusTone.Warning
                        else -> StatusTone.Neutral
                    }
                    VaultorStatusBadge(
                        label = saveState.statusText,
                        tone = statusTone,
                        onClick = {
                            if (saveState.conflictOutcome != null && isHostedWorkspace) {
                                onOpenConflictReview()
                            } else {
                                coordinator.requestImmediateFlush(explicitUserAction = true)
                            }
                        },
                    )
                    if (writingLints.isNotEmpty() && !writingLiveEnabled) {
                        VaultorStatusBadge(
                            label = "${writingLints.size} writing",
                            tone = StatusTone.Accent,
                            onClick = { showFullWritingReview = true },
                        )
                    }
                    if (imageStatusMsg != null) {
                        Text(imageStatusMsg!!, style = MaterialTheme.typography.labelMedium, color = c.accent)
                    }
                    if (!editable) {
                        Spacer(Modifier.weight(1f))
                        TextButton(onClick = {
                            editable = true
                            webViewRef?.evaluateJavascript("window.VaultorEditor && window.VaultorEditor.setEditable(true);", null)
                        }) { Text("Edit") }
                    }
                }
            }

            if (saveState.securityError != null) {
                Surface(
                    color = c.errorContainer,
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 16.dp, vertical = 4.dp)
                        .clip(RoundedCornerShape(10.dp)),
                ) {
                    Row(Modifier.padding(12.dp), verticalAlignment = Alignment.CenterVertically) {
                        Text(
                            saveState.securityError!!,
                            style = MaterialTheme.typography.bodySmall,
                            color = c.error,
                            modifier = Modifier.weight(1f),
                        )
                        TextButton(onClick = { coordinator.requestImmediateFlush(explicitUserAction = true) }) {
                            Text("Retry")
                        }
                    }
                }
            }

            val webBgArgb = when (theme) {
                ThemeMode.Light -> android.graphics.Color.WHITE
                ThemeMode.Dark -> android.graphics.Color.parseColor("#16181D")
                ThemeMode.OLED -> android.graphics.Color.BLACK
            }
            Box(Modifier.fillMaxWidth().weight(1f)) {
                AndroidView(
                    modifier = Modifier.fillMaxSize().testTag("editor_webview_host"),
                    factory = {
                        pool.acquire(webBgArgb).also { wv ->
                            webViewRef = wv
                            webReady = pool.isReady
                        }
                    },
                    update = { view ->
                        view.visibility = if (documentLoaded) android.view.View.VISIBLE else android.view.View.INVISIBLE
                    },
                )
                if (!documentLoaded) {
                    Text(
                        text = if (documentFailed) "This note could not be opened." else "Opening note…",
                        color = c.secondaryText,
                        modifier = Modifier.align(Alignment.Center).testTag("editor_load_status"),
                    )
                }
            }
        }
    }

    if (showColorSheet != null) {
        val isHighlight = showColorSheet == "highlight"
        VaultorSheet(
            onDismissRequest = { showColorSheet = null },
            title = if (isHighlight) "Highlight color" else "Font color",
        ) {
            VaultorColorPaletteGrid(
                isHighlight = isHighlight,
                selectedColorId = if (isHighlight) selectionState.highlight else selectionState.textColor,
                onSelect = { colorId ->
                    if (isHighlight) lastHighlight = colorId else lastTextColor = colorId
                    onPersistPreferencesColors(lastHighlight, lastTextColor)
                    execCmd(if (isHighlight) "highlight" else "textColor", colorId)
                    haptics.emit(view, VaultorNextHaptics.SemanticEvent.SELECTION_SNAP)
                    showColorSheet = null
                },
                onRemove = {
                    execCmd(if (isHighlight) "highlight" else "textColor", null)
                    showColorSheet = null
                },
            )
        }
    }

    if (showLinkPicker) {
        var linkQuery by remember { mutableStateOf("") }
        val targets = remember(libraryNotes, note.id, linkQuery) {
            libraryNotes.filter {
                it.id != note.id && (linkQuery.isBlank() || it.title.contains(linkQuery, ignoreCase = true))
            }.take(50)
        }
        VaultorSheet(onDismissRequest = { showLinkPicker = false }, title = "Insert resource link") {
            VaultorSearchBar(query = linkQuery, onQueryChange = { linkQuery = it }, placeholder = "Search notes to link")
            if (targets.isEmpty()) {
                Text("No matching notes in this workspace.", style = MaterialTheme.typography.bodySmall, color = c.secondaryText)
            } else {
                LazyColumn(Modifier.heightIn(max = 320.dp)) {
                    items(targets, key = { it.id }) { target ->
                        ListItem(
                            headlineContent = { Text(target.title, maxLines = 1, overflow = TextOverflow.Ellipsis) },
                            supportingContent = { Text(target.kind, style = MaterialTheme.typography.labelSmall, color = c.secondaryText) },
                            modifier = Modifier.clickable {
                                val arg = JSONObject()
                                    .put("resourceId", target.id)
                                    .put("title", target.title)
                                    .put("resourceType", target.kind)
                                    .toString()
                                execCmd("insertResourceLink", arg)
                                showLinkPicker = false
                            },
                        )
                    }
                }
            }
        }
    }

    if (showSymbolSheet) {
        VaultorSheet(onDismissRequest = { showSymbolSheet = false }, title = "Insert symbol") {
            @OptIn(ExperimentalLayoutApi::class)
            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                COMMON_SYMBOLS.forEach { sym ->
                    OutlinedButton(
                        onClick = {
                            execCmd("insertSymbol", sym)
                            showSymbolSheet = false
                        },
                        modifier = Modifier.defaultMinSize(minWidth = 52.dp, minHeight = 48.dp),
                    ) {
                        Text(sym, style = MaterialTheme.typography.titleMedium)
                    }
                }
            }
        }
    }

    if (showOverflowSheet) {
        VaultorSheet(onDismissRequest = { showOverflowSheet = false }, title = "Organize note") {
            ListItem(
                headlineContent = { Text(if (note.pinned) "Unpin note" else "Pin note") },
                leadingContent = { Icon(Icons.Default.Star, null) },
                modifier = Modifier.clickable { onTogglePin(note); showOverflowSheet = false },
            )
            if (collections.isNotEmpty()) {
                Text("Collections", style = MaterialTheme.typography.titleSmall, color = c.accent)
                collections.forEach { col ->
                    val member = col.id in note.collections
                    Row(
                        Modifier.fillMaxWidth().clickable {
                            onToggleMembership(note, col.id, !member)
                            showOverflowSheet = false
                        }.padding(vertical = 8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Checkbox(checked = member, onCheckedChange = null)
                        Spacer(Modifier.width(8.dp))
                        Text(col.name, color = c.primaryText)
                    }
                }
            }
            if (tags.isNotEmpty()) {
                Text("Tags", style = MaterialTheme.typography.titleSmall, color = c.accent)
                Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    tags.forEach { t ->
                        val assigned = t.id in note.tagIds
                        FilterChip(
                            selected = assigned,
                            onClick = { onToggleTag(note, t.id, !assigned); showOverflowSheet = false },
                            label = { Text("#${t.name}") },
                        )
                    }
                }
            }
        }
    }

    if (showNoteInfoDialog) {
        AlertDialog(
            onDismissRequest = { showNoteInfoDialog = false },
            containerColor = c.overlaySurface,
            title = { Text("Note diagnostics", style = MaterialTheme.typography.titleMedium) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text("Workspace: $workspaceName (${if (isHostedWorkspace) "Hosted" else "On device"})", style = MaterialTheme.typography.bodySmall)
                    Text("Resource ID: ${note.id}", style = MaterialTheme.typography.bodySmall)
                    Text("Committed revision: ${saveState.currentRevision}", style = MaterialTheme.typography.bodySmall)
                    Text("Status: ${saveState.statusText}", style = MaterialTheme.typography.bodySmall)
                }
            },
            confirmButton = {
                TextButton(onClick = { showNoteInfoDialog = false }) { Text("Close") }
            },
        )
    }

    val preview = imagePreviewTarget
    if (preview != null) {
        AlertDialog(
            onDismissRequest = { imagePreviewTarget = null },
            containerColor = c.overlaySurface,
            title = { Text(preview.second, style = MaterialTheme.typography.titleMedium) },
            text = {
                Text("Managed attachment ID: ${preview.first}\nStored securely in workspace media store.", style = MaterialTheme.typography.bodySmall, color = c.secondaryText)
            },
            confirmButton = {
                TextButton(onClick = { imagePreviewTarget = null }) { Text("Close") }
            },
        )
    }

    val activeConflict = saveState.conflictOutcome
    if (activeConflict != null) {
        AlertDialog(
            onDismissRequest = { coordinator.dismissConflict() },
            containerColor = c.overlaySurface,
            title = {
                Text(
                    when (activeConflict) {
                        is SaveOutcome.ProtectedDraftConflict -> "Protected draft active"
                        is SaveOutcome.RevisionConflict -> if (isHostedWorkspace) "Remote version updated" else "Newer local version detected"
                        else -> "Save review required"
                    },
                    style = MaterialTheme.typography.titleMedium,
                )
            },
            text = {
                val msg = when (activeConflict) {
                    is SaveOutcome.ProtectedDraftConflict ->
                        "Another protected draft exists (revision ${activeConflict.currentRevision}). Save your changes as a copy to keep both safely."
                    is SaveOutcome.RevisionConflict ->
                        if (isHostedWorkspace) {
                            "The desktop host updated \"${activeConflict.currentTitle ?: saveState.title}\" to revision ${activeConflict.currentRevision}. Save your edits as a copy or reload the host note."
                        } else {
                            "Another operation updated this note locally (revision ${activeConflict.currentRevision}). Save a separate copy or reload the saved version."
                        }
                    else -> ""
                }
                Text(msg, style = MaterialTheme.typography.bodyMedium)
            },
            confirmButton = {
                Button(onClick = {
                    appScope.launch {
                        onSaveCopy("${saveState.title} (Copy)", coordinator.latestContentSnapshot())
                        coordinator.dismissConflict()
                    }
                }) { Text("Save as copy") }
            },
            dismissButton = {
                Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    if (isHostedWorkspace) {
                        TextButton(onClick = {
                            coordinator.dismissConflict()
                            onOpenConflictReview()
                        }) { Text("Compare") }
                    }
                    TextButton(onClick = {
                        if (activeConflict is SaveOutcome.RevisionConflict && activeConflict.currentContent != null) {
                            coordinator.acceptExternalReload(
                                activeConflict.currentRevision,
                                activeConflict.currentTitle ?: saveState.title,
                                activeConflict.currentContent,
                            )
                            val payload = JSONObject.quote(activeConflict.currentContent.toString())
                            val idLit = JSONObject.quote(note.id)
                            webViewRef?.evaluateJavascript(
                                "window.VaultorEditor && window.VaultorEditor.load($idLit, JSON.parse($payload), $editable);",
                                null,
                            )
                        } else {
                            coordinator.dismissConflict()
                        }
                    }) { Text(if (isHostedWorkspace) "Reload host" else "Reload") }
                }
            },
        )
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun FormatExpandedDrawer(
    activeTab: FormatPanelTab,
    portableMarkdown: Boolean,
    onSelectTab: (FormatPanelTab) -> Unit,
    selection: EditorSelectionState,
    execCmd: (String, String?) -> Unit,
    onOpenImage: () -> Unit,
    onOpenLink: () -> Unit,
    onOpenSymbols: () -> Unit,
) {
    val c = LocalVaultorColors.current
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .background(c.subtleSurface)
            .padding(horizontal = 12.dp, vertical = 8.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            FormatPanelTab.entries.filter { it != FormatPanelTab.Table || !portableMarkdown }.forEach { tab ->
                FilterChip(
                    selected = activeTab == tab,
                    onClick = { onSelectTab(tab) },
                    label = { Text(tab.label) },
                )
            }
        }
        when (activeTab) {
            FormatPanelTab.Text -> {
                FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    FormatActionChip("Strike", selection.strike, Icons.Default.FormatStrikethrough) { execCmd("strike", null) }
                    FormatActionChip("Code", selection.code, Icons.Default.Code) { execCmd("code", null) }
                    FormatActionChip("Clear formatting", false, Icons.Default.FormatClear) { execCmd("clearFormatting", null) }
                }
            }
            FormatPanelTab.Blocks -> {
                FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    FormatActionChip("Paragraph", selection.heading == 0 && !selection.blockquote) { execCmd("paragraph", null) }
                    FormatActionChip("H1", selection.heading == 1) { execCmd("heading", "1") }
                    FormatActionChip("H2", selection.heading == 2) { execCmd("heading", "2") }
                    FormatActionChip("H3", selection.heading == 3) { execCmd("heading", "3") }
                    FormatActionChip("Bullets", selection.bulletList, Icons.AutoMirrored.Filled.FormatListBulleted) { execCmd("bulletList", null) }
                    FormatActionChip("Numbered", selection.orderedList, Icons.Default.FormatListNumbered) { execCmd("orderedList", null) }
                    FormatActionChip("Checklist", selection.taskList, Icons.Default.CheckBox) { execCmd("taskList", null) }
                    FormatActionChip("Quote", selection.blockquote, Icons.Default.FormatQuote) { execCmd("blockquote", null) }
                    FormatActionChip("Code Block", selection.codeBlock, Icons.Default.Code) { execCmd("codeBlock", null) }
                }
            }
            FormatPanelTab.Insert -> {
                FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    if (!portableMarkdown) {
                        FormatActionChip("Image", false, Icons.Default.Image, onOpenImage)
                        FormatActionChip("Resource Link", false, Icons.Default.Link, onOpenLink)
                        FormatActionChip("Table", selection.inTable, Icons.Default.TableChart) { execCmd("insertTable", null) }
                    }
                    FormatActionChip("Symbol", false) { onOpenSymbols() }
                    FormatActionChip("Divider", false) { execCmd("horizontalRule", null) }
                }
            }
            FormatPanelTab.Table -> {
                if (selection.inTable) {
                    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        FormatActionChip("+ Row", false, Icons.Default.Add) { execCmd("addRowAfter", null) }
                        FormatActionChip("+ Column", false, Icons.Default.Add) { execCmd("addColumnAfter", null) }
                        FormatActionChip("- Row", false) { execCmd("deleteRow", null) }
                        FormatActionChip("- Column", false) { execCmd("deleteColumn", null) }
                        FormatActionChip("Delete Table", false, Icons.Default.Delete) { execCmd("deleteTable", null) }
                    }
                } else {
                    OutlinedButton(onClick = { execCmd("insertTable", null) }) {
                        Icon(Icons.Default.TableChart, null, Modifier.size(16.dp))
                        Spacer(Modifier.width(6.dp))
                        Text("Insert 3x3 table")
                    }
                }
            }
        }
    }
}

@Composable
private fun FormatActionChip(
    label: String,
    active: Boolean,
    icon: ImageVector? = null,
    onClick: () -> Unit,
) {
    val c = LocalVaultorColors.current
    Surface(
        onClick = onClick,
        color = if (active) c.accentContainer else c.contentSurface,
        shape = RoundedCornerShape(8.dp),
        modifier = Modifier
            .defaultMinSize(minHeight = 40.dp)
            .border(1.dp, if (active) c.accent else c.divider, RoundedCornerShape(8.dp)),
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(5.dp),
        ) {
            if (icon != null) {
                Icon(icon, contentDescription = null, tint = if (active) c.onAccentContainer else c.primaryText, modifier = Modifier.size(16.dp))
            }
            Text(label, style = MaterialTheme.typography.labelLarge, color = if (active) c.onAccentContainer else c.primaryText)
        }
    }
}

@Composable
private fun AccessoryIconButton(
    icon: ImageVector,
    contentDesc: String,
    active: Boolean,
    onClick: () -> Unit,
) {
    val c = LocalVaultorColors.current
    IconButton(
        onClick = onClick,
        modifier = Modifier
            .size(44.dp)
            .clip(RoundedCornerShape(8.dp))
            .background(if (active) c.accentContainer else c.contentSurface),
    ) {
        Icon(
            imageVector = icon,
            contentDescription = contentDesc,
            tint = if (active) c.onAccentContainer else c.primaryText,
            modifier = Modifier.size(20.dp),
        )
    }
}

@Composable
private fun ColorSplitButton(
    label: String,
    swatchColor: androidx.compose.ui.graphics.Color,
    active: Boolean,
    onApplyLast: () -> Unit,
    onChoosePalette: () -> Unit,
) {
    val c = LocalVaultorColors.current
    Row(
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier
            .defaultMinSize(minHeight = 40.dp)
            .clip(RoundedCornerShape(8.dp))
            .background(if (active) c.accentContainer else c.subtleSurface)
            .border(1.dp, if (active) c.accent else c.divider, RoundedCornerShape(8.dp)),
    ) {
        Box(
            modifier = Modifier
                .defaultMinSize(minWidth = 34.dp, minHeight = 40.dp)
                .clickable(onClick = onApplyLast)
                .semantics { contentDescription = "Apply $label" }
                .padding(horizontal = 8.dp),
            contentAlignment = Alignment.Center,
        ) {
            Box(
                Modifier
                    .size(16.dp)
                    .clip(CircleShape)
                    .background(swatchColor)
                    .border(1.dp, c.controlOutline, CircleShape),
            )
        }
        Box(
            modifier = Modifier
                .defaultMinSize(minWidth = 28.dp, minHeight = 40.dp)
                .clickable(onClick = onChoosePalette)
                .semantics { contentDescription = "Choose $label color" }
                .padding(end = 4.dp),
            contentAlignment = Alignment.Center,
        ) {
            Icon(Icons.Default.ArrowDropDown, contentDescription = null, tint = c.primaryText, modifier = Modifier.size(18.dp))
        }
    }
}
