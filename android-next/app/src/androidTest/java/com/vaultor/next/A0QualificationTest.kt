package com.vaultor.next

import android.app.ActivityManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.ServiceConnection
import android.net.Uri
import android.os.Bundle
import android.os.Debug
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.Message
import android.os.Messenger
import android.os.SystemClock
import android.util.Log
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.vaultor.next.gateway.LocalWorkspaceGateway
import com.vaultor.next.gateway.ResourceFilter
import com.vaultor.next.gateway.SaveOutcome
import com.vaultor.next.hosting.VaultorHostService
import com.vaultor.next.linked.SafProbe
import com.vaultor.next.nativebridge.VaultorRust
import com.vaultor.next.writing.VaultorWritingService
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import java.io.ByteArrayInputStream
import java.io.File
import java.net.URL
import java.security.KeyStore
import java.security.cert.CertificateFactory
import java.util.UUID
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import javax.net.ssl.HttpsURLConnection
import javax.net.ssl.SSLContext
import javax.net.ssl.TrustManagerFactory

@RunWith(AndroidJUnit4::class)
class A0QualificationTest {
    private val context: Context
        get() = InstrumentationRegistry.getInstrumentation().targetContext

    @Test
    fun localSearchReturnsReadableAtomicityExcerpt() {
        val dir = File(context.cacheDir, "r2-search-${UUID.randomUUID()}")
        val gateway = LocalWorkspaceGateway(dir)
        try {
            gateway.createLocalWorkspace("Search fixture")
            val note = gateway.createNote("Transactions", null)
            val body = JSONObject("""{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"😀 Atomicity protects a transaction. Atomicity is essential."}]}]}""")
            val saved = gateway.saveNote(note.id, note.revision, UUID.randomUUID().toString(), 1,
                UUID.randomUUID().toString(), note.title, body)
            assertTrue(saved is SaveOutcome.Saved)
            val result = gateway.listNotes(ResourceFilter(query = "atomicity")).single()
            val excerpt = requireNotNull(result.snippet)
            assertEquals(note.id, result.id)
            assertTrue(excerpt.text.contains("protects a transaction"))
            assertEquals(listOf("Atomicity", "Atomicity"), excerpt.matches.map { excerpt.text.substring(it) })
            assertTrue(gateway.listNotes(ResourceFilter(query = "unmatched")).isEmpty())
        } finally {
            gateway.close()
            dir.deleteRecursively()
        }
    }

