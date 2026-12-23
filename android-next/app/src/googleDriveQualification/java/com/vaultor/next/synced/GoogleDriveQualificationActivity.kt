package com.vaultor.next.synced

import android.app.Activity
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.result.IntentSenderRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.annotation.Keep
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.Button
import androidx.compose.material3.Checkbox
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.selection.toggleable
import androidx.compose.ui.Alignment
import androidx.compose.ui.semantics.Role
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.lifecycle.lifecycleScope
import com.google.android.gms.auth.api.identity.AuthorizationRequest
import com.google.android.gms.auth.api.identity.AuthorizationResult
import com.google.android.gms.auth.api.identity.Identity
import com.google.android.gms.common.api.Scope
import com.vaultor.next.BuildConfig
import com.vaultor.next.nativebridge.VaultorRust
import com.vaultor.next.ui.screens.CloudLibraryFixtureScreen
import com.vaultor.next.ui.screens.CloudSetupFrame
import java.io.File
import java.net.Proxy
import java.util.UUID
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONObject

private const val DRIVE_SCOPE = "https://www.googleapis.com/auth/drive"

@Keep
internal class GoogleDriveTransport(private val accessToken: String) {
    @Keep
    fun read(raw: String, limit: Int): ByteArray? {
        val url = raw.toHttpUrl()
        check(url.isHttps && url.host == "www.googleapis.com" && url.port == 443
                && url.username.isEmpty() && url.password.isEmpty() && url.fragment == null
                && limit in 0..1_048_576)
        val route = url.encodedPath
        check(route == "/drive/v3/about" || route == "/drive/v3/files"
                || FILE_ROUTE.matches(route))
        val request = Request.Builder().url(url).header("Authorization", "Bearer $accessToken").build()
        return client.newCall(request).execute().use { response ->
            if (response.code == 401) return@use null
            check(response.isSuccessful)
            val body = requireNotNull(response.body)
            check(body.contentLength() <= limit)
            val source = body.source()
            source.request(limit.toLong() + 1)
            check(source.buffer.size <= limit)
            source.readByteArray()
        }
    }

    private companion object {
        val FILE_ROUTE = Regex("/drive/v3/files/[A-Za-z0-9_-]{1,255}")
        val client = OkHttpClient.Builder().proxy(Proxy.NO_PROXY).retryOnConnectionFailure(false)
            .followRedirects(false).followSslRedirects(false)
            .connectTimeout(8, TimeUnit.SECONDS).callTimeout(25, TimeUnit.SECONDS).build()
    }
}

internal class GoogleDriveQualificationActivity : ComponentActivity() {
    private data class Folder(val id: String, val name: String)
    private val session = UUID.randomUUID().toString()
    private var lease = 0L
    private var savedName by mutableStateOf<String?>(null)
    private var consent by mutableStateOf(false)
    private var busy by mutableStateOf(false)
    private var opened by mutableStateOf(false)
    private var error by mutableStateOf("")
    private var trail by mutableStateOf<List<Folder>>(emptyList())
    private var folders by mutableStateOf<List<Folder>>(emptyList())
    private var more by mutableStateOf(false)
    private var listed by mutableStateOf(false)
    private var connectionNotice by mutableStateOf("")

