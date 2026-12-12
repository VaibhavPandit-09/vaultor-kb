package com.vaultor.next.ui

import android.annotation.SuppressLint
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.webkit.JavascriptInterface
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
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
import androidx.compose.material.icons.automirrored.filled.LibraryBooks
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
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.webkit.WebViewAssetLoader
import com.vaultor.next.hosting.VaultorHostService
import com.vaultor.next.nativebridge.VaultorRust
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.util.UUID

data class NoteSummary(
    val id: String,
    val title: String,
    val updatedAt: String,
    val revision: Long,
)

data class OpenNoteState(
    val id: String,
    val title: String,
    val content: JSONObject,
    val revision: Long,
    val saveStatus: String = "Saved on this device",
    val editable: Boolean = true,
)

enum class AppTab(val label: String) {
    Home("Home"),
    Library("Library"),
    Highlights("Highlights"),
    More("More"),
}

enum class ThemeMode(val label: String, val jsName: String) {
    Light("Light", "light"),
    Dark("Dark", "dark"),
    Oled("OLED", "oled"),
}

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

class LocalWorkspaceStore(private val baseDir: File) {
    private var handle: Long = 0L
    var currentWorkspaceName: String = "Local Workspace"
        private set
    var currentWorkspacePath: String = ""
        private set

    fun openWorkspace(name: String): List<NoteSummary> {
        close()
        val folder = File(baseDir, name)
        val opened = VaultorRust.unwrapOk(VaultorRust.nativeOpenWorkspace(folder.absolutePath))
            .getJSONObject("ok")
        handle = opened.getLong("handle")
        currentWorkspaceName = folder.name
        currentWorkspacePath = opened.getJSONObject("snapshot").getString("path")
        return listNotes()
    }

    fun listWorkspaces(): List<String> {
        val dirs = baseDir.listFiles { f -> f.isDirectory }?.map { it.name }?.sorted() ?: emptyList()
        return if (dirs.isEmpty()) listOf("Personal") else dirs
    }

    fun listNotes(query: String = "", maxItems: Int = 2000): List<NoteSummary> {
        check(handle != 0L) { "Workspace not open" }
        val out = mutableListOf<NoteSummary>()
        var cursor: Any = JSONObject.NULL
        while (out.size < maxItems) {
            val req = if (query.isBlank()) {
                JSONObject()
                    .put("kind", "list")
                    .put("collection", JSONObject.NULL)
                    .put("cursor", cursor)
                    .put("limit", 100)
            } else {
                JSONObject()
                    .put("kind", "search")
                    .put(
                        "options",
                        JSONObject()
                            .put("query", query)
                            .put("content", true)
                            .put("collection", JSONObject.NULL)
                            .put("order", "updated")
                            .put("view", "library")
                    )
                    .put("cursor", cursor)
                    .put("limit", 100)
            }
            val res = VaultorRust.unwrapOk(VaultorRust.nativeWorkspaceRequest(handle, req.toString()))
                .getJSONObject("ok")
            val items = res.optJSONArray("items") ?: JSONArray()
            for (i in 0 until items.length()) {
                val row = items.getJSONObject(i)
                out.add(
                    NoteSummary(
                        id = row.getString("id"),
                        title = row.getString("title"),
                        updatedAt = row.optString("updatedAt", ""),
                        revision = row.optLong("revision", 1L),
                    )
                )
            }
            if (res.isNull("next") || !res.has("next") || items.length() == 0) break
            cursor = res.get("next")
        }
        return out
    }

    fun createNote(title: String): OpenNoteState {
        check(handle != 0L) { "Workspace not open" }
        val req = JSONObject()
            .put("kind", "createNote")
            .put("title", title.ifBlank { "Untitled note" })
            .put("collection", JSONObject.NULL)
        val created = VaultorRust.unwrapOk(VaultorRust.nativeWorkspaceRequest(handle, req.toString()))
            .getJSONObject("ok")
        return readNote(created.getString("id"))
    }