    @Test
    fun a0_s1_rust_sqlite_workspace_roundtrip_and_fts5() {
        val dir = File(context.filesDir, "a0-s1-${UUID.randomUUID()}").apply { mkdirs() }
        try {
            val t0 = SystemClock.elapsedRealtime()
            val opened = VaultorRust.unwrapOk(VaultorRust.nativeOpenWorkspace(dir.absolutePath))
                .getJSONObject("ok")
            val handle = opened.getLong("handle")
            assertTrue(handle > 0)
            val openMs = SystemClock.elapsedRealtime() - t0

            // Create note & commit canonical corpus note 0
            val corpusRaw = InstrumentationRegistry.getInstrumentation().context.assets
                .open("canonical-note-corpus-v1.json").bufferedReader().use { it.readText() }
            val corpus = JSONObject(corpusRaw)
            val canonical = corpus.getJSONArray("notes").getJSONObject(0)

            val created = VaultorRust.unwrapOk(
                VaultorRust.nativeWorkspaceRequest(
                    handle,
                    JSONObject().put("kind", "createNote").put("title", "Corpus Test").put("collection", JSONObject.NULL).toString(),
                )
            ).getJSONObject("ok")
            val noteId = created.getString("id")

            val token = UUID.randomUUID().toString()
            VaultorRust.unwrapOk(
                VaultorRust.nativeWorkspaceRequest(
                    handle,
                    JSONObject()
                        .put("kind", "draft")
                        .put("id", noteId)
                        .put("baseRevision", 1)
                        .put("token", token)
                        .put("sequence", 1)
                        .put("title", "Canonical Android Test")
                        .put("content", canonical.getJSONObject("content"))
                        .toString(),
                )
            )
            val committed = VaultorRust.unwrapOk(
                VaultorRust.nativeWorkspaceRequest(
                    handle,
                    JSONObject()
                        .put("kind", "commitDraft")
                        .put("id", noteId)
                        .put("revision", 1)
                        .put("proof", JSONObject().put("token", token).put("sequence", 1))
                        .toString(),
                )
            ).getJSONObject("ok")
            assertEquals(2L, committed.getLong("revision"))

            // FTS5 search
            val search = VaultorRust.unwrapOk(
                VaultorRust.nativeWorkspaceRequest(
                    handle,
                    JSONObject()
                        .put("kind", "search")
                        .put(
                            "options",
                            JSONObject()
                                .put("query", "Canonical")
                                .put("content", true)
                                .put("collection", JSONObject.NULL)
                                .put("order", "title")
                                .put("view", "library"),
                        )
                        .put("limit", 10)
                        .toString(),
                )
            ).getJSONObject("ok")
            assertEquals(1, search.getJSONArray("items").length())

            // Close and reopen to verify SQLite WAL durability
            VaultorRust.nativeCloseWorkspace(handle)
            val reopened = VaultorRust.unwrapOk(VaultorRust.nativeOpenWorkspace(dir.absolutePath))
                .getJSONObject("ok")
            val handle2 = reopened.getLong("handle")
            val readBack = VaultorRust.unwrapOk(
                VaultorRust.nativeWorkspaceRequest(
                    handle2,
                    JSONObject().put("kind", "read").put("id", noteId).toString(),
                )
            ).getJSONObject("ok")
            assertEquals("Canonical Android Test", readBack.getString("title"))
            assertEquals(2L, readBack.getLong("revision"))
            VaultorRust.nativeCloseWorkspace(handle2)
            Log.i("VaultorA0", "A0-S1 PASS openMs=$openMs")
        } finally {
            dir.deleteRecursively()
        }
    }