    private val approval = registerForActivityResult(ActivityResultContracts.StartIntentSenderForResult()) { result ->
        if (isFinishing) return@registerForActivityResult
        if (result.resultCode != Activity.RESULT_OK || !consent) {
            busy = false
            if (opened) reportConnection("Google Drive sign-in cancelled.") else finish()
        } else {
            runCatching { Identity.getAuthorizationClient(this).getAuthorizationResultFromIntent(result.data) }
                .onSuccess(::accept)
                .onFailure { busy = false; reportConnection("Could not complete Google Drive sign-in.") }
        }
    }

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        lease = intent.getLongExtra("lease", 0L)
        if (!BuildConfig.DEBUG || !BuildConfig.GOOGLE_DRIVE_QUALIFICATION || lease == 0L ||
            !runCatching { VaultorRust.nativeGoogleDriveAvailable() }.getOrDefault(false)) {
            finish()
            return
        }
        consent = state?.getBoolean("acknowledged") == true
        lifecycleScope.launch {
            try {
                val saved = request(JSONObject().put("op", "saved"))
                if (!saved.isNull("name")) savedName = saved.getString("name")
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                error = "Could not check for a saved library."
            }
        }
        setContent {
            MaterialTheme {
                if (opened) {
                    CloudLibraryFixtureScreen(lease, session, onBack = ::close, openGitHub = {}, openOnEntry = true,
                        nativeReader = { payload -> request(JSONObject().put("op", "library").put("request", JSONObject(payload))) },
                        reconnect = { consent = true; connect() }, reconnecting = busy, connectionNotice = connectionNotice,
                        reconnectDisclosure = "Google grants access across your Drive. Vaultor opens files only inside the folder you chose.",
                    )
                } else CloudSetupFrame(onExit = ::finish) {
                    BackHandler(onBack = ::finish)
                    LazyColumn(Modifier.fillMaxSize().padding(16.dp),
                        verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        item { Text(if (trail.isEmpty()) "Connect to Google Drive" else "Choose a folder", style = MaterialTheme.typography.titleLarge) }
                        if (trail.isEmpty()) item {
                            savedName?.let { name ->
                                Text(name)
                                Button(enabled = !busy, onClick = { launchDriveOperation {
                                    request(JSONObject().put("op", "openSaved"))
                                    opened = true
                                } }) { Text("Open saved library") }
                            }
                            Row(Modifier.toggleable(consent, enabled = !busy, role = Role.Checkbox, onValueChange = { consent = it }),
                                verticalAlignment = Alignment.CenterVertically) {
                                Checkbox(checked = consent, onCheckedChange = null, enabled = !busy)
                                Text("I understand Google grants access across my Drive. Vaultor opens files only in the folder I choose.")
                            }
                            if (savedName == null) {
                                Button(onClick = ::connect, enabled = consent && !busy) { Text("Connect Google Drive") }
                            } else {
                                TextButton(onClick = ::connect, enabled = consent && !busy) { Text("Connect Google Drive") }
                            }
                        } else {
                            item {
                                Text(trail.joinToString(" / ") { it.name })
                                if (trail.size > 1) TextButton(enabled = !busy, onClick = { launchDriveOperation { list(trail.dropLast(1)) } }) {
                                    Text("Parent folder")
                                }
                            }
                            items(folders, key = { it.id }) { folder ->
                                TextButton(enabled = !busy, onClick = { launchDriveOperation { list(trail + folder) } }) { Text(folder.name) }
                            }
                            if (!listed && !busy) item {
                                TextButton(onClick = { launchDriveOperation { list(trail) } }) { Text("Retry listing") }
                            }
                            if (more) item {
                                TextButton(enabled = !busy, onClick = { launchDriveOperation { list(trail, true) } }) { Text("More folders") }
                            }
                            item {
                                Button(enabled = !busy && listed, onClick = { launchDriveOperation {
                                    try {
                                        request(JSONObject().put("op", "select").put("folder", trail.last().id))
                                        opened = true
                                    } catch (failure: Exception) {
                                        trail = emptyList()
                                        folders = emptyList()
                                        throw failure
                                    }
                                } }) { Text("Open library") }
                            }
                        }
                        if (busy) item { Text("Connecting or loading folders…") }
                        if (error.isNotEmpty()) item { Text(error, color = MaterialTheme.colorScheme.error) }
                    }
                }
            }
        }
    }

    override fun onSaveInstanceState(outState: Bundle) {
        outState.putBoolean("acknowledged", consent)
        super.onSaveInstanceState(outState)
    }

    private fun connect() {
        if (!consent || busy) return
        busy = true
        reportConnection("")
        val request = AuthorizationRequest.builder().setRequestedScopes(listOf(Scope(DRIVE_SCOPE))).build()
        Identity.getAuthorizationClient(this).authorize(request)
            .addOnSuccessListener(this) { result ->
                if (isFinishing) return@addOnSuccessListener
                val resolution = result.pendingIntent
                if (result.hasResolution() && resolution != null) {
                    runCatching { approval.launch(IntentSenderRequest.Builder(resolution.intentSender).build()) }
                        .onFailure { busy = false; reportConnection("Could not open Google Drive approval.") }
                } else accept(result)
            }.addOnFailureListener(this) {
                busy = false
                reportConnection("Could not start Google Drive sign-in.")
            }
    }

    private fun accept(result: AuthorizationResult) {
        busy = false
        val token = result.accessToken
        val scopes = result.grantedScopes
        if (!consent || token.isNullOrBlank() || scopes.toSet() != setOf(DRIVE_SCOPE)) {
            reportConnection("Google Drive consent was incomplete.")
            return
        }
        launchDriveOperation {
            val resultView = request(JSONObject().put("op", "connect")
                .put("scopes", scopes.joinToString(" ")).put("acknowledged", true)
                .put("reconnect", opened), GoogleDriveTransport(token))
            if (opened) {
                connectionNotice = "Account reconnected. Refresh files when you’re ready."
                return@launchDriveOperation
            }
            val root = Folder(resultView.getString("root"), "My Drive")
            listed = false
            trail = listOf(root)
            list(trail)
        }
    }

    private fun reportConnection(notice: String) {
        if (opened) connectionNotice = notice else error = notice
    }

    private fun launchDriveOperation(block: suspend () -> Unit) {
        if (busy) return
        busy = true
        error = ""
        lifecycleScope.launch {
            try { block() }
            catch (cancelled: CancellationException) { throw cancelled }
            catch (_: Exception) {
                reportConnection(if (opened) "Could not reconnect to the original account and folder. Saved files remain on this device."
                    else "Google Drive could not complete this step. Saved files remain on this device.")
            }
            finally { busy = false }
        }
    }

    private suspend fun list(nextTrail: List<Folder>, next: Boolean = false) {
        val result = request(JSONObject().put("op", "folders").put("parent", nextTrail.last().id).put("next", next))
        val rows = result.getJSONArray("folders")
        val page = List(rows.length()) { index ->
            val row = rows.getJSONObject(index)
            Folder(row.getString("id"), row.getString("name"))
        }
        folders = if (next) folders + page else page
        trail = nextTrail
        more = result.getBoolean("more")
        listed = true
    }

    private suspend fun request(action: JSONObject, wire: GoogleDriveTransport? = null): JSONObject =
        withContext(Dispatchers.IO) {
            val db = File(noBackupFilesDir, "google-drive-qualification.sqlite")
            val raw = VaultorRust.nativeGoogleDrive(lease, db.absolutePath, session, action.toString(), wire)
            VaultorRust.unwrapOk(raw).optJSONObject("ok") ?: JSONObject()
        }

    private fun close() {
        if (!busy) finish()
    }

    override fun onDestroy() {
        if (isFinishing && lease != 0L) {
            CoroutineScope(Dispatchers.IO).launch {
                runCatching { request(JSONObject().put("op", "disconnect")) }
            }
        }
        super.onDestroy()
    }
}
