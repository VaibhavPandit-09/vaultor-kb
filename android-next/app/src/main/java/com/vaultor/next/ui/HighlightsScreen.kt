package com.vaultor.next.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Edit
import androidx.compose.material.icons.filled.Search
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.vaultor.next.gateway.HighlightHit
import com.vaultor.next.gateway.HighlightListResult
import com.vaultor.next.gateway.WorkspaceGateway
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

private val HIGHLIGHT_SWATCHES = mapOf(
    "yellow" to Color(0xFFFDE68A),
    "green" to Color(0xFFBBF7D0),
    "blue" to Color(0xFFBFDBFE),
    "red" to Color(0xFFFECACA),
    "orange" to Color(0xFFFED7AA),
    "purple" to Color(0xFFE9D5FF),
    "pink" to Color(0xFFFBCFE8),
    "gray" to Color(0xFFE5E7EB),
)

@Composable
fun HighlightsScreen(
    gateway: WorkspaceGateway,
    workspaceKey: String,
    canWrite: Boolean,
    onOpenHighlight: (HighlightHit) -> Unit,
) {
    val scope = rememberCoroutineScope()
    var query by remember { mutableStateOf("") }
    var selectedColor by remember { mutableStateOf<String?>(null) }
    var data by remember { mutableStateOf(HighlightListResult(emptyList(), emptyList(), emptyMap())) }
    var loading by remember { mutableStateOf(false) }
    var aliasEditColor by remember { mutableStateOf<String?>(null) }
    var aliasDraft by remember { mutableStateOf("") }
    var errorMsg by remember { mutableStateOf<String?>(null) }

    fun reload() {
        loading = true
        errorMsg = null
        scope.launch {
            runCatching {
                withContext(Dispatchers.IO) {
                    gateway.queryHighlights(query, listOfNotNull(selectedColor), null)
                }
            }.onSuccess {
                data = it
            }.onFailure {
                errorMsg = it.message
            }
            loading = false
        }
    }

    LaunchedEffect(workspaceKey, query, selectedColor) {
        reload()
    }

    Column(Modifier.fillMaxSize()) {
        OutlinedTextField(
            value = query,
            onValueChange = { query = it },
            placeholder = { Text("Search highlights across notes") },
            singleLine = true,
            leadingIcon = { Icon(Icons.Default.Search, contentDescription = null) },
            modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp),
        )

        Row(
            Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(horizontal = 16.dp),
            horizontalArrangement = Arrangement.spacedBy(6.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            FilterChip(
                selected = selectedColor == null,
                onClick = { selectedColor = null },
                label = { Text("All (${data.items.size})") },
            )
            data.facets.forEach { f ->
                val label = f.alias?.takeIf { it.isNotBlank() } ?: f.color.replaceFirstChar { it.uppercase() }
                val swatch = HIGHLIGHT_SWATCHES[f.color] ?: Color(0xFFFDE68A)
                FilterChip(
                    selected = selectedColor == f.color,
                    onClick = { selectedColor = if (selectedColor == f.color) null else f.color },
                    leadingIcon = {
                        Box(Modifier.size(10.dp).clip(CircleShape).background(swatch))
                    },
                    label = { Text("$label (${f.count})") },
                )
            }
            if (canWrite) {
                IconButton(onClick = {
                    val col = selectedColor ?: data.facets.firstOrNull()?.color ?: "yellow"
                    aliasEditColor = col
                    aliasDraft = data.aliases[col].orEmpty()
                }) {
                    Icon(Icons.Default.Edit, contentDescription = "Rename color alias")
                }
            }
        }

        if (loading) {
            LinearProgressIndicator(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp))
        }
        if (errorMsg != null) {
            Text(
                errorMsg!!,
                color = MaterialTheme.colorScheme.error,
                style = MaterialTheme.typography.bodySmall,
                modifier = Modifier.padding(horizontal = 16.dp, vertical = 4.dp),
            )
        }

        LazyColumn(
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(bottom = 88.dp),
        ) {
            if (data.items.isEmpty() && !loading) {
                item {
                    Text(
                        "No managed highlights found. Select text in any note and apply a highlight color to index it here.",
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.padding(16.dp),
                    )
                }
            }
            items(data.items, key = { "${it.resourceId}:${it.highlightId}:${it.occurrenceIdx}" }) { hit ->
                val swatch = HIGHLIGHT_SWATCHES[hit.color] ?: Color(0xFFFDE68A)
                val alias = data.aliases[hit.color]
                ListItem(
                    headlineContent = { Text(hit.excerpt, maxLines = 2, overflow = TextOverflow.Ellipsis) },
                    supportingContent = {
                        Text(
                            "${hit.resourceTitle} · ${alias ?: hit.color}",
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    },
                    leadingContent = {
                        Box(Modifier.size(14.dp).clip(CircleShape).background(swatch))
                    },
                    modifier = Modifier.clickable { onOpenHighlight(hit) },
                )
                HorizontalDivider()
            }
        }
    }

    val editingColor = aliasEditColor
    if (editingColor != null) {
        AlertDialog(
            onDismissRequest = { aliasEditColor = null },
            title = { Text("Color Alias (${editingColor})") },
            text = {
                OutlinedTextField(
                    value = aliasDraft,
                    onValueChange = { aliasDraft = it },
                    label = { Text("Meaning label (e.g. Architecture, Risk)") },
                    singleLine = true,
                )
            },
            confirmButton = {
                Button(onClick = {
                    scope.launch {
                        runCatching {
                            withContext(Dispatchers.IO) { gateway.setHighlightAlias(editingColor, aliasDraft) }
                        }.onSuccess {
                            aliasEditColor = null
                            reload()
                        }.onFailure {
                            aliasEditColor = null
                            errorMsg = it.message
                        }
                    }
                }) { Text("Save") }
            },
            dismissButton = { TextButton(onClick = { aliasEditColor = null }) { Text("Cancel") } },
        )
    }
}