    @Test
    fun a0_s4_harper_isolated_writing_service_and_pss_reclaim() {
        val intent = Intent(context, VaultorWritingService::class.java)
        var serviceMessenger: Messenger? = null
        val boundLatch = CountDownLatch(1)
        val conn = object : ServiceConnection {
            override fun onServiceConnected(name: ComponentName?, service: IBinder?) {
                serviceMessenger = Messenger(service)
                boundLatch.countDown()
            }
            override fun onServiceDisconnected(name: ComponentName?) {}
        }
        assertTrue(context.bindService(intent, conn, Context.BIND_AUTO_CREATE))
        assertTrue("Writing service did not bind", boundLatch.await(10, TimeUnit.SECONDS))

        fun callService(what: Int, bundle: Bundle = Bundle()): Bundle {
            val latch = CountDownLatch(1)
            var replyBundle = Bundle()
            val replyMessenger = Messenger(object : Handler(Looper.getMainLooper()) {
                override fun handleMessage(msg: Message) {
                    replyBundle = msg.data
                    latch.countDown()
                }
            })
            val m = Message.obtain(null, what)
            m.data = bundle
            m.replyTo = replyMessenger
            serviceMessenger!!.send(m)
            assertTrue("Service call $what timed out", latch.await(20, TimeUnit.SECONDS))
            return replyBundle
        }

        val beforeCheck = callService(VaultorWritingService.MSG_PING_MEMORY)
        val pid = beforeCheck.getInt(VaultorWritingService.KEY_PID)
        val baselinePssKb = beforeCheck.getInt(VaultorWritingService.KEY_PSS_KB)

        val checkDoc = JSONObject()
            .put("type", "doc")
            .put(
                "content",
                JSONArray().put(
                    JSONObject()
                        .put("type", "paragraph")
                        .put("content", JSONArray().put(JSONObject().put("type", "text").put("text", "This is an misspelled sentence with an error."))),
                ),
            )
        val req = JSONObject()
            .put("noteId", "test-note")
            .put("documentRevision", 1)
            .put("checkEpoch", 1)
            .put("mode", "essential")
            .put("dialect", "american")
            .put("content", checkDoc)
        val t0 = SystemClock.elapsedRealtime()
        val resBundle = callService(
            VaultorWritingService.MSG_CHECK,
            Bundle().apply { putString(VaultorWritingService.KEY_PAYLOAD, req.toString()) },
        )
        val coldCheckMs = SystemClock.elapsedRealtime() - t0
        val activePssKb = resBundle.getInt(VaultorWritingService.KEY_PSS_KB)
        val ok = VaultorRust.unwrapOk(resBundle.getString(VaultorWritingService.KEY_RESULT)!!).getJSONObject("ok")
        assertTrue("Expected Harper lints on misspelled input", ok.getJSONArray("lints").length() > 0)

        val tWarm1 = SystemClock.elapsedRealtime()
        val warmParaRes = callService(
            VaultorWritingService.MSG_CHECK,
            Bundle().apply { putString(VaultorWritingService.KEY_PAYLOAD, req.put("checkEpoch", 2).toString()) },
        )
        val warmParaMs = SystemClock.elapsedRealtime() - tWarm1
        VaultorRust.unwrapOk(warmParaRes.getString(VaultorWritingService.KEY_RESULT)!!)

        val bigParas = JSONArray()
        for (i in 0 until 40) {
            bigParas.put(
                JSONObject()
                    .put("type", "paragraph")
                    .put("content", JSONArray().put(JSONObject().put("type", "text").put("text", "Paragraph $i contains an misspeled phrase with a error."))),
            )
        }
        val fullReq = JSONObject(req.toString())
            .put("checkEpoch", 3)
            .put("content", JSONObject().put("type", "doc").put("content", bigParas))
        val tWarmFull = SystemClock.elapsedRealtime()
        val warmFullRes = callService(
            VaultorWritingService.MSG_CHECK,
            Bundle().apply { putString(VaultorWritingService.KEY_PAYLOAD, fullReq.toString()) },
        )
        val warmFullMs = SystemClock.elapsedRealtime() - tWarmFull
        val warmFullOk = VaultorRust.unwrapOk(warmFullRes.getString(VaultorWritingService.KEY_RESULT)!!).getJSONObject("ok")
        assertTrue("Expected lints on 40-paragraph warm check", warmFullOk.getJSONArray("lints").length() >= 40)

        // Shutdown & verify process termination reclaims 100% of Harper static PSS
        callService(VaultorWritingService.MSG_SHUTDOWN)
        context.unbindService(conn)
        val am = context.getSystemService(ActivityManager::class.java)
        var stillAlive = true
        val killDeadline = SystemClock.elapsedRealtime() + 3_000
        while (SystemClock.elapsedRealtime() < killDeadline) {
            stillAlive = am.runningAppProcesses?.any { it.pid == pid } == true
            if (!stillAlive) break
            Thread.sleep(100)
        }
        assertFalse("Isolated :writing process (pid=$pid) must exit after shutdown", stillAlive)

        val uiMem = Debug.MemoryInfo()
        Debug.getMemoryInfo(uiMem)
        Log.i(
            "VaultorA0",
            "A0-S4 PASS pid=$pid coldCheckMs=$coldCheckMs warmParaMs=$warmParaMs warmFullMs=$warmFullMs baselinePssKb=$baselinePssKb activePssKb=$activePssKb uiPssKb=${uiMem.totalPss}",
        )
    }

