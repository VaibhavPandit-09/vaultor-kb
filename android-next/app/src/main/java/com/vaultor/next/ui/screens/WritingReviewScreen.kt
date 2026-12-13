package com.vaultor.next.ui.screens

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Spellcheck
import androidx.compose.material3.Button
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FilterChipDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.vaultor.next.ui.components.StatusTone
import com.vaultor.next.ui.components.VaultorDestinationHeader
import com.vaultor.next.ui.components.VaultorEmptyState
import com.vaultor.next.ui.components.VaultorStatusBadge
import com.vaultor.next.ui.theme.LocalVaultorColors
import com.vaultor.next.writing.WritingLint
import com.vaultor.next.writing.WritingSuggestion

enum class WritingFilterCategory(val label: String) {
    All("All"),
    Spelling("Spelling"),
    Grammar("Grammar"),
    Style("Style");

    fun matches(lint: WritingLint): Boolean = when (this) {
        All -> true
        Spelling -> lint.kind.contains("spell", ignoreCase = true)
        Style -> lint.kind.contains("style", ignoreCase = true) || lint.kind.contains("enhance", ignoreCase = true)
        Grammar -> !lint.kind.contains("spell", ignoreCase = true) && !lint.kind.contains("style", ignoreCase = true)
    }
}

@Composable
fun ReviewWritingScreen(
    noteTitle: String,
    lints: List<WritingLint>,
    busy: Boolean,
    truncated: Boolean,
    snapshotStale: Boolean,
    errorMsg: String?,
    dialectLabel: String,
    onRecheck: () -> Unit,
    onApplySuggestion: (WritingLint, WritingSuggestion) -> Unit,
    onIgnoreLint: (WritingLint) -> Unit,
    onAddWord: (WritingLint) -> Unit,
    onShowInNote: (WritingLint) -> Unit,
    onBack: () -> Unit,
) {
    BackHandler(onBack = onBack)
    val c = LocalVaultorColors.current
    var category by remember { mutableStateOf(WritingFilterCategory.All) }

    val ordered = remember(lints) {
        lints.sortedWith(compareBy({ it.blockPath.toIntOrNull() ?: Int.MAX_VALUE }, { it.utf16Start }))
    }
    val visible = remember(ordered, category) { ordered.filter { category.matches(it) } }

    Scaffold(
        containerColor = c.canvas,
        topBar = {
            VaultorDestinationHeader(
                title = "Review writing",
                workspaceName = noteTitle,
                statusLabel = if (busy) "Analyzing…" else "${ordered.size} findings · $dialectLabel",
                statusTone = if (ordered.isEmpty() && !busy) StatusTone.Success else StatusTone.Accent,
                navigationIcon = {
                    IconButton(onClick = onBack) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Back to note", tint = c.primaryText)
                    }
                },
                actions = {
                    IconButton(onClick = onRecheck, enabled = !busy) {
                        Icon(Icons.Default.Refresh, contentDescription = "Recheck note", tint = c.primaryText)
                    }
                },
            )
        },
    ) { padding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
                .navigationBarsPadding(),
        ) {
            if (busy) {
                LinearProgressIndicator(Modifier.fillMaxWidth(), color = c.accent)
            }
            if (snapshotStale) {
                Surface(
                    color = c.warningContainer,
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 16.dp, vertical = 6.dp)
                        .clip(RoundedCornerShape(10.dp)),
                ) {
                    Row(
                        Modifier.padding(12.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text("Note edited — rechecking findings.", style = MaterialTheme.typography.bodySmall, color = c.warning, modifier = Modifier.weight(1f))
                        TextButton(onClick = onRecheck) { Text("Recheck") }
                    }
                }
            }
            if (errorMsg != null) {
                VaultorStatusBadge(
                    label = errorMsg,
                    tone = StatusTone.Error,
                    modifier = Modifier.padding(horizontal = 16.dp, vertical = 6.dp),
                    onClick = onRecheck,
                )
            }

            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .horizontalScroll(rememberScrollState())
                    .padding(horizontal = 16.dp, vertical = 6.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                WritingFilterCategory.entries.forEach { cat ->
                    val count = ordered.count { cat.matches(it) }
                    FilterChip(
                        selected = category == cat,
                        onClick = { category = cat },
                        colors = FilterChipDefaults.filterChipColors(
                            selectedContainerColor = c.accentContainer,
                            selectedLabelColor = c.onAccentContainer,
                        ),
                        label = { Text("${cat.label} ($count)") },
                    )
                }
            }

            if (truncated) {
                Text(
                    "Showing partial first 100 findings. Fix top suggestions and recheck for remaining blocks.",
                    style = MaterialTheme.typography.labelMedium,
                    color = c.secondaryText,
                    modifier = Modifier.padding(horizontal = 16.dp, vertical = 4.dp),
                )
            }

            LazyColumn(
                modifier = Modifier.fillMaxSize(),
                contentPadding = PaddingValues(horizontal = 16.dp, vertical = 8.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                if (visible.isEmpty() && !busy) {
                    item(key = "wr:empty") {
                        VaultorEmptyState(
                            icon = Icons.Default.CheckCircle,
                            title = if (ordered.isEmpty()) "No issues found" else "No findings in ${category.label}",
                            message = if (ordered.isEmpty()) {
                                "Offline Harper review completed for $dialectLabel."
                            } else {
                                "Switch back to All to review other categories."
                            },
                            primaryLabel = "Return to note",
                            onPrimaryClick = onBack,
                        )
                    }
                }
                items(visible, key = { "${it.id}:${it.contextHash}:${it.blockPath}:${it.utf16Start}" }) { lint ->
                    Surface(
                        color = c.contentSurface,
                        shape = RoundedCornerShape(12.dp),
                        modifier = Modifier
                            .fillMaxWidth()
                            .border(1.dp, c.divider, RoundedCornerShape(12.dp)),
                    ) {
                        Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                VaultorStatusBadge(
                                    label = lint.kind.ifBlank { "Grammar" },
                                    tone = if (lint.kind.contains("spell", true)) StatusTone.Error else StatusTone.Accent,
                                )
                                TextButton(onClick = { onShowInNote(lint) }) {
                                    Text("Show in note")
                                }
                            }
                            Text(
                                text = "\"${lint.problemText}\"",
                                style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold),
                                color = c.primaryText,
                            )
                            Text(
                                text = lint.message,
                                style = MaterialTheme.typography.bodySmall,
                                color = c.secondaryText,
                            )
                            if (lint.suggestions.isNotEmpty()) {
                                Row(
                                    modifier = Modifier.horizontalScroll(rememberScrollState()),
                                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                                ) {
                                    lint.suggestions.forEachIndexed { idx, sug ->
                                        if (idx == 0) {
                                            Button(onClick = { onApplySuggestion(lint, sug) }) {
                                                Text("Apply: ${sug.displayLabel()}")
                                            }
                                        } else {
                                            OutlinedButton(onClick = { onApplySuggestion(lint, sug) }) {
                                                Text(sug.displayLabel())
                                            }
                                        }
                                    }
                                }
                            }
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                TextButton(onClick = { onIgnoreLint(lint) }) { Text("Ignore") }
                                if (lint.problemText.isNotBlank() && !lint.problemText.contains(' ')) {
                                    TextButton(onClick = { onAddWord(lint) }) { Text("Add word") }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}
