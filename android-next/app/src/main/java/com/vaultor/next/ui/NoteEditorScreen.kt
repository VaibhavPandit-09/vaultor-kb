package com.vaultor.next.ui

import android.view.View
import android.webkit.WebView
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.filled.Redo
import androidx.compose.material.icons.automirrored.filled.Undo
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import com.vaultor.next.editor.EditorBridgeListener
import com.vaultor.next.editor.EditorSelectionState
import com.vaultor.next.editor.EditorWebViewPool
import com.vaultor.next.gateway.*
import com.vaultor.next.haptics.VaultorNextHaptics
import com.vaultor.next.ui.theme.ThemeMode
import com.vaultor.next.writing.VaultorWritingClient
import com.vaultor.next.writing.WritingLint
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.util.UUID

val HIGHLIGHT_PRESETS = listOf(
    "yellow" to Color(0xFFFDE68A),
    "green" to Color(0xFFBBF7D0),
    "blue" to Color(0xFFBFDBFE),
    "red" to Color(0xFFFECACA),
    "orange" to Color(0xFFFED7AA),
    "purple" to Color(0xFFE9D5FF),
    "pink" to Color(0xFFFBCFE8),
    "gray" to Color(0xFFE5E7EB),
)

val TEXT_PRESETS = listOf(
    "blue" to Color(0xFF1D4ED8),
    "red" to Color(0xFFB91C1C),
    "green" to Color(0xFF166534),
    "purple" to Color(0xFF7E22CE),
    "orange" to Color(0xFF9A3412),
    "yellow" to Color(0xFF854D0E),
    "pink" to Color(0xFF9D174D),
    "gray" to Color(0xFF4B5563),
)

private val COMMON_SYMBOLS = listOf("→", "←", "↔", "≠", "≈", "≤", "≥", "—", "•", "✓", "★", "§")

private data class SlashOption(val label: String, val cmd: String, val arg: String? = null)