    @Test
    fun a0_s5_android_host_service_tls_and_clean_stop() {
        val wsDir = File(context.filesDir, "a0-s5-${UUID.randomUUID()}").apply { mkdirs() }
        val intent = Intent(context, VaultorHostService::class.java)
        context.startForegroundService(intent)

        var service: VaultorHostService? = null
        val latch = CountDownLatch(1)
        val conn = object : ServiceConnection {
            override fun onServiceConnected(name: ComponentName?, binder: IBinder?) {
                service = (binder as VaultorHostService.LocalBinder).service()
                latch.countDown()
            }
            override fun onServiceDisconnected(name: ComponentName?) {}
        }
        assertTrue(context.bindService(intent, conn, Context.BIND_AUTO_CREATE))
        assertTrue(latch.await(10, TimeUnit.SECONDS))

        try {
            val status = service!!.startHosting(wsDir.absolutePath, "127.0.0.1:0")
            val addr = status.getString("address")
            val hostId = status.getString("hostId")
            val caPem = File(status.getString("caPemPath")).readBytes()
            val accessDir = File(context.noBackupFilesDir, "host-access")
            assertFalse("Plaintext ca-key.pem must not exist", File(accessDir, "ca-key.pem").exists())
            assertTrue("Keystore sealed ca-key-v2.enc must exist", File(accessDir, "ca-key-v2.enc").exists())

            // Verify pinned HTTPS connection from client to Android Host
            val cf = CertificateFactory.getInstance("X.509")
            val cert = cf.generateCertificate(ByteArrayInputStream(caPem))
            val ks = KeyStore.getInstance(KeyStore.getDefaultType()).apply {
                load(null, null)
                setCertificateEntry("ca", cert)
            }
            val tmf = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm()).apply { init(ks) }
            val ssl = SSLContext.getInstance("TLS").apply { init(null, tmf.trustManagers, null) }

            val con = URL("https://$addr/api/access/host").openConnection() as HttpsURLConnection
            con.sslSocketFactory = ssl.socketFactory
            con.connectTimeout = 5000
            con.readTimeout = 5000
            assertEquals(200, con.responseCode)
            val body = JSONObject(con.inputStream.bufferedReader().use { it.readText() })
            assertEquals(hostId, body.getString("hostId"))
            assertEquals("vaultor-next/1", body.getString("protocol"))
            con.disconnect()

            service!!.stopHostingSync()
            Log.i("VaultorA0", "A0-S5 PASS addr=$addr hostId=$hostId")
        } finally {
            runCatching { context.unbindService(conn) }
            wsDir.deleteRecursively()
        }
    }

    @Test
    fun a0_s6_saf_probe_checks_revision_and_atomic_write() {
        val file = File(context.cacheDir, "a0-s6-linked.md")
        file.writeText("# Linked Note\n\nOriginal line\n")
        val providerCacheDir = File(InstrumentationRegistry.getInstrumentation().context.cacheDir, "test-saf-provider")
        providerCacheDir.deleteRecursively()
        try {
            val fileUri = Uri.fromFile(file)
            val fileInfo = SafProbe.inspect(context, fileUri)
            assertTrue(fileInfo.supportsWrite)
            assertTrue(fileInfo.supportsSafeExplicitSave)

            // Real ContentResolver SAF provider semantics with FLAG_SUPPORTS_WRITE
            val rwUri = TestSafDocumentsProvider.uriFor(TestSafDocumentsProvider.DOC_RW)
            val rwInfo = SafProbe.inspect(context, rwUri)
            assertTrue("SAF rw doc must support write", rwInfo.supportsWrite)
            assertTrue("SAF rw doc must support explicit Save", rwInfo.supportsSafeExplicitSave)

            val updated = SafProbe.writeChecked(context, rwUri, rwInfo.sha256, "# Linked Note\n\nEdited safely via SAF ${UUID.randomUUID()}\n".toByteArray())
            assertNotEquals(rwInfo.sha256, updated.sha256)

            // Stale revision must fail
            var rejected = false
            try {
                SafProbe.writeChecked(context, rwUri, rwInfo.sha256, "Overwrite".toByteArray())
            } catch (_: IllegalArgumentException) {
                rejected = true
            }
            assertTrue("Stale SHA revision must be rejected", rejected)

            // Read-only SAF provider doc must downgrade safely and refuse write
            val roUri = TestSafDocumentsProvider.uriFor(TestSafDocumentsProvider.DOC_RO)
            val roInfo = SafProbe.inspect(context, roUri)
            assertFalse("Read-only SAF doc must not report write", roInfo.supportsWrite)
            assertFalse("Read-only SAF doc must refuse explicit Save", roInfo.supportsSafeExplicitSave)
            assertNotNull(roInfo.refusalReason)
            var roRejected = false
            try {
                SafProbe.writeChecked(context, roUri, roInfo.sha256, "Mutate read-only".toByteArray())
            } catch (_: IllegalArgumentException) {
                roRejected = true
            }
            assertTrue("Read-only SAF doc write must fail", roRejected)

            Log.i("VaultorA0", "A0-S6 PASS rwSha=${updated.sha256.take(8)} roReason=${roInfo.refusalReason}")
        } finally {
            file.delete()
            providerCacheDir.deleteRecursively()
        }
    }
}