    fun readNote(id: String): OpenNoteState {
        check(handle != 0L) { "Workspace not open" }
        val req = JSONObject().put("kind", "read").put("id", id)
        val note = VaultorRust.unwrapOk(VaultorRust.nativeWorkspaceRequest(handle, req.toString()))
            .getJSONObject("ok")
        return OpenNoteState(
            id = note.getString("id"),
            title = note.getString("title"),
            content = note.getJSONObject("content"),
            revision = note.getLong("revision"),
        )
    }

    fun saveDraftAndCommit(
        id: String,
        baseRevision: Long,
        token: String,
        sequence: Long,
        title: String,
        content: JSONObject,
    ): Long {
        check(handle != 0L) { "Workspace not open" }
        val draftReq = JSONObject()
            .put("kind", "draft")
            .put("id", id)
            .put("baseRevision", baseRevision)
            .put("token", token)
            .put("sequence", sequence)
            .put("title", title)
            .put("content", content)
        VaultorRust.unwrapOk(VaultorRust.nativeWorkspaceRequest(handle, draftReq.toString()))

        val commitReq = JSONObject()
            .put("kind", "commitDraft")
            .put("id", id)
            .put("revision", baseRevision)
            .put("proof", JSONObject().put("token", token).put("sequence", sequence))
        val committed = VaultorRust.unwrapOk(VaultorRust.nativeWorkspaceRequest(handle, commitReq.toString()))
            .getJSONObject("ok")
        return committed.getLong("revision")
    }

    fun close() {
        if (handle != 0L) {
            VaultorRust.nativeCloseWorkspace(handle)
            handle = 0L
        }
    }
}

class MainActivity : ComponentActivity() {
    private lateinit var store: LocalWorkspaceStore

    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
        val wsRoot = File(filesDir, "workspaces").apply { mkdirs() }
        store = LocalWorkspaceStore(wsRoot)

