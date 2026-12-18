package com.vaultor.next.ui.screens

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp

internal enum class SyncedStorage(val wire: String, val label: String) {
    GitHub("github", "GitHub"),
    GoogleDrive("googleDrive", "Google Drive"),
    OneDrive("oneDrive", "OneDrive"),
}

@Composable
internal fun SyncedLibraryStoragePicker(
    available: List<SyncedStorage>,
    selected: SyncedStorage?,
    choose: (SyncedStorage) -> Unit,
) {
    Column(Modifier.selectableGroup()) {
        Text("Choose where to sync")
        for (provider in available) {
            val checked = provider == selected
            Row(
                Modifier.fillMaxWidth().selectable(checked, role = Role.RadioButton, onClick = { choose(provider) }),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                RadioButton(selected = checked, onClick = null)
                Text(provider.label)
            }
        }
    }
}