private val SLASH_OPTIONS = listOf(
    SlashOption("Heading 1", "heading", "1"),
    SlashOption("Heading 2", "heading", "2"),
    SlashOption("Heading 3", "heading", "3"),
    SlashOption("Bullet list", "bulletList"),
    SlashOption("Numbered list", "orderedList"),
    SlashOption("Task list", "taskList"),
    SlashOption("Quote", "blockquote"),
    SlashOption("Code block", "codeBlock"),
    SlashOption("Divider", "horizontalRule"),
    SlashOption("Table (3×3)", "insertTable"),
)

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun NoteEditorScreen(
    note: OpenNoteState,
    theme: ThemeMode,
    pool: EditorWebViewPool,
    collections: List<CollectionSummary>,
    tags: List<TagSummary>,
    libraryNotes: List<NoteSummary>,
    haptics: VaultorNextHaptics,
    onBack: () -> Unit,
    onSave: suspend (noteId: String, rev: Long, token: String, seq: Long, opId: String, title: String, content: JSONObject) -> SaveOutcome,
    onOpenLinkedNote: (String) -> Unit,
    onTogglePin: (OpenNoteState) -> Unit,
    onToggleMembership: (OpenNoteState, String, Boolean) -> Unit,
    onToggleTag: (OpenNoteState, String, Boolean) -> Unit,
    onMoveToTrash: (OpenNoteState) -> Unit,
    onSaveCopy: suspend (String, JSONObject) -> Unit,
    onImportImage: suspend (String, ByteArray) -> MediaAttachment? = { _, _ -> null },
    onLoadWritingData: suspend (String) -> WritingDataSnapshot = { WritingDataSnapshot() },
    onAddDictionaryWord: suspend (String) -> Unit = {},
    onIgnoreLintHash: suspend (String, String) -> Unit = { _, _ -> },
    initialHighlightId: String? = null,
    initialBlockPath: String? = null,
    showBackButton: Boolean = true,
) {
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    val view: View = LocalView.current
    val writingClient = remember { VaultorWritingClient(context) }

    var currentRevision by remember(note.id) { mutableStateOf(note.revision) }
    var title by remember(note.id) { mutableStateOf(note.title) }
    var editable by remember(note.id) { mutableStateOf(note.editable) }
    var saveStatus by remember(note.id, note.revision) { mutableStateOf(note.saveStatus) }
    var latestContent by remember(note.id) { mutableStateOf(note.content) }
    var webReady by remember { mutableStateOf(pool.isReady) }
    var webViewRef by remember { mutableStateOf<WebView?>(null) }
    var selectionState by remember { mutableStateOf(EditorSelectionState()) }

    var writingEnabled by remember { mutableStateOf(false) }
    var writingBusy by remember { mutableStateOf(false) }
    var writingData by remember(note.id) { mutableStateOf(WritingDataSnapshot()) }
    var writingLints by remember(note.id) { mutableStateOf<List<WritingLint>>(emptyList()) }

    DisposableEffect(Unit) {
        onDispose { writingClient.shutdownAndReclaim() }
    }

    val draftToken = remember(note.id) { UUID.randomUUID().toString() }
    var draftSeq by remember(note.id) { mutableStateOf(0L) }
    var pendingSaveVersion by remember(note.id) { mutableStateOf(0) }

    var showColorSheet by remember { mutableStateOf<String?>(null) }
    var showOverflowSheet by remember { mutableStateOf(false) }
    var showLinkPicker by remember { mutableStateOf(false) }
    var showSymbolSheet by remember { mutableStateOf(false) }
    var lastHighlight by remember { mutableStateOf("yellow") }
    var lastTextColor by remember { mutableStateOf("blue") }
    var conflictDialog by remember { mutableStateOf<SaveOutcome?>(null) }

    suspend fun flushSave(explicitUserAction: Boolean = false) {
        if (pendingSaveVersion <= 0) return
        pendingSaveVersion = 0
        val seq = ++draftSeq
        val opId = UUID.randomUUID().toString()
        saveStatus = "Saving…"
        when (val res = onSave(note.id, currentRevision, draftToken, seq, opId, title, latestContent)) {
            is SaveOutcome.Saved -> {
                currentRevision = res.revision
                title = res.title
                saveStatus = "Saved · rev ${res.revision}"
                if (explicitUserAction) haptics.emit(view, VaultorNextHaptics.SemanticEvent.ACTION_COMPLETE)
            }
            is SaveOutcome.QueuedOffline -> {
                saveStatus = res.message
                if (explicitUserAction) haptics.emit(view, VaultorNextHaptics.SemanticEvent.ACTION_COMPLETE)
            }
            is SaveOutcome.ProtectedDraftConflict -> {
                saveStatus = "Host draft active"
                conflictDialog = res
                haptics.emit(view, VaultorNextHaptics.SemanticEvent.REJECT)
            }
            is SaveOutcome.RevisionConflict -> {
                saveStatus = "Revision conflict"
                conflictDialog = res
                haptics.emit(view, VaultorNextHaptics.SemanticEvent.REJECT)
            }
            is SaveOutcome.Error -> {
                saveStatus = "Save failed: ${res.message}"
                haptics.emit(view, VaultorNextHaptics.SemanticEvent.REJECT)
            }
        }
    }

    LaunchedEffect(pendingSaveVersion) {
        if (pendingSaveVersion > 0) {
            delay(500)
            flushSave(explicitUserAction = false)
        }
    }

    BackHandler(enabled = showBackButton) {
        scope.launch {
            flushSave(explicitUserAction = true)
            onBack()
        }
    }

    DisposableEffect(pool, note.id) {
        val listener = object : EditorBridgeListener {
            override fun onReady() {
                webReady = true
            }
            override fun onLoaded(noteId: String, valid: Boolean) {
                if (noteId == note.id && !valid) {
                    editable = false
                    saveStatus = "Unsupported content — read-only"
                } else if (noteId == note.id && (initialHighlightId != null || initialBlockPath != null)) {
                    val jumpArg = JSONObject()
                        .put("highlightId", initialHighlightId ?: JSONObject.NULL)
                        .put("blockPath", initialBlockPath ?: "0")
                        .toString()
                    webViewRef?.evaluateJavascript(
                        "window.VaultorEditor && window.VaultorEditor.command('scrollToBlock', ${JSONObject.quote(jumpArg)});",
                        null,
                    )
                }
            }
            override fun onContentChanged(noteId: String, content: JSONObject) {
                if (noteId == note.id) {
                    latestContent = content
                    saveStatus = "Draft pending"
                    pendingSaveVersion++
                }
            }
            override fun onSelectionChanged(state: EditorSelectionState) {
                selectionState = state
            }
            override fun onContentError(noteId: String) {
                editable = false
                saveStatus = "Unsupported content — read-only"
            }
            override fun onOpenResourceLink(resourceId: String, title: String) {
                if (resourceId.isNotBlank()) {
                    scope.launch {
                        flushSave()
                        onOpenLinkedNote(resourceId)
                    }
                }
            }
        }
        pool.listener = listener
        onDispose {
            if (pool.listener === listener) {
                pool.listener = null
            }
        }
    }

    LaunchedEffect(webReady, note.id) {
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
        scope.launch {
            runCatching {
                withContext(Dispatchers.IO) {
                    val bytes = context.contentResolver.openInputStream(uri)?.use { it.readBytes() }
                        ?: error("Unable to read image stream")
                    val fname = uri.lastPathSegment?.substringAfterLast('/')?.ifBlank { "image.png" } ?: "image.png"
                    onImportImage(fname, bytes)
                }
            }.onSuccess { media ->
                if (media != null) {
                    val payload = JSONObject()
                        .put("resourceId", media.resourceId)
                        .put("alt", media.name)
                        .put("caption", media.name)
                        .toString()
                    execCmd("insertImage", payload)
                    saveStatus = "Image attached · pending save"
                }
            }.onFailure { err ->
                saveStatus = "Image import failed: ${err.message}"
            }
        }
    }

    suspend fun runWritingReview(blockPaths: List<String>) {
        if (!writingEnabled) return
        writingBusy = true
        runCatching {
            val snap = withContext(Dispatchers.IO) { onLoadWritingData(note.id) }
            writingData = snap
            val lints = writingClient.checkDocument(
                noteId = note.id,
                revision = currentRevision,
                mode = if (snap.mode == "off" || snap.mode == "reviewOnly") "essential" else snap.mode,
                dialect = snap.dialect,
                content = latestContent,
                blockPaths = blockPaths,
                disabledRules = snap.disabledRules,
                words = snap.words,
                ignoredHashes = snap.ignoredHashes,
            )
            if (blockPaths.isEmpty()) {
                writingLints = lints
            } else {
                val scopeSet = blockPaths.toSet()
                writingLints = writingLints.filterNot { it.blockPath in scopeSet } + lints
            }
        }.onFailure {
            saveStatus = "Writing check unavailable"
        }
        writingBusy = false
    }

    // Only run live debounced paragraph checks once isolated :writing process is warmed (~23ms warm vs ~1.4s cold).
    LaunchedEffect(writingEnabled, latestContent) {
        if (writingEnabled && writingClient.isWarmed) {
            delay(450)
            runWritingReview(listOf(selectionState.activeBlockPath))
        }
    }

    Scaffold(
        topBar = {
            TopAppBar(
                navigationIcon = {
                    if (showBackButton) {
                        IconButton(onClick = {
                            scope.launch {
                                flushSave(explicitUserAction = true)
                                onBack()
                            }
                        }) {
                            Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Back")
                        }
                    }
                },
                title = {
                    Column(Modifier.fillMaxWidth()) {
                        OutlinedTextField(
                            value = title,
                            onValueChange = {
                                title = it
                                saveStatus = "Draft pending"
                                pendingSaveVersion++
                            },
                            singleLine = true,
                            textStyle = MaterialTheme.typography.titleMedium,
                            modifier = Modifier.fillMaxWidth(),
                        )
                        Text(
                            saveStatus,
                            style = MaterialTheme.typography.labelSmall,
                            color = if (saveStatus.contains("conflict", true) || saveStatus.contains("failed", true)) {
                                MaterialTheme.colorScheme.error
                            } else {
                                MaterialTheme.colorScheme.onSurfaceVariant
                            },
                        )
                    }
                },
                actions = {
                    if (pendingSaveVersion > 0) {
                        IconButton(onClick = { scope.launch { flushSave(explicitUserAction = true) } }) {
                            Icon(Icons.Default.Done, contentDescription = "Save now")
                        }
                    }
                    if (editable) {
                        IconButton(onClick = {
                            if (writingEnabled) {
                                writingEnabled = false
                                writingLints = emptyList()
                                writingClient.shutdownAndReclaim()
                            } else {
                                writingEnabled = true
                                scope.launch { runWritingReview(emptyList()) }
                            }
                        }) {
                            Icon(
                                Icons.Default.Spellcheck,
                                contentDescription = if (writingEnabled) "Disable Writing Assistant" else "Enable Writing Assistant",
                                tint = if (writingEnabled) MaterialTheme.colorScheme.primary else LocalContentColor.current,
                            )
                        }
                    }
                    IconButton(onClick = {
                        editable = !editable
                        webViewRef?.evaluateJavascript("window.VaultorEditor && window.VaultorEditor.setEditable($editable);", null)
                    }) {
                        Icon(
                            if (editable) Icons.Default.Visibility else Icons.Default.Edit,
                            contentDescription = if (editable) "Switch to reading mode" else "Switch to editing mode",
                        )
                    }
                    IconButton(onClick = { showOverflowSheet = true }) {
                        Icon(Icons.Default.MoreVert, contentDescription = "Note actions")
                    }
                },
            )
        },
        bottomBar = {
            if (editable) {
                Column(Modifier.imePadding()) {
                    AnimatedVisibility(visible = writingEnabled) {
                        Surface(
                            color = MaterialTheme.colorScheme.surfaceContainerHigh,
                            modifier = Modifier.fillMaxWidth(),
                        ) {
                            Column(Modifier.padding(horizontal = 12.dp, vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                                    Text(
                                        when {
                                            writingBusy && !writingClient.isWarmed -> "Warming isolated Harper service…"
                                            writingBusy -> "Reviewing…"
                                            writingLints.isEmpty() -> "No writing issues (${writingData.dialect})"
                                            else -> "${writingLints.size} suggestion(s)"
                                        },
                                        style = MaterialTheme.typography.labelMedium,
                                    )
                                    Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                        TextButton(onClick = { scope.launch { runWritingReview(emptyList()) } }) {
                                            Text("Review Note")
                                        }
                                        TextButton(onClick = {
                                            writingEnabled = false
                                            writingLints = emptyList()
                                            writingClient.shutdownAndReclaim()
                                        }) {
                                            Text("Close")
                                        }
                                    }
                                }
                                val firstLint = writingLints.firstOrNull()
                                if (firstLint != null) {
                                    Text(
                                        "\"${firstLint.problemText}\" — ${firstLint.message}",
                                        style = MaterialTheme.typography.bodySmall,
                                        maxLines = 2,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                    Row(
                                        Modifier.horizontalScroll(rememberScrollState()),
                                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                                    ) {
                                        firstLint.suggestions.take(3).forEach { rep ->
                                            SuggestionChip(
                                                onClick = {
                                                    val arg = JSONObject()
                                                        .put("blockPath", firstLint.blockPath)
                                                        .put("start", firstLint.utf16Start)
                                                        .put("end", firstLint.utf16End)
                                                        .put("replacement", rep)
                                                        .toString()
                                                    execCmd("applyWritingSuggestion", arg)
                                                },
                                                label = { Text(rep) },
                                            )
                                        }
                                        OutlinedButton(onClick = {
                                            scope.launch {
                                                withContext(Dispatchers.IO) { onIgnoreLintHash(note.id, firstLint.contextHash) }
                                                writingLints = writingLints.filterNot { it.contextHash == firstLint.contextHash }
                                            }
                                        }) { Text("Ignore") }
                                        if (firstLint.problemText.isNotBlank() && !firstLint.problemText.contains(' ')) {
                                            OutlinedButton(onClick = {
                                                scope.launch {
                                                    withContext(Dispatchers.IO) { onAddDictionaryWord(firstLint.problemText) }
                                                    writingLints = writingLints.filterNot { it.problemText == firstLint.problemText }
                                                }
                                            }) { Text("Add Word") }
                                        }
                                    }
                                }
                            }
                        }
                    }
                    val slashQuery = selectionState.slashQuery
                    val matchedSlash = remember(slashQuery) {
                        if (slashQuery == null) emptyList()
                        else SLASH_OPTIONS.filter { it.label.contains(slashQuery, ignoreCase = true) }
                    }
                    AnimatedVisibility(visible = slashQuery != null && matchedSlash.isNotEmpty()) {
                        Surface(
                            tonalElevation = 4.dp,
                            shape = RoundedCornerShape(topStart = 12.dp, topEnd = 12.dp),
                            modifier = Modifier.fillMaxWidth(),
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
                    Surface(tonalElevation = 3.dp, modifier = Modifier.fillMaxWidth()) {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .horizontalScroll(rememberScrollState())
                                .padding(horizontal = 8.dp, vertical = 4.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(4.dp),
                        ) {
                            IconButton(onClick = { execCmd("undo", null) }) { Icon(Icons.AutoMirrored.Filled.Undo, "Undo") }
                            IconButton(onClick = { execCmd("redo", null) }) { Icon(Icons.AutoMirrored.Filled.Redo, "Redo") }
                            FormatToggle("B", selectionState.bold, boldText = true) { execCmd("bold", null) }
                            FormatToggle("I", selectionState.italic) { execCmd("italic", null) }
                            FormatToggle("U", selectionState.underline) { execCmd("underline", null) }
                            FormatToggle("S", selectionState.strike) { execCmd("strike", null) }
                            FormatToggle("</>", selectionState.code) { execCmd("code", null) }
                            FormatToggle("H1", selectionState.heading == 1) { execCmd("heading", "1") }
                            FormatToggle("H2", selectionState.heading == 2) { execCmd("heading", "2") }
                            FormatToggle("H3", selectionState.heading == 3) { execCmd("heading", "3") }
                            FormatToggle("• List", selectionState.bulletList) { execCmd("bulletList", null) }
                            FormatToggle("1. List", selectionState.orderedList) { execCmd("orderedList", null) }
                            FormatToggle("☑ Task", selectionState.taskList) { execCmd("taskList", null) }
                            FormatToggle("Quote", selectionState.blockquote) { execCmd("blockquote", null) }
                            FormatToggle("Code", selectionState.codeBlock) { execCmd("codeBlock", null) }
                            FormatToggle("Table", selectionState.inTable) { execCmd("insertTable", null) }
                            if (selectionState.inTable) {
                                TextButton(onClick = { execCmd("addRowAfter", null) }) { Text("+Row") }
                                TextButton(onClick = { execCmd("addColumnAfter", null) }) { Text("+Col") }
                                TextButton(onClick = { execCmd("deleteTable", null) }) { Text("DelTbl") }
                            }
                            AssistChip(
                                onClick = { execCmd("highlight", lastHighlight) },
                                label = { Text("HL") },
                                trailingIcon = {
                                    Icon(
                                        Icons.Default.ArrowDropDown,
                                        contentDescription = "Choose highlight color",
                                        modifier = Modifier.clickable { showColorSheet = "highlight" },
                                    )
                                },
                            )
                            AssistChip(
                                onClick = { execCmd("textColor", lastTextColor) },
                                label = { Text("A") },
                                trailingIcon = {
                                    Icon(
                                        Icons.Default.ArrowDropDown,
                                        contentDescription = "Choose font color",
                                        modifier = Modifier.clickable { showColorSheet = "textColor" },
                                    )
                                },
                            )
                            TextButton(onClick = { imagePicker.launch("image/*") }) { Text("Img") }
                            TextButton(onClick = { showLinkPicker = true }) { Text("Link") }
                            TextButton(onClick = { showSymbolSheet = true }) { Text("Sym") }
                            TextButton(onClick = { execCmd("clearFormatting", null) }) { Text("Clear") }
                        }
                    }
                }
            }
        },
    ) { padding ->
        AndroidView(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
                .testTag("editor_webview_host"),
            factory = {
                pool.acquire().also { wv ->
                    webViewRef = wv
                    if (pool.isReady) {
                        webReady = true
                        val payload = JSONObject.quote(note.content.toString())
                        val idLit = JSONObject.quote(note.id)
                        wv.evaluateJavascript(
                            "window.VaultorEditor && (window.VaultorEditor.setTheme('${theme.jsName}'), window.VaultorEditor.load($idLit, JSON.parse($payload), $editable));",
                            null,
                        )
                    }
                }
            },
        )
    }

    if (showColorSheet != null) {
        val isHighlight = showColorSheet == "highlight"
        val presets = if (isHighlight) HIGHLIGHT_PRESETS else TEXT_PRESETS
        ModalBottomSheet(onDismissRequest = { showColorSheet = null }) {
            Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                Text(if (isHighlight) "Highlight color" else "Font color", style = MaterialTheme.typography.titleMedium)
                Row(
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                    modifier = Modifier.horizontalScroll(rememberScrollState()),
                ) {
                    presets.forEach { (name, swatch) ->
                        Box(
                            modifier = Modifier
                                .size(40.dp)
                                .clip(CircleShape)
                                .background(swatch)
                                .border(1.dp, MaterialTheme.colorScheme.outline, CircleShape)
                                .clickable {
                                    if (isHighlight) lastHighlight = name else lastTextColor = name
                                    execCmd(if (isHighlight) "highlight" else "textColor", name)
                                    showColorSheet = null
                                },
                        )
                    }
                }
                TextButton(onClick = {
                    execCmd(if (isHighlight) "highlight" else "textColor", null)
                    showColorSheet = null
                }) {
                    Text(if (isHighlight) "Remove highlight" else "Remove font color")
                }
                Spacer(Modifier.height(16.dp))
            }
        }
    }

    if (showLinkPicker) {
        ModalBottomSheet(onDismissRequest = { showLinkPicker = false }) {
            Column(Modifier.padding(16.dp).fillMaxWidth()) {
                Text("Insert resource link", style = MaterialTheme.typography.titleMedium)
                Spacer(Modifier.height(8.dp))
                LazyColumn(Modifier.heightIn(max = 320.dp)) {
                    items(libraryNotes.filter { it.id != note.id }.take(50), key = { it.id }) { target ->
                        ListItem(
                            headlineContent = { Text(target.title, maxLines = 1, overflow = TextOverflow.Ellipsis) },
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
        ModalBottomSheet(onDismissRequest = { showSymbolSheet = false }) {
            Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Text("Insert symbol", style = MaterialTheme.typography.titleMedium)
                Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    COMMON_SYMBOLS.forEach { sym ->
                        FilledTonalButton(onClick = {
                            execCmd("insertSymbol", sym)
                            showSymbolSheet = false
                        }) {
                            Text(sym)
                        }
                    }
                }
                Spacer(Modifier.height(12.dp))
            }
        }
    }

    if (showOverflowSheet) {
        ModalBottomSheet(onDismissRequest = { showOverflowSheet = false }) {
            Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text("Note organization", style = MaterialTheme.typography.titleMedium)
                ListItem(
                    headlineContent = { Text(if (note.pinned) "Unpin note" else "Pin note") },
                    leadingContent = { Icon(Icons.Default.Star, null) },
                    modifier = Modifier.clickable {
                        onTogglePin(note)
                        showOverflowSheet = false
                    },
                )
                if (collections.isNotEmpty()) {
                    Text("Collections", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    collections.forEach { col ->
                        val member = col.id in note.collections
                        Row(
                            Modifier.fillMaxWidth().clickable {
                                onToggleMembership(note, col.id, !member)
                                showOverflowSheet = false
                            }.padding(vertical = 6.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Checkbox(checked = member, onCheckedChange = null)
                            Spacer(Modifier.width(8.dp))
                            Text(col.name)
                        }
                    }
                }
                if (tags.isNotEmpty()) {
                    Text("Tags", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        tags.forEach { t ->
                            val assigned = t.id in note.tagIds
                            FilterChip(
                                selected = assigned,
                                onClick = {
                                    onToggleTag(note, t.id, !assigned)
                                    showOverflowSheet = false
                                },
                                label = { Text(t.name) },
                            )
                        }
                    }
                }
                HorizontalDivider()
                ListItem(
                    headlineContent = { Text("Move to Trash", color = MaterialTheme.colorScheme.error) },
                    leadingContent = { Icon(Icons.Default.Delete, null, tint = MaterialTheme.colorScheme.error) },
                    modifier = Modifier.clickable {
                        onMoveToTrash(note)
                        showOverflowSheet = false
                    },
                )
                Spacer(Modifier.height(12.dp))
            }
        }
    }

    val activeConflict = conflictDialog
    if (activeConflict != null) {
        AlertDialog(
            onDismissRequest = { conflictDialog = null },
            title = {
                Text(
                    when (activeConflict) {
                        is SaveOutcome.ProtectedDraftConflict -> "Host Draft Active"
                        is SaveOutcome.RevisionConflict -> "Revision Conflict"
                        else -> "Save Conflict"
                    }
                )
            },
            text = {
                val msg = when (activeConflict) {
                    is SaveOutcome.ProtectedDraftConflict ->
                        "Another active draft (rev ${activeConflict.currentRevision}) is protected on the host. Save your changes as a new copy or reload the host note."
                    is SaveOutcome.RevisionConflict ->
                        "Host updated to revision ${activeConflict.currentRevision} (${activeConflict.currentTitle ?: "note"}). Reload host version or save yours as a separate copy."
                    else -> ""
                }
                Text(msg)
            },
            confirmButton = {
                Button(onClick = {
                    scope.launch {
                        onSaveCopy("$title (Conflict Copy)", latestContent)
                        conflictDialog = null
                    }
                }) { Text("Save as Copy") }
            },
            dismissButton = {
                TextButton(onClick = {
                    if (activeConflict is SaveOutcome.RevisionConflict && activeConflict.currentContent != null) {
                        currentRevision = activeConflict.currentRevision
                        title = activeConflict.currentTitle ?: title
                        latestContent = activeConflict.currentContent
                        val payload = JSONObject.quote(activeConflict.currentContent.toString())
                        val idLit = JSONObject.quote(note.id)
                        webViewRef?.evaluateJavascript(
                            "window.VaultorEditor && window.VaultorEditor.load($idLit, JSON.parse($payload), $editable);",
                            null,
                        )
                        saveStatus = "Reloaded rev $currentRevision"
                    }
                    conflictDialog = null
                }) { Text("Reload Host / Dismiss") }
            },
        )
    }
}

@Composable
private fun FormatToggle(
    label: String,
    active: Boolean,
    boldText: Boolean = false,
    onClick: () -> Unit,
) {
    val bg = if (active) MaterialTheme.colorScheme.primaryContainer else Color.Transparent
    val fg = if (active) MaterialTheme.colorScheme.onPrimaryContainer else MaterialTheme.colorScheme.onSurface
    Box(
        modifier = Modifier
            .clip(RoundedCornerShape(8.dp))
            .background(bg)
            .clickable(onClick = onClick)
            .padding(horizontal = 10.dp, vertical = 6.dp),
        contentAlignment = Alignment.Center,
    ) {
        Text(
            label,
            color = fg,
            style = MaterialTheme.typography.labelMedium,
            fontWeight = if (boldText || active) FontWeight.Bold else FontWeight.Medium,
        )
    }
}
