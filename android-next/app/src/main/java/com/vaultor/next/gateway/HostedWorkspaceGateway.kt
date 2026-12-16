package com.vaultor.next.gateway

import android.content.Context
import android.util.Base64
import com.vaultor.next.offline.CachedRemoteNote
import com.vaultor.next.offline.OfflineSyncStore
import com.vaultor.next.offline.PendingSyncOp
import com.vaultor.next.security.KeystoreSealedStore
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.io.File
import java.io.IOException
import java.net.InetAddress
import java.net.URI
import java.net.URL
import java.net.URLEncoder
import java.security.KeyStore
import java.security.MessageDigest
import java.security.SecureRandom
import java.security.cert.CertPathValidatorException
import java.security.cert.CertificateException
import java.security.cert.CertificateFactory
import java.security.cert.X509Certificate
import java.util.UUID
import javax.net.ssl.HostnameVerifier
import javax.net.ssl.HttpsURLConnection
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLException
import javax.net.ssl.SSLPeerUnverifiedException
import javax.net.ssl.TrustManager
import javax.net.ssl.TrustManagerFactory
import javax.net.ssl.X509TrustManager

data class PairedHostProfile(
    val hostId: String,
    val label: String,
    val baseUrl: String,
    val caPem: String,
    val fingerprint: String,
    val token: String,
)

/** Unauthenticated probe result ONLY. Does NOT establish trust or store authority. */
data class CandidateHostProbe(
    val baseUrl: String,
    val candidateHostId: String,
    val candidateFingerprint: String,
    val candidateCaPem: String,
    val protocol: String,
) {
    val untrustedCandidateOnly: Boolean = true
}

data class PendingPairing(
    val id: String,
    val secret: String,
    val code: String,
    val baseUrl: String,
    val hostId: String,
    val caPem: String,
    val fingerprint: String,
    val nonce: String,
)

/** Parsed out-of-band Vaultor pairing QR (`vaultor-next:{...}`). */
data class PairingQrCode(
    val address: String,
    val hostId: String,
    val fingerprint: String,
) {
    companion object {
        fun parse(input: String, nowEpochSeconds: Long = System.currentTimeMillis() / 1000L): PairingQrCode {
            val prefix = "vaultor-next:"
            require(input.length <= 512 && input.startsWith(prefix)) { "This is not a Vaultor Next pairing QR." }
            val json = runCatching { JSONObject(input.removePrefix(prefix)) }
                .getOrElse { throw IllegalArgumentException("This pairing QR is malformed.") }
            require(json.optInt("v", -1) == 1) { "This pairing QR version is unsupported." }
            val expires = json.opt("expires")
            val expiryVal = (expires as? Number)?.toLong()
                ?: throw IllegalArgumentException("This pairing QR is missing expiry.")
            require(expiryVal in nowEpochSeconds..(nowEpochSeconds + 330L)) {
                "This pairing QR expired. Show a new code on the host."
            }
            val hostId = json.optString("hostId")
            val fingerprint = HostedWorkspaceGateway.normalizeFingerprint(json.optString("fingerprint"))
            val address = HostedWorkspaceGateway.normalizeHostOrigin(json.optString("address"))
            require(
                json.length() == 5 &&
                    runCatching { UUID.fromString(hostId).toString() == hostId }.getOrDefault(false),
            ) {
                "This pairing QR is malformed."
            }
            return PairingQrCode(address = address, hostId = hostId, fingerprint = fingerprint)
        }
    }
}

class HostConnectionSecurityException(message: String, cause: Throwable? = null) : SecurityException(message, cause)

internal class PairingRequestEndedException(message: String) : IllegalStateException(message)

class HostAuthorizationRevokedException(val httpStatus: Int, message: String) : IllegalStateException(message)

/**
 * Keystore AES-256-GCM sealed paired host credential store (`AtomicFile`).
 * Automatically seals & removes any legacy unencrypted v1 JSON file if present.
 */
class HostProfileStore(private val context: Context) {
    private val sealedStore = KeystoreSealedStore(File(context.noBackupFilesDir, "paired-hosts-v2.enc"))
    private val legacyPlaintextFile: File
        get() = File(context.noBackupFilesDir, "paired-hosts-v1.json")

    @Synchronized
    fun list(): List<PairedHostProfile> {
        migrateLegacyPlaintextIfNeeded()
        val raw = runCatching { sealedStore.readText() }.getOrNull() ?: return emptyList()
        val arr = runCatching { JSONArray(raw) }.getOrNull() ?: return emptyList()
        return List(arr.length()) { i ->
            val o = arr.getJSONObject(i)
            PairedHostProfile(
                hostId = o.getString("hostId"),
                label = o.optString("label", o.getString("baseUrl")),
                baseUrl = o.getString("baseUrl"),
                caPem = o.getString("caPem"),
                fingerprint = o.getString("fingerprint"),
                token = o.getString("token"),
            )
        }
    }

    @Synchronized
    fun upsert(profile: PairedHostProfile) {
        val clean = profile.copy(
            baseUrl = HostedWorkspaceGateway.normalizeHostOrigin(profile.baseUrl),
            fingerprint = HostedWorkspaceGateway.normalizeFingerprint(profile.fingerprint),
        )
        require(clean.token.isNotBlank()) { "Refusing to store a host profile without credential token" }
        val next = list().filterNot { it.hostId == clean.hostId } + clean
        writeAll(next)
    }

    @Synchronized
    fun remove(hostId: String) {
        val remaining = list().filterNot { it.hostId == hostId }
        if (remaining.isEmpty()) {
            sealedStore.clear()
        } else {
            writeAll(remaining)
        }
    }

    private fun writeAll(profiles: List<PairedHostProfile>) {
        val arr = JSONArray()
        profiles.forEach { p ->
            arr.put(
                JSONObject()
                    .put("hostId", p.hostId)
                    .put("label", p.label)
                    .put("baseUrl", p.baseUrl)
                    .put("caPem", p.caPem)
                    .put("fingerprint", p.fingerprint)
                    .put("token", p.token),
            )
        }
        sealedStore.writeText(arr.toString())
    }