        setContent {
            var theme by remember { mutableStateOf(ThemeMode.Light) }
            val scheme = when (theme) {
                ThemeMode.Light -> lightColorScheme()
                ThemeMode.Dark -> darkColorScheme()
                ThemeMode.Oled -> darkColorScheme(
                    background = Color.Black,
                    surface = Color(0xFF0A0A0D),
                    surfaceVariant = Color(0xFF14151A),
                )
            }
            MaterialTheme(colorScheme = scheme) {
                VaultorNextApp(
                    store = store,
                    theme = theme,
                    onThemeChange = { theme = it },
                )
            }
        }
    }

    override fun onDestroy() {
        store.close()
        super.onDestroy()
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun VaultorNextApp(
    store: LocalWorkspaceStore,
    theme: ThemeMode,
    onThemeChange: (ThemeMode) -> Unit,
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var tab by remember { mutableStateOf(AppTab.Library) }
    var workspaceNames by remember { mutableStateOf(store.listWorkspaces()) }
    var activeWorkspace by remember { mutableStateOf(workspaceNames.first()) }
    var workspaceReady by remember { mutableStateOf(false) }
    var notes by remember { mutableStateOf<List<NoteSummary>>(emptyList()) }
    var searchQuery by remember { mutableStateOf("") }
    var openNote by remember { mutableStateOf<OpenNoteState?>(null) }
    var showNewWorkspaceDialog by remember { mutableStateOf(false) }
    var showWorkspacePicker by remember { mutableStateOf(false) }
    var newWorkspaceName by remember { mutableStateOf("") }
    var hostRunning by remember { mutableStateOf(false) }
    var statusMessage by remember { mutableStateOf<String?>(null) }

    LaunchedEffect(activeWorkspace) {
        workspaceReady = false
        withContext(Dispatchers.IO) {
            notes = store.openWorkspace(activeWorkspace)
            workspaceNames = store.listWorkspaces()
        }
        workspaceReady = true
    }

    LaunchedEffect(searchQuery) {
        if (store.currentWorkspacePath.isNotEmpty()) {
            withContext(Dispatchers.IO) {
                notes = store.listNotes(searchQuery)
            }
        }
    }

    val currentOpen = openNote
    if (currentOpen != null) {
        NoteEditorScreen(
            note = currentOpen,
            theme = theme,
            onBack = {
                openNote = null
                scope.launch(Dispatchers.IO) { notes = store.listNotes(searchQuery) }
            },
            onSave = { title, contentJson ->
                val token = UUID.randomUUID().toString()
                val newRev = withContext(Dispatchers.IO) {
                    store.saveDraftAndCommit(
                        id = currentOpen.id,
                        baseRevision = currentOpen.revision,
                        token = token,
                        sequence = 1L,
                        title = title,
                        content = contentJson,
                    )
                }
                openNote = currentOpen.copy(
                    title = title,
                    content = contentJson,
                    revision = newRev,
                    saveStatus = "Saved on this device",
                )
            },
        )
        return
    }

    Scaffold(
        topBar = {
            TopAppBar(
                title = {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        modifier = Modifier
                            .clip(RoundedCornerShape(8.dp))
                            .clickable { showWorkspacePicker = true }
                            .padding(horizontal = 6.dp, vertical = 4.dp),
                    ) {
                        Text(
                            text = activeWorkspace,
                            style = MaterialTheme.typography.titleMedium,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                        Spacer(Modifier.width(4.dp))
                        Icon(Icons.Default.ArrowDropDown, contentDescription = "Switch workspace")
                    }
                },
                actions = {
                    AssistChip(
                        modifier = Modifier.let { if (workspaceReady) it.testTag("workspace_ready") else it },
                        onClick = { showWorkspacePicker = true },
                        label = { Text("On device", style = MaterialTheme.typography.labelSmall) },
                    )
                    Spacer(Modifier.width(8.dp))
                },
            )
        },
        floatingActionButton = {
            if ((tab == AppTab.Home || tab == AppTab.Library) && workspaceReady) {
                FloatingActionButton(
                    modifier = Modifier.testTag("fab_new_note"),
                    onClick = {
                        scope.launch {
                            val created = withContext(Dispatchers.IO) {
                                store.createNote("Note ${notes.size + 1}")
                            }
                            openNote = created
                        }
                    },
                ) {
                    Icon(Icons.Default.Add, contentDescription = "New note")
                }
            }
        },
        bottomBar = {
            NavigationBar {
                AppTab.entries.forEach { dest ->
                    NavigationBarItem(
                        selected = tab == dest,
                        onClick = { tab = dest },
                        icon = {
                            Icon(
                                when (dest) {
                                    AppTab.Home -> Icons.Default.Home
                                    AppTab.Library -> Icons.AutoMirrored.Filled.LibraryBooks
                                    AppTab.Highlights -> Icons.Default.Star
                                    AppTab.More -> Icons.Default.MoreHoriz
                                },
                                contentDescription = dest.label,
                            )
                        },
                        label = { Text(dest.label) },
                    )
                }
            }
        },
    ) { padding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding),
        ) {
            if (statusMessage != null) {
                Text(
                    text = statusMessage!!,
                    color = MaterialTheme.colorScheme.primary,
                    style = MaterialTheme.typography.bodySmall,
                    modifier = Modifier.padding(horizontal = 16.dp, vertical = 4.dp),
                )
            }
            when (tab) {
                AppTab.Home, AppTab.Library -> {
                    OutlinedTextField(
                        value = searchQuery,
                        onValueChange = { searchQuery = it },
                        placeholder = { Text("Search notes (FTS5)") },
                        singleLine = true,
                        leadingIcon = { Icon(Icons.Default.Search, contentDescription = null) },
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 16.dp, vertical = 8.dp),
                    )
                    LazyColumn(
                        modifier = Modifier
                            .fillMaxSize()
                            .testTag("library_list"),
                        contentPadding = PaddingValues(bottom = 88.dp),
                    ) {
                        items(notes, key = { it.id }) { item ->
                            ListItem(
                                headlineContent = {
                                    Text(
                                        item.title,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                },
                                supportingContent = {
                                    Text("Rev ${item.revision} · ${item.updatedAt}")
                                },
                                modifier = Modifier.clickable {
                                    scope.launch {
                                        openNote = withContext(Dispatchers.IO) {
                                            store.readNote(item.id)
                                        }
                                    }
                                },
                            )
                            HorizontalDivider()
                        }
                    }
                }
                AppTab.Highlights -> {
                    Box(Modifier.fillMaxSize().padding(24.dp), contentAlignment = Alignment.Center) {
                        Text(
                            "Highlights browser scheduled for Milestone A5 (uses shared Rust highlights index).",
                            style = MaterialTheme.typography.bodyMedium,
                        )
                    }
                }
                AppTab.More -> {
                    Column(
                        modifier = Modifier
                            .fillMaxSize()
                            .padding(16.dp),
                        verticalArrangement = Arrangement.spacedBy(12.dp),
                    ) {
                        Text("Appearance", style = MaterialTheme.typography.titleMedium)
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            ThemeMode.entries.forEach { mode ->
                                FilterChip(
                                    selected = theme == mode,
                                    onClick = { onThemeChange(mode) },
                                    label = { Text(mode.label) },
                                )
                            }
                        }
                        HorizontalDivider()
                        Text("Android Workspace Hosting (Off by default)", style = MaterialTheme.typography.titleMedium)
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.SpaceBetween,
                            modifier = Modifier.fillMaxWidth(),
                        ) {
                            Text(if (hostRunning) "Hosting service active" else "Hosting stopped")
                            Switch(
                                checked = hostRunning,
                                onCheckedChange = { enable ->
                                    val intent = Intent(context, VaultorHostService::class.java)
                                    if (enable) {
                                        context.startForegroundService(intent)
                                        statusMessage = "Host foreground service started"
                                    } else {
                                        context.startService(intent.apply { action = VaultorHostService.ACTION_STOP })
                                        statusMessage = "Host foreground service stopped"
                                    }
                                    hostRunning = enable
                                },
                            )
                        }
                        Button(onClick = { showNewWorkspaceDialog = true }) {
                            Text("Create new local workspace")
                        }
                    }
                }
            }
        }
    }

    if (showWorkspacePicker) {
        AlertDialog(
            onDismissRequest = { showWorkspacePicker = false },
            title = { Text("Local workspaces") },
            text = {
                Column {
                    workspaceNames.forEach { name ->
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clickable {
                                    activeWorkspace = name
                                    showWorkspacePicker = false
                                }
                                .padding(vertical = 10.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            RadioButton(selected = name == activeWorkspace, onClick = null)
                            Spacer(Modifier.width(8.dp))
                            Text(name)
                        }
                    }
                }
            },
            confirmButton = {
                TextButton(onClick = {
                    showWorkspacePicker = false
                    showNewWorkspaceDialog = true
                }) { Text("New workspace") }
            },
            dismissButton = {
                TextButton(onClick = { showWorkspacePicker = false }) { Text("Close") }
            },
        )
    }

    if (showNewWorkspaceDialog) {
        AlertDialog(
            onDismissRequest = { showNewWorkspaceDialog = false },
            title = { Text("Create local workspace") },
            text = {
                OutlinedTextField(
                    value = newWorkspaceName,
                    onValueChange = { newWorkspaceName = it },
                    label = { Text("Workspace name") },
                    singleLine = true,
                )
            },
            confirmButton = {
                TextButton(onClick = {
                    val clean = newWorkspaceName.trim().replace(Regex("[^a-zA-Z0-9_-]"), "_")
                    if (clean.isNotEmpty()) {
                        activeWorkspace = clean
                        newWorkspaceName = ""
                        showNewWorkspaceDialog = false
                    }
                }) { Text("Create") }
            },
            dismissButton = {
                TextButton(onClick = { showNewWorkspaceDialog = false }) { Text("Cancel") }
            },
        )
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun NoteEditorScreen(
    note: OpenNoteState,
    theme: ThemeMode,
    onBack: () -> Unit,
    onSave: suspend (String, JSONObject) -> Unit,
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var title by remember(note.id) { mutableStateOf(note.title) }
    var editable by remember(note.id) { mutableStateOf(note.editable) }
    var saveStatus by remember(note.id, note.revision) { mutableStateOf(note.saveStatus) }
    var latestContent by remember(note.id) { mutableStateOf(note.content) }
    var webViewRef by remember { mutableStateOf<WebView?>(null) }
    var webReady by remember { mutableStateOf(false) }
    var showColorSheet by remember { mutableStateOf<String?>(null) }
    var lastHighlight by remember { mutableStateOf("yellow") }
    var lastTextColor by remember { mutableStateOf("blue") }
    var pendingSaveVersion by remember { mutableStateOf(0) }

    LaunchedEffect(pendingSaveVersion) {
        if (pendingSaveVersion > 0) {
            delay(450)
            saveStatus = "Saving…"
            runCatching { onSave(title, latestContent) }
                .onSuccess { saveStatus = "Saved on this device" }
                .onFailure { saveStatus = "Save failed: ${it.message}" }
        }
    }

    BackHandler {
        scope.launch {
            if (pendingSaveVersion > 0) {
                runCatching { onSave(title, latestContent) }
            }
            onBack()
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

    Scaffold(
        topBar = {
            TopAppBar(
                navigationIcon = {
                    IconButton(onClick = {
                        scope.launch {
                            if (pendingSaveVersion > 0) {
                                runCatching { onSave(title, latestContent) }
                            }
                            onBack()
                        }
                    }) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Back")
                    }
                },
                title = {
                    Column {
                        OutlinedTextField(
                            value = title,
                            onValueChange = {
                                title = it
                                saveStatus = "Pending save"
                                pendingSaveVersion++
                            },
                            singleLine = true,
                            textStyle = MaterialTheme.typography.titleMedium,
                            modifier = Modifier.fillMaxWidth(),
                        )
                        Text(saveStatus, style = MaterialTheme.typography.labelSmall)
                    }
                },
                actions = {
                    IconButton(onClick = {
                        editable = !editable
                        webViewRef?.evaluateJavascript("window.VaultorEditor && window.VaultorEditor.setEditable($editable);", null)
                    }) {
                        Icon(
                            if (editable) Icons.Default.Visibility else Icons.Default.Edit,
                            contentDescription = if (editable) "Switch to reading mode" else "Switch to editing mode",
                        )
                    }
                },
            )
        },
        bottomBar = {
            if (editable) {
                Surface(tonalElevation = 3.dp, modifier = Modifier.imePadding()) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .horizontalScroll(rememberScrollState())
                            .padding(horizontal = 8.dp, vertical = 4.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(4.dp),
                    ) {
                        val cmd: (String, String?) -> Unit = { name, arg ->
                            val argLit = if (arg == null) "null" else JSONObject.quote(arg)
                            webViewRef?.evaluateJavascript("window.VaultorEditor && window.VaultorEditor.command('$name', $argLit);", null)
                        }
                        IconButton(onClick = { cmd("undo", null) }) { Icon(Icons.AutoMirrored.Filled.Undo, "Undo") }
                        IconButton(onClick = { cmd("redo", null) }) { Icon(Icons.AutoMirrored.Filled.Redo, "Redo") }
                        TextButton(onClick = { cmd("bold", null) }) { Text("B", fontWeight = FontWeight.Bold) }
                        TextButton(onClick = { cmd("italic", null) }) { Text("I") }
                        TextButton(onClick = { cmd("underline", null) }) { Text("U") }
                        TextButton(onClick = { cmd("strike", null) }) { Text("S") }
                        TextButton(onClick = { cmd("code", null) }) { Text("</>") }
                        TextButton(onClick = { cmd("heading", "2") }) { Text("H2") }
                        TextButton(onClick = { cmd("bulletList", null) }) { Text("• List") }
                        TextButton(onClick = { cmd("taskList", null) }) { Text("☑ Task") }
                        AssistChip(
                            onClick = { cmd("highlight", lastHighlight) },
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
                            onClick = { cmd("textColor", lastTextColor) },
                            label = { Text("A") },
                            trailingIcon = {
                                Icon(
                                    Icons.Default.ArrowDropDown,
                                    contentDescription = "Choose font color",
                                    modifier = Modifier.clickable { showColorSheet = "textColor" },
                                )
                            },
                        )
                    }
                }
            }
        },
    ) { padding ->
        AndroidView(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
                .testTag("editor_webview"),
            factory = { ctx ->
                val loader = WebViewAssetLoader.Builder()
                    .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(ctx))
                    .build()
                WebView(ctx).apply {
                    @SuppressLint("SetJavaScriptEnabled")
                    settings.javaScriptEnabled = true
                    settings.allowFileAccess = false
                    settings.allowContentAccess = false
                    settings.mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
                    webViewClient = object : WebViewClient() {
                        override fun shouldInterceptRequest(
                            view: WebView?,
                            request: WebResourceRequest,
                        ): WebResourceResponse? {
                            if (request.url.host == "appassets.androidplatform.net") {
                                return loader.shouldInterceptRequest(request.url)
                            }
                            return WebResourceResponse("text/plain", "utf-8", null)
                        }

                        override fun shouldOverrideUrlLoading(
                            view: WebView?,
                            request: WebResourceRequest,
                        ): Boolean = true
                    }
                    addJavascriptInterface(object {
                        @JavascriptInterface
                        fun postMessage(raw: String) {
                            val msg = runCatching { JSONObject(raw) }.getOrNull() ?: return
                            when (msg.optString("type")) {
                                "ready" -> post { webReady = true }
                                "changed" -> {
                                    val doc = msg.optJSONObject("content") ?: return
                                    post {
                                        latestContent = doc
                                        saveStatus = "Draft pending"
                                        pendingSaveVersion++
                                    }
                                }
                                "contentError" -> post {
                                    editable = false
                                    saveStatus = "Unsupported content — read-only"
                                }
                            }
                        }
                    }, "VaultorEditorHost")
                    loadUrl("https://appassets.androidplatform.net/assets/editor.html")
                    webViewRef = this
                }
            },
        )
    }

    if (showColorSheet != null) {
        val isHighlight = showColorSheet == "highlight"
        val presets = if (isHighlight) HIGHLIGHT_PRESETS else TEXT_PRESETS
        ModalBottomSheet(onDismissRequest = { showColorSheet = null }) {
            Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                Text(
                    if (isHighlight) "Highlight color" else "Font color",
                    style = MaterialTheme.typography.titleMedium,
                )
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
                                    val method = if (isHighlight) "highlight" else "textColor"
                                    webViewRef?.evaluateJavascript(
                                        "window.VaultorEditor && window.VaultorEditor.command('$method', '$name');",
                                        null,
                                    )
                                    showColorSheet = null
                                },
                        )
                    }
                }
                TextButton(onClick = {
                    val method = if (isHighlight) "highlight" else "textColor"
                    webViewRef?.evaluateJavascript("window.VaultorEditor && window.VaultorEditor.command('$method', null);", null)
                    showColorSheet = null
                }) {
                    Text(if (isHighlight) "Remove highlight" else "Remove font color")
                }
                Spacer(Modifier.height(16.dp))
            }
        }
    }
}