    private fun migrateLegacyPlaintextIfNeeded() {
        val legacy = legacyPlaintextFile
        if (!legacy.exists()) return
        val raw = runCatching { legacy.readText() }.getOrNull()
        val migrated = if (!sealedStore.exists() && !raw.isNullOrBlank()) {
            runCatching {
                val arr = JSONArray(raw)
                List(arr.length()) { i ->
                    val o = arr.getJSONObject(i)
                    val caPem = o.getString("caPem")
                    val fp = HostedWorkspaceGateway.normalizeFingerprint(o.getString("fingerprint"))
                    HostedWorkspaceGateway.parseAndVerifyCaCertificate(caPem, fp)
                    PairedHostProfile(
                        hostId = o.getString("hostId"),
                        label = o.optString("label", o.getString("baseUrl")),
                        baseUrl = HostedWorkspaceGateway.normalizeHostOrigin(o.getString("baseUrl")),
                        caPem = caPem,
                        fingerprint = fp,
                        token = o.getString("token"),
                    )
                }
            }.getOrNull()
        } else {
            null
        }
        if (migrated != null && migrated.isNotEmpty()) {
            writeAll(migrated)
        }
        legacy.delete()
    }
}

/**
 * Authenticated, CA-pinned + strict SAN/hostname verified client against `/api/next/v2` multi-workspace hosts.
 */
class HostedWorkspaceGateway(private val offlineStore: OfflineSyncStore? = null) : WorkspaceGateway {
    private var profile: PairedHostProfile? = null
    private val random = SecureRandom()
    var onAuthorizationRevoked: ((hostId: String, status: Int) -> Unit)? = null

    override var activeWorkspace: WorkspaceDescriptor? = null
        private set

    companion object {
        private val HEX_64 = Regex("[a-f0-9]{64}")

        /**
         * Distinguishes certificate/trust/hostname pin verification failures (strictly security fatal)
         * from ordinary network transport drops (EOFException / socket reset during TLS handshake),
         * allowing offline queueing on mid-connection drops without ever weakening certificate pinning.
         */
        fun isSecurityOrIdentitySslFailure(error: Throwable): Boolean {
            var cur: Throwable? = error
            while (cur != null) {
                when (cur) {
                    is HostConnectionSecurityException,
                    is HostAuthorizationRevokedException,
                    is CertificateException,
                    is CertPathValidatorException,
                    is SSLPeerUnverifiedException -> return true
                }
                val msg = cur.message.orEmpty().lowercase()
                if (msg.contains("trust anchor") ||
                    msg.contains("certpath") ||
                    msg.contains("certificate") ||
                    msg.contains("hostname") ||
                    msg.contains("fingerprint") ||
                    msg.contains("unverified")
                ) {
                    return true
                }
                cur = cur.cause
            }
            return false
        }

        fun normalizeFingerprint(input: String): String {
            val normalized = input.trim().replace(":", "").replace(" ", "").lowercase()
            if (!HEX_64.matches(normalized)) {
                throw HostConnectionSecurityException("Enter the 64-character SHA-256 CA fingerprint shown on the host.")
            }
            return normalized
        }

        fun normalizeHostOrigin(input: String): String {
            val u = runCatching { URI(input.trim()) }.getOrElse {
                throw HostConnectionSecurityException("Enter a valid HTTPS host address, such as https://192.168.1.20:8443.")
            }
            val host = u.host ?: throw HostConnectionSecurityException("Host URL is missing hostname or IP.")
            val valid = isAllowedHostAddress(host)
            require(
                valid &&
                    u.scheme == "https" &&
                    u.rawUserInfo == null &&
                    u.rawQuery == null &&
                    u.rawFragment == null &&
                    (u.rawPath.isNullOrEmpty() || u.rawPath == "/") &&
                    (u.port == -1 || u.port in 1..65535),
            ) {
                throw HostConnectionSecurityException("Use a bare HTTPS private/LAN or localhost host URL.")
            }
            return if (u.port == -1) "https://$host" else "https://$host:${u.port}"
        }

        private fun isAllowedHostAddress(host: String): Boolean {
            if (host == "localhost") {
                return runCatching {
                    InetAddress.getAllByName(host).all { it.isLoopbackAddress }
                }.getOrDefault(false)
            }
            val ipv4 = host.split('.').mapNotNull { it.toIntOrNull() }
            if (ipv4.size == 4 && ipv4.all { it in 0..255 }) {
                return ipv4[0] == 10 ||
                    ipv4[0] == 127 ||
                    (ipv4[0] == 192 && ipv4[1] == 168) ||
                    (ipv4[0] == 172 && ipv4[1] in 16..31)
            }
            // Also allow LAN / Tailscale / local DNS hostnames verified strictly against TLS SAN
            return host.matches(Regex("[A-Za-z0-9.-]+")) && !host.startsWith('.') && !host.endsWith('.')
        }

        fun sha256Hex(bytes: ByteArray): String =
            MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }

        fun parseAndVerifyCaCertificate(caPem: String, expectedFingerprint: String): X509Certificate {
            val cert = runCatching {
                CertificateFactory.getInstance("X.509")
                    .generateCertificate(ByteArrayInputStream(caPem.toByteArray(Charsets.UTF_8))) as X509Certificate
            }.getOrElse {
                throw HostConnectionSecurityException("Host CA certificate PEM is malformed.", it)
            }
            cert.checkValidity()
            if (cert.basicConstraints < 0) {
                throw HostConnectionSecurityException("Host authority certificate is not a valid CA.")
            }
            runCatching { cert.verify(cert.publicKey) }.getOrElse {
                throw HostConnectionSecurityException("Host CA certificate self-signature is invalid.", it)
            }
            val actualFp = sha256Hex(cert.encoded)
            if (!actualFp.equals(expectedFingerprint, ignoreCase = true)) {
                throw HostConnectionSecurityException("Host CA fingerprint mismatch ($actualFp != $expectedFingerprint).")
            }
            return cert
        }
    }

    /**
     * Unauthenticated candidate discovery ONLY (`/api/access/host`).
     * Does NOT grant trust, store credentials, or bypass fingerprint verification.
     */
    fun probeCandidateHost(baseUrl: String): CandidateHostProbe {
        val clean = normalizeHostOrigin(baseUrl)
        var observedRoot: X509Certificate? = null
        // Enrollment-only TLS observer: sends zero credentials, zero document data, and never persists trust.
        val captureTm = arrayOf<TrustManager>(object : X509TrustManager {
            override fun checkClientTrusted(chain: Array<X509Certificate>, authType: String) {
                throw HostConnectionSecurityException("Client trust is unsupported.")
            }

            override fun checkServerTrusted(chain: Array<X509Certificate>, authType: String) {
                if (chain.isEmpty() || chain.size > 6) {
                    throw HostConnectionSecurityException("Invalid host certificate chain length (${chain.size}).")
                }
                observedRoot = chain.last()
            }

            override fun getAcceptedIssuers(): Array<X509Certificate> = emptyArray()
        })
        val ssl = SSLContext.getInstance("TLS").apply { init(null, captureTm, random) }
        val uri = URI(clean)
        val conn = (URL("$clean/api/access/host").openConnection() as HttpsURLConnection).apply {
            sslSocketFactory = ssl.socketFactory
            instanceFollowRedirects = false
            // Still enforce leaf SAN hostname verification even during discovery probe!
            hostnameVerifier = HostnameVerifier { _, session ->
                HttpsURLConnection.getDefaultHostnameVerifier().verify(uri.host, session)
            }
            connectTimeout = 5000
            readTimeout = 5000
        }
        val code = conn.responseCode
        if (code in 300..399) {
            conn.disconnect()
            throw HostConnectionSecurityException("Host redirects are refused.")
        }
        val raw = runCatching {
            (if (code in 200..299) conn.inputStream else conn.errorStream).bufferedReader().use { it.readText() }
        }.getOrDefault("")
        conn.disconnect()
        if (code != 200) {
            throw HostConnectionSecurityException("Host discovery failed ($code).")
        }
        val desc = JSONObject(raw)
        val candidateHostId = desc.optString("hostId")
        if (!runCatching { UUID.fromString(candidateHostId).toString() == candidateHostId }.getOrDefault(false)) {
            throw HostConnectionSecurityException("Host descriptor returned an invalid hostId.")
        }
        val declaredFp = normalizeFingerprint(desc.getString("fingerprint"))
        val root = observedRoot ?: throw HostConnectionSecurityException("Host TLS chain missing root authority.")
        val observedFp = sha256Hex(root.encoded)
        if (!observedFp.equals(declaredFp, ignoreCase = true)) {
            throw HostConnectionSecurityException("Candidate host CA fingerprint disagrees with TLS chain ($observedFp != $declaredFp).")
        }
        val b64 = Base64.encodeToString(root.encoded, Base64.NO_WRAP).chunked(64).joinToString("\n")
        val pem = "-----BEGIN CERTIFICATE-----\n$b64\n-----END CERTIFICATE-----\n"
        // Validate self-signed CA properties immediately
        parseAndVerifyCaCertificate(pem, observedFp)
        return CandidateHostProbe(
            baseUrl = clean,
            candidateHostId = candidateHostId,
            candidateFingerprint = observedFp,
            candidateCaPem = pem,
            protocol = desc.optString("protocol", ""),
        )
    }

    /**
     * Trusted pairing initiation requiring an out-of-band verified SHA-256 CA fingerprint
     * (from desktop Settings -> Hosting or a signed Pairing QR).
     */
    fun enrollWithVerifiedFingerprint(
        baseUrl: String,
        expectedFingerprint: String,
        label: String,
        expectedHostId: String? = null,
    ): PendingPairing {
        val verifiedFp = normalizeFingerprint(expectedFingerprint)
        val cleanLabel = label.trim().ifBlank { "Vaultor Android Next" }.take(64)
        val candidate = probeCandidateHost(baseUrl)
        if (!candidate.candidateFingerprint.equals(verifiedFp, ignoreCase = true)) {
            throw HostConnectionSecurityException(
                "Host identity differs from the CA fingerprint you verified (${candidate.candidateFingerprint.take(12)} != ${verifiedFp.take(12)}).",
            )
        }
        if (expectedHostId != null && candidate.candidateHostId != expectedHostId) {
            throw HostConnectionSecurityException("Connected hostId (${candidate.candidateHostId}) does not match expected QR host.")
        }

        val tempProfile = PairedHostProfile(
            hostId = candidate.candidateHostId,
            label = cleanLabel,
            baseUrl = candidate.baseUrl,
            caPem = candidate.candidateCaPem,
            fingerprint = verifiedFp,
            token = "",
        )
        // Strict pinned TLS + SAN verification for pairing request itself
        val nonce = ByteArray(32).also { random.nextBytes(it) }.let { bytes ->
            bytes.joinToString("") { "%02x".format(it) }
        }
        val payload = JSONObject()
            .put("name", cleanLabel)
            .put("kind", "desktop")
            .put("nonce", nonce)
            .put("fingerprint", verifiedFp)
            .toString()
        val res = httpJson(tempProfile, "POST", "/api/pairings", payload, authenticated = false)
        if (res.first !in 200..299) {
            throw HostConnectionSecurityException("Pairing start refused (${res.first}): ${res.second}")
        }
        val body = JSONObject(res.second)
        val returnedHostId = body.getString("hostId")
        val returnedFp = normalizeFingerprint(body.getString("fingerprint"))
        if (returnedHostId != tempProfile.hostId || returnedFp != verifiedFp) {
            throw HostConnectionSecurityException("Pairing enrollment identity mismatch.")
        }
        return PendingPairing(
            id = body.getString("id"),
            secret = body.getString("secret"),
            code = body.getString("code"),
            baseUrl = tempProfile.baseUrl,
            hostId = returnedHostId,
            caPem = tempProfile.caPem,
            fingerprint = verifiedFp,
            nonce = nonce,
        )
    }

    /** Trusted QR enrollment path (`vaultor-next:{...}`). */
    fun enrollFromPairingQr(qrPayload: String, label: String): PendingPairing {
        val qr = PairingQrCode.parse(qrPayload.trim())
        return enrollWithVerifiedFingerprint(
            baseUrl = qr.address,
            expectedFingerprint = qr.fingerprint,
            label = label,
            expectedHostId = qr.hostId,
        )
    }

    fun pollPairing(pending: PendingPairing, label: String): PairedHostProfile? {
        val temp = PairedHostProfile(pending.hostId, label, pending.baseUrl, pending.caPem, pending.fingerprint, "")
        val res = httpJson(
            p = temp,
            method = "GET",
            path = "/api/pairings/${pending.id}",
            body = null,
            authenticated = false,
            pairingSecret = pending.secret,
        )
        if (res.first == 404) {
            throw PairingRequestEndedException("This pairing request is no longer available. Start a new pairing request.")
        }
        if (res.first !in 200..299) return null
        val status = JSONObject(res.second)
        return when (status.optString("state")) {
            "APPROVED" -> {
                val done = httpJson(
                    p = temp,
                    method = "POST",
                    path = "/api/pairings/${pending.id}/complete",
                    body = "{}",
                    authenticated = false,
                    pairingSecret = pending.secret,
                )
                if (done.first !in 200..299) {
                    throw HostConnectionSecurityException("Pairing completion refused (${done.first})")
                }
                val credential = JSONObject(done.second).getString("credential")
                require(HEX_64.matches(credential)) { "Host issued malformed credential format" }
                temp.copy(token = credential)
            }
            "REJECTED" -> throw PairingRequestEndedException(
                "The host declined this pairing request. Start a new pairing request when the host is ready.",
            )
            "EXPIRED" -> throw PairingRequestEndedException(
                "This pairing request expired. Start a new pairing request.",
            )
            else -> null
        }
    }

    /**
     * Re-binds an existing paired host's network address ONLY after strict pinned-CA + SAN + hostId verification.
     */
    fun updateHostAddress(profile: PairedHostProfile, newBaseUrl: String, store: HostProfileStore): PairedHostProfile {
        val cleanUrl = normalizeHostOrigin(newBaseUrl)
        val probeProfile = profile.copy(baseUrl = cleanUrl)
        val res = httpJson(probeProfile, "GET", "/api/access/host", null, authenticated = false)
        if (res.first != 200) {
            throw HostConnectionSecurityException("Changed host address refused identity check (${res.first}).")
        }
        val desc = JSONObject(res.second)
        val fp = normalizeFingerprint(desc.optString("fingerprint"))
        if (desc.optString("hostId") != profile.hostId || fp != profile.fingerprint) {
            throw HostConnectionSecurityException("Changed address serves a different host identity.")
        }
        store.upsert(probeProfile)
        if (this.profile?.hostId == profile.hostId) {
            this.profile = probeProfile
        }
        return probeProfile
    }

    fun listHostWorkspaces(p: PairedHostProfile): List<WorkspaceDescriptor> {
        val res = httpJson(p, "GET", "/api/next/v2/workspaces", null)
        check(res.first == 200) { "Failed to list hosted workspaces (${res.first})" }
        val arr = JSONArray(res.second)
        return List(arr.length()) { i ->
            val w = arr.getJSONObject(i)
            val perms = w.optJSONObject("permissions")
            WorkspaceDescriptor(
                id = "hosted:${p.hostId}:${w.getString("id")}",
                name = w.optString("name", "Shared Workspace"),
                isHosted = true,
                hostId = p.hostId,
                hostUrl = p.baseUrl,
                hostFingerprint = p.fingerprint,
                canWrite = perms?.optBoolean("write", false) == true,
                canManage = perms?.optBoolean("manage", false) == true,
            )
        }
    }

    fun attachProfile(p: PairedHostProfile) {
        parseAndVerifyCaCertificate(p.caPem, p.fingerprint)
        profile = p
    }

    override fun openWorkspace(descriptor: WorkspaceDescriptor) {
        check(descriptor.isHosted) { "HostedWorkspaceGateway requires hosted descriptor" }
        activeWorkspace = descriptor
    }

    override fun close() {
        activeWorkspace = null
    }

    private fun wsId(): String {
        val desc = activeWorkspace ?: error("No active hosted workspace")
        return desc.id.substringAfterLast(':')
    }

    private fun currentProfile(): PairedHostProfile =
        profile ?: error("No active host profile")

    /**
     * Strict TLS transport for all paired-host & verified enrollment traffic:
     * 1. Pins TrustManagerFactory exclusively to `p.caPem`.
     * 2. Verifies standard leaf certificate SAN/hostname against URL host via `DefaultHostnameVerifier`.
     * 3. Verifies root/CA cert in negotiated TLS chain matches `p.fingerprint`.
     * 4. Disables redirects (`instanceFollowRedirects = false`) and checks 401/403 grant revocation.
     */
    internal fun httpJson(
        p: PairedHostProfile,
        method: String,
        path: String,
        body: String?,
        authenticated: Boolean = true,
        pairingSecret: String? = null,
    ): Pair<Int, String> {
        val cleanUrl = normalizeHostOrigin(p.baseUrl)
        val uri = URI("$cleanUrl$path")
        val caCert = parseAndVerifyCaCertificate(p.caPem, p.fingerprint)
        val ks = KeyStore.getInstance(KeyStore.getDefaultType()).apply {
            load(null, null)
            setCertificateEntry("host-ca", caCert)
        }
        val tmf = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm()).apply { init(ks) }
        val ssl = SSLContext.getInstance("TLS").apply { init(null, tmf.trustManagers, random) }
        val conn = (uri.toURL().openConnection() as HttpsURLConnection).apply {
            requestMethod = method
            instanceFollowRedirects = false
            sslSocketFactory = ssl.socketFactory
            hostnameVerifier = HostnameVerifier { _, session ->
                if (!HttpsURLConnection.getDefaultHostnameVerifier().verify(uri.host, session)) {
                    return@HostnameVerifier false
                }
                val chain = runCatching { session.peerCertificates }.getOrNull() ?: return@HostnameVerifier false
                val ca = chain.lastOrNull() ?: return@HostnameVerifier false
                sha256Hex(ca.encoded).equals(p.fingerprint, ignoreCase = true)
            }
            connectTimeout = 6000
            readTimeout = 10000
            setRequestProperty("X-Vaultor-Protocol", "3")
            if (authenticated && p.token.isNotBlank()) {
                setRequestProperty("Authorization", "Bearer ${p.token}")
            }
            if (pairingSecret != null) {
                setRequestProperty("X-Vaultor-Pairing", pairingSecret)
            }
            if (body != null) {
                doOutput = true
                setRequestProperty("Content-Type", "application/json")
                outputStream.use { it.write(body.toByteArray(Charsets.UTF_8)) }
            }
        }
        val code = conn.responseCode
        if (code in 300..399) {
            conn.disconnect()
            throw HostConnectionSecurityException("Host redirects are refused.")
        }
        val text = runCatching {
            (if (code in 200..299) conn.inputStream else conn.errorStream).bufferedReader().use { it.readText() }
        }.getOrDefault("")
        conn.disconnect()
        if (authenticated && (code == 401 || code == 403)) {
            offlineStore?.purgeHost(p.hostId)
            onAuthorizationRevoked?.invoke(p.hostId, code)
            throw HostAuthorizationRevokedException(code, "Host access revoked or unauthorized ($code)")
        }
        return code to text
    }

    override fun listNotes(filter: ResourceFilter): List<NoteSummary> {
        val p = currentProfile()
        val ws = wsId()
        val params = buildList {
            if (filter.query.isNotBlank()) add("query=${URLEncoder.encode(filter.query, "UTF-8")}")
            if (filter.collectionId != null) add("collection=${URLEncoder.encode(filter.collectionId, "UTF-8")}")
            if (filter.view == LibraryView.Trash) add("trashed=true")
            add("limit=100")
        }.joinToString("&")
        val res = httpJson(p, "GET", "/api/next/v1/workspaces/$ws/resources?$params", null)
        check(res.first == 200) { "Failed to list hosted notes (${res.first})" }
        val items = JSONObject(res.second).optJSONArray("items") ?: JSONArray()
        return List(items.length()) { i ->
            val r = items.getJSONObject(i)
            NoteSummary(
                id = r.getString("id"),
                title = r.getString("title"),
                updatedAt = r.optString("updatedAt", ""),
                revision = r.optLong("revision", 1L),
                snippet = SearchSnippet.fromRow(r),
                kind = r.optString("kind", "note"),
            )
        }
    }

    override fun listCollections(): List<CollectionSummary> {
        val res = httpJson(currentProfile(), "GET", "/api/next/v2/workspaces/${wsId()}/collections", null)
        if (res.first != 200) return emptyList()
        val items = JSONObject(res.second).optJSONArray("items") ?: return emptyList()
        return List(items.length()) { i ->
            val c = items.getJSONObject(i)
            CollectionSummary(
                id = c.getString("id"),
                name = c.getString("name"),
                parentId = if (c.isNull("parentId")) null else c.optString("parentId"),
                pinned = c.optBoolean("pinned", false),
            )
        }
    }

    override fun listTags(): List<TagSummary> {
        val res = httpJson(currentProfile(), "GET", "/api/next/v2/workspaces/${wsId()}/tags", null)
        if (res.first != 200) return emptyList()
        val items = JSONObject(res.second).optJSONArray("items") ?: return emptyList()
        return List(items.length()) { i ->
            val t = items.getJSONObject(i)
            TagSummary(
                id = t.getString("id"),
                name = t.getString("name"),
                color = t.optString("color", "#2563eb"),
                count = t.optInt("count", 0),
            )
        }
    }

    override fun listDrafts(): List<DraftSummary> = emptyList()

    override fun createNote(title: String, collectionId: String?): OpenNoteState =
        createNote(title, collectionId, UUID.randomUUID().toString())

    internal fun createNote(title: String, collectionId: String?, operationId: String): OpenNoteState {
        val body = JSONObject()
            .put("operationId", operationId)
            .put("title", title.ifBlank { "Untitled note" })
            .put("collection", collectionId ?: JSONObject.NULL)
            .toString()
        val res = httpJson(currentProfile(), "POST", "/api/next/v2/workspaces/${wsId()}/notes", body)
        check(res.first == 200) { "Hosted create failed (${res.first}): ${res.second}" }
        val o = JSONObject(res.second)
        return OpenNoteState(
            id = o.getString("id"),
            title = o.getString("title"),
            content = o.getJSONObject("content"),
            revision = o.getLong("revision"),
            saveStatus = "Hosted",
            editable = activeWorkspace?.canWrite == true,
        )
    }

    override fun readNote(id: String): OpenNoteState {
        val p = currentProfile()
        val ws = wsId()
        val pending = offlineStore?.listPending(ws)?.firstOrNull { it.hostId == p.hostId && it.noteId == id }
        return try {
            val res = httpJson(p, "GET", "/api/next/v2/workspaces/$ws/notes/$id", null)
            check(res.first == 200) { "Hosted read failed (${res.first})" }
            val o = JSONObject(res.second)
            val colsArr = o.optJSONArray("collections") ?: JSONArray()
            val remoteState = OpenNoteState(
                id = o.getString("id"),
                title = o.getString("title"),
                content = o.getJSONObject("content"),
                revision = o.optLong("revision"),
                collections = List(colsArr.length()) { colsArr.getString(it) },
                saveStatus = "Hosted · rev ${o.getLong("revision")}",
                editable = activeWorkspace?.canWrite == true,
            )
            offlineStore?.putCachedNote(
                CachedRemoteNote(
                    hostId = p.hostId,
                    workspaceId = ws,
                    noteId = remoteState.id,
                    title = remoteState.title,
                    content = remoteState.content,
                    revision = remoteState.revision,
                    cachedAtMs = System.currentTimeMillis(),
                ),
            )
            if (pending != null) {
                remoteState.copy(
                    title = pending.title,
                    content = pending.content,
                    saveStatus = "Queued offline edit · base rev ${pending.baseRevision}",
                )
            } else {
                remoteState
            }
        } catch (ex: IOException) {
            if (isSecurityOrIdentitySslFailure(ex)) throw HostConnectionSecurityException("Host TLS verification failed.", ex)
            if (pending != null) {
                return OpenNoteState(
                    id = pending.noteId,
                    title = pending.title,
                    content = pending.content,
                    revision = pending.baseRevision,
                    saveStatus = "Offline · protected Keystore edit pending",
                    editable = activeWorkspace?.canWrite == true,
                )
            }
            val cached = offlineStore?.getCachedNote(p.hostId, ws, id) ?: throw ex
            OpenNoteState(
                id = cached.noteId,
                title = cached.title,
                content = cached.content,
                revision = cached.revision,
                saveStatus = "Offline read cache · rev ${cached.revision}",
                editable = activeWorkspace?.canWrite == true,
            )
        }
    }

    override fun saveNote(
        id: String,
        baseRevision: Long,
        token: String,
        sequence: Long,
        operationId: String,
        title: String,
        content: JSONObject,
    ): SaveOutcome {
        val p = currentProfile()
        val ws = wsId()
        val cleanTitle = title.ifBlank { "Untitled note" }
        val body = JSONObject()
            .put("operationId", operationId)
            .put("revision", baseRevision)
            .put("title", cleanTitle)
            .put("content", content)
            .toString()
        val (code, raw) = try {
            httpJson(p, "PUT", "/api/next/v2/workspaces/$ws/notes/$id", body)
        } catch (ex: IOException) {
            if (isSecurityOrIdentitySslFailure(ex)) throw HostConnectionSecurityException("Host TLS verification failed.", ex)
            if (offlineStore != null) {
                offlineStore.queueEdit(
                    PendingSyncOp(
                        operationId = operationId,
                        hostId = p.hostId,
                        workspaceId = ws,
                        noteId = id,
                        baseRevision = baseRevision,
                        title = cleanTitle,
                        content = content,
                        updatedAtMs = System.currentTimeMillis(),
                    ),
                )
                return SaveOutcome.QueuedOffline(
                    operationId = operationId,
                    message = "Host unreachable · protected in Keystore offline queue",
                )
            }
            return SaveOutcome.Error(ex.message ?: "Host unreachable")
        }
        if (code == 200) {
            val o = JSONObject(raw)
            val newRev = o.getLong("revision")
            offlineStore?.removeOp(operationId)
            offlineStore?.putCachedNote(
                CachedRemoteNote(
                    hostId = p.hostId,
                    workspaceId = ws,
                    noteId = id,
                    title = o.optString("title", cleanTitle),
                    content = content,
                    revision = newRev,
                    cachedAtMs = System.currentTimeMillis(),
                ),
            )
            return SaveOutcome.Saved(
                revision = newRev,
                title = o.getString("title"),
                replayed = o.optBoolean("replayed", false),
            )
        }
        val err = runCatching { JSONObject(raw) }.getOrNull()
        return when (err?.optString("error")) {
            "protected_draft" -> SaveOutcome.ProtectedDraftConflict(
                currentRevision = err.optLong("currentRevision", baseRevision),
                message = err.optString("message", "Local draft retained on host"),
            )
            "revision_conflict" -> {
                val cur = err.optJSONObject("current")
                SaveOutcome.RevisionConflict(
                    currentRevision = err.optLong("currentRevision", baseRevision),
                    currentTitle = cur?.optString("title"),
                    currentContent = cur?.optJSONObject("content"),
                )
            }
            else -> SaveOutcome.Error(err?.optString("message") ?: "Hosted save failed ($code)")
        }
    }

    data class SyncReport(
        val synced: Int,
        val conflicts: Int,
        val firstFailureMessage: String? = null,
    )

    /** Replay all pending Keystore-protected offline mutations cleanly against host idempotency receipts. */
    fun syncPendingOperations(store: HostProfileStore): Pair<Int, Int> {
        val report = syncPendingOperationsDetailed(store)
        return report.synced to report.conflicts
    }

    fun syncPendingOperationsDetailed(store: HostProfileStore): SyncReport {
        val off = offlineStore ?: return SyncReport(0, 0)
        val pendingList = off.listPending().filter { it.status == PendingSyncOp.STATUS_PENDING }
        if (pendingList.isEmpty()) return SyncReport(0, 0)
        var synced = 0
        var conflicts = 0
        var firstFailure: String? = null
        val prevProfile = profile
        val prevWorkspace = activeWorkspace
        val profilesById = store.list().associateBy { it.hostId }
        try {
            for (op in pendingList) {
                val p = profilesById[op.hostId]
                if (p == null) {
                    if (firstFailure == null) firstFailure = "Paired host for \"${op.title}\" is no longer connected."
                    continue
                }
                attachProfile(p)
                openWorkspace(
                    WorkspaceDescriptor(
                        id = "hosted:${p.hostId}:${op.workspaceId}",
                        name = p.label,
                        isHosted = true,
                        hostId = p.hostId,
                        hostUrl = p.baseUrl,
                        hostFingerprint = p.fingerprint,
                    ),
                )
                val outcome = saveNote(
                    id = op.noteId,
                    baseRevision = op.baseRevision,
                    token = UUID.randomUUID().toString(),
                    sequence = 1L,
                    operationId = op.operationId,
                    title = op.title,
                    content = op.content,
                )
                when (outcome) {
                    is SaveOutcome.Saved -> {
                        off.removeOp(op.operationId)
                        synced++
                    }
                    is SaveOutcome.RevisionConflict -> {
                        off.markConflict(
                            operationId = op.operationId,
                            status = PendingSyncOp.STATUS_CONFLICT_REVISION,
                            conflictRevision = outcome.currentRevision,
                            conflictTitle = outcome.currentTitle,
                            conflictContent = outcome.currentContent,
                            message = "Host updated to revision ${outcome.currentRevision}",
                        )
                        conflicts++
                    }
                    is SaveOutcome.ProtectedDraftConflict -> {
                        off.markConflict(
                            operationId = op.operationId,
                            status = PendingSyncOp.STATUS_CONFLICT_DRAFT,
                            conflictRevision = outcome.currentRevision,
                            conflictTitle = null,
                            conflictContent = null,
                            message = outcome.message,
                        )
                        conflicts++
                    }
                    is SaveOutcome.QueuedOffline -> {
                        firstFailure = outcome.message
                        break
                    }
                    is SaveOutcome.Error -> {
                        firstFailure = outcome.message
                        break
                    }
                }
            }
        } finally {
            profile = prevProfile
            activeWorkspace = prevWorkspace
        }
        return SyncReport(synced = synced, conflicts = conflicts, firstFailureMessage = firstFailure)
    }

    override fun createCollection(name: String, parentId: String?): CollectionSummary {
        val colId = UUID.randomUUID().toString()
        val body = JSONObject()
            .put("operation", "create")
            .put("name", name.trim())
            .put("parentId", parentId ?: JSONObject.NULL)
            .toString()
        val res = httpJson(currentProfile(), "PUT", "/api/next/v2/workspaces/${wsId()}/collections/$colId", body)
        check(res.first == 200) { "Collection create failed (${res.first}): ${res.second}" }
        val o = JSONObject(res.second)
        return CollectionSummary(id = o.getString("id"), name = o.optString("name", name.trim()))
    }

    override fun createTag(name: String, color: String): TagSummary {
        val body = JSONObject()
            .put("operation", "create")
            .put("name", name.trim())
            .put("color", color)
            .toString()
        val res = httpJson(currentProfile(), "PUT", "/api/next/v2/workspaces/${wsId()}/tags", body)
        check(res.first == 200) { "Tag create failed (${res.first}): ${res.second}" }
        val o = JSONObject(res.second)
        return TagSummary(id = o.getString("id"), name = o.optString("name", name.trim()), color = color)
    }

    private fun sendOrganize(id: String, payload: JSONObject) {
        payload.put("operationId", UUID.randomUUID().toString())
        val res = httpJson(currentProfile(), "PUT", "/api/next/v2/workspaces/${wsId()}/resources/$id/organization", payload.toString())
        check(res.first == 200) { "Organization change failed (${res.first}): ${res.second}" }
    }

    override fun setPinned(id: String, revision: Long, value: Boolean) =
        sendOrganize(id, JSONObject().put("operation", "pin").put("revision", revision).put("value", value))

    override fun setMembership(id: String, revision: Long, collectionId: String, member: Boolean) =
        sendOrganize(id, JSONObject().put("operation", "membership").put("revision", revision).put("collection", collectionId).put("value", member))

    override fun setTag(id: String, revision: Long, tagId: String, assigned: Boolean) =
        sendOrganize(id, JSONObject().put("operation", "tag").put("revision", revision).put("tag", tagId).put("value", assigned))

    override fun setTrashed(id: String, revision: Long, trashed: Boolean) =
        sendOrganize(id, JSONObject().put("operation", "trash").put("revision", revision).put("value", trashed))

    override fun renameNote(id: String, revision: Long, newTitle: String) =
        sendOrganize(id, JSONObject().put("operation", "rename").put("revision", revision).put("title", newTitle.trim()))

    override fun discardDraft(id: String, token: String, sequence: Long) {}

    override fun readMedia(resourceId: String): Pair<ByteArray, String>? {
        val p = currentProfile()
        val ws = wsId()
        val cleanUrl = normalizeHostOrigin(p.baseUrl)
        val uri = URI("$cleanUrl/api/next/v1/workspaces/$ws/files/$resourceId")
        val caCert = parseAndVerifyCaCertificate(p.caPem, p.fingerprint)
        val ks = KeyStore.getInstance(KeyStore.getDefaultType()).apply {
            load(null, null)
            setCertificateEntry("host-ca", caCert)
        }
        val tmf = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm()).apply { init(ks) }
        val ssl = SSLContext.getInstance("TLS").apply { init(null, tmf.trustManagers, random) }
        val conn = (uri.toURL().openConnection() as HttpsURLConnection).apply {
            instanceFollowRedirects = false
            sslSocketFactory = ssl.socketFactory
            hostnameVerifier = HostnameVerifier { _, session ->
                if (!HttpsURLConnection.getDefaultHostnameVerifier().verify(uri.host, session)) return@HostnameVerifier false
                val chain = runCatching { session.peerCertificates }.getOrNull() ?: return@HostnameVerifier false
                val ca = chain.lastOrNull() ?: return@HostnameVerifier false
                sha256Hex(ca.encoded).equals(p.fingerprint, ignoreCase = true)
            }
            setRequestProperty("X-Vaultor-Protocol", "3")
            setRequestProperty("Authorization", "Bearer ${p.token}")
        }
        val code = conn.responseCode
        val mime = conn.contentType?.substringBefore(';')?.trim()?.ifBlank { "application/octet-stream" }
            ?: "application/octet-stream"
        if (code == 401 || code == 403) {
            conn.disconnect()
            offlineStore?.purgeHost(p.hostId)
            onAuthorizationRevoked?.invoke(p.hostId, code)
            throw HostAuthorizationRevokedException(code, "Host access revoked ($code)")
        }
        if (code != 200) {
            conn.disconnect()
            return null
        }
        val bytes = conn.inputStream.use { it.readBytes() }
        conn.disconnect()
        return bytes to mime
    }

    override fun queryHighlights(query: String, colors: List<String>, resourceId: String?): HighlightListResult {
        val p = currentProfile()
        val ws = wsId()
        val aliasesRes = httpJson(p, "GET", "/api/next/v2/workspaces/$ws/highlights/aliases", null)
        val aliases = mutableMapOf<String, String>()
        if (aliasesRes.first == 200) {
            val obj = JSONObject(aliasesRes.second)
            obj.keys().forEach { k -> aliases[k] = obj.optString(k) }
        }
        val reqBody = JSONObject()
            .put("query", query)
            .put("colors", JSONArray(colors))
            .put("resourceId", resourceId ?: JSONObject.NULL)
            .put("limit", 100)
            .toString()
        val listRes = httpJson(p, "POST", "/api/next/v2/workspaces/$ws/highlights/query", reqBody)
        val hits = if (listRes.first == 200) {
            val arr = JSONObject(listRes.second).optJSONArray("items") ?: JSONArray()
            List(arr.length()) { i ->
                val o = arr.getJSONObject(i)
                HighlightHit(
                    highlightId = o.getString("highlightId"),
                    occurrenceIdx = o.optInt("occurrenceIdx", 0),
                    color = o.optString("color", "yellow"),
                    excerpt = o.optString("excerpt", ""),
                    resourceId = o.getString("resourceId"),
                    resourceTitle = o.optString("resourceTitle", "Note"),
                    blockPath = o.optString("blockPath", "0"),
                    revision = o.optLong("committedRevision", 1L),
                )
            }
        } else {
            emptyList()
        }
        val facetsRes = httpJson(p, "GET", "/api/next/v2/workspaces/$ws/highlights/facets", null)
        val facets = if (facetsRes.first == 200) {
            val fo = JSONObject(facetsRes.second)
            val arr = fo.optJSONArray("colors") ?: fo.optJSONArray("facets") ?: JSONArray()
            List(arr.length()) { i ->
                val f = arr.getJSONObject(i)
                val color = f.getString("color")
                HighlightFacet(color = color, count = f.optInt("count", 0), alias = aliases[color])
            }
        } else {
            emptyList()
        }
        return HighlightListResult(hits, facets, aliases)
    }

    override fun setHighlightAlias(color: String, alias: String?) {
        val p = currentProfile()
        val ws = wsId()
        val existingRes = httpJson(p, "GET", "/api/next/v2/workspaces/$ws/highlights/aliases", null)
        val next = if (existingRes.first == 200) JSONObject(existingRes.second) else JSONObject()
        val trimmed = alias?.trim().orEmpty()
        if (trimmed.isEmpty()) next.remove(color) else next.put(color, trimmed)
        httpJson(
            p,
            "PUT",
            "/api/next/v2/workspaces/$ws/highlights/aliases",
            JSONObject().put("aliases", next).toString(),
        )
    }

    override fun loadWritingData(resourceId: String?): WritingDataSnapshot {
        val p = currentProfile()
        val ws = wsId()
        val path = if (resourceId != null) {
            "/api/next/v2/workspaces/$ws/writing/config?resource=$resourceId"
        } else {
            "/api/next/v2/workspaces/$ws/writing/config"
        }
        val res = httpJson(p, "GET", path, null)
        if (res.first != 200) return WritingDataSnapshot()
        val o = JSONObject(res.second)
        val cfg = o.optJSONObject("config")
        val mode = o.optJSONObject("noteConfig")?.optString("mode")?.takeIf { it.isNotBlank() && it != "null" }
            ?: cfg?.optString("mode", "essential")
            ?: "essential"
        val dialect = o.optJSONObject("noteConfig")?.optString("dialect")?.takeIf { it.isNotBlank() && it != "null" }
            ?: cfg?.optString("dialect", "american")
            ?: "american"
        val wordsArr = o.optJSONArray("words") ?: JSONArray()
        val ignArr = o.optJSONArray("ignored") ?: JSONArray()
        val disabledArr = cfg?.optJSONArray("disabledRules") ?: JSONArray()
        return WritingDataSnapshot(
            mode = mode,
            dialect = dialect,
            disabledRules = List(disabledArr.length()) { disabledArr.getString(it) },
            words = List(wordsArr.length()) { wordsArr.getString(it) },
            ignoredHashes = List(ignArr.length()) { ignArr.getString(it) },
        )
    }

    override fun updateWritingConfig(resourceId: String?, mode: String, dialect: String, disabledRules: List<String>) {
        val p = currentProfile()
        val ws = wsId()
        val body = JSONObject()
            .put("mode", mode)
            .put("dialect", dialect)
            .put("disabledRules", JSONArray(disabledRules))
        if (resourceId != null) body.put("resourceId", resourceId)
        httpJson(p, "PUT", "/api/next/v2/workspaces/$ws/writing/config", body.toString())
    }

    override fun addDictionaryWord(word: String) {
        val p = currentProfile()
        val ws = wsId()
        httpJson(p, "POST", "/api/next/v2/workspaces/$ws/writing/dictionary", JSONObject().put("word", word.trim()).toString())
    }

    override fun removeDictionaryWord(word: String) {
        val p = currentProfile()
        val ws = wsId()
        httpJson(p, "DELETE", "/api/next/v2/workspaces/$ws/writing/dictionary", JSONObject().put("word", word.trim()).toString())
    }

    override fun ignoreWritingHash(resourceId: String, hash: String) {
        val p = currentProfile()
        val ws = wsId()
        httpJson(
            p,
            "POST",
            "/api/next/v2/workspaces/$ws/writing/ignores",
            JSONObject().put("resourceId", resourceId).put("contextHash", hash).toString(),
        )
    }
}
