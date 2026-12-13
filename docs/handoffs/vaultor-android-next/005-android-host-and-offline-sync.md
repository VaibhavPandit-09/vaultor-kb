# AN-BE-005 — Android Host Keystore Sealing, Strict TLS Client Pinning & Offline Sync

Status: READY
Handoff-ID: AN-BE-005
Contract-Version: 5
Branch: antigravity/vaultor-android-next
Base-SHA: dc7e8ed8001abdf3a3099a0d1d22eaab1b1c7b85
Date: 2026-12-13

## Scope Delivered

1. **Android Keystore Host CA Key Sealing (`next/vaultor-android-jni/src/lib.rs`, `VaultorRust.kt`, `VaultorHostService.kt`):**
   - Replaced plaintext `ca-key.pem` disk persistence inside `VaultorRust.nativeHostStartSealed` / `VaultorRust.startHostSealedWithKeystore`.
   - On first host initialization, Rust generates the root CA keypair in memory, writes `ca.pem` (public cert only), and returns `generatedCaKeyPem` once over JNI so Kotlin immediately seals it into Android Keystore AES-256-GCM (`noBackupFilesDir/host-access/ca-key-v2.enc`, alias `vaultor_next_host_ca_v1`) via `AtomicFile`.
   - On subsequent restarts, Kotlin unseals the CA key in memory and passes it to `nativeHostStartSealed`; any legacy `ca-key.pem` is migrated/removed, and ungranted pre-Keystore host directories recover cleanly without rotating CA when paired device grants already exist.
   - `VaultorHostService` registers `_vaultor._tcp.` via `NsdManager` on non-loopback ports and exposes `pairingQrPayload()` (`vaultor-next:{...}`) alongside `VaultorHostScreen.kt`.

2. **Strict Host Connection Security (`HostedWorkspaceGateway.kt`, `KeystoreSealedStore.kt`, `HostConnectScreen.kt`):**
   - Unauthenticated `/api/access/host` (`probeCandidateHost`) returns `CandidateHostProbe(untrustedCandidateOnly = true)` only and writes zero credentials.
   - Mandatory out-of-band 64-char SHA-256 CA fingerprint verification (`enrollWithVerifiedFingerprint`) or `vaultor-next:{...}` QR enrollment (`enrollFromPairingQr`) matching `host/pairing.rs` (`nonce`, `X-Vaultor-Pairing` poll + `/complete`).
   - Enforces `TrustManagerFactory` pinned exclusively to `caPem`, standard leaf SAN/hostname checks (`HttpsURLConnection.getDefaultHostnameVerifier()`), root CA digest check, redirect refusal (`3xx`), Keystore AES-GCM `paired-hosts-v2.enc` storage, and `HostAuthorizationRevokedException` on `401`/`403` (wiping offline cache/secrets for that host).

3. **Durable Offline Sync & Conflict Resolution (`OfflineSyncStore.kt`, `OfflineSyncScreen.kt`):**
   - Stores offline hosted note caches and pending writes encrypted via Android Keystore (`offline-sync-v1.enc`).
   - Preserves stable `operationId` values across offline reconnect retries against `AN-BE-003` `host_operation_receipts`, surfacing `409 revision_conflict` / `protected_draft` inside `OfflineSyncScreen` (`Overwrite Host`, `Save as Copy`, `Keep Host`).

4. **Legacy Reset Hardening (`LegacyResetManager.kt`):**
   - Replaced wildcard `filesDir` cleanup with an explicit allowlist derived from `mobile/` Kotlin storage modules, excludes credential/Keystore stores (`vaultor-state.bin`, `vaultor-reviews.bin`, `collected-imports-v1`) from ZIP backups, checks every deletion result, and persists completion markers with `AtomicFile`.

## Verification Evidence

- Rust tests (`next/src-tauri`): `host::tests` **9/9**, `worker::tests` **3/3**, `organization::tests` **4/4** passed.
- Rust NDK release cross-compile (`next/vaultor-android-jni`): passed for `x86_64-linux-android` & `aarch64-linux-android`.
- Tiptap bundle (`node android-next/editor/test-editor.mjs`): `PASSED`.
- Emulator suite (`Vaultor_API36`, `x86_64`, API 36): **11/11** passed (`A0BenchmarkTest`, `A0ComposeEditorTest`, `A0QualificationTest`, `A1A2FunctionalTest`, `HostedSecurityTest`, `OfflineMediaHighlightsTest`), including `warmParaMs=20`, `warmFullMs=136`, `warmOpen2Ms=171`.
- Experimental ARM64 APK (`versionCode=39`, `versionName="0.2.0-a4.1"`): built & verified single-ABI `arm64-v8a` (`90,171,336` bytes, consistent debug signer).

## Remaining Gaps / Handoff Notes

- Windows client integration against Android `_vaultor._tcp.` host and physical-device haptic/touch acceptance on Samsung Galaxy S24 Ultra remain owner/physical-device verification items.
- Remote linked Markdown (`AN-BE-006`) and end-of-parity A6–A9 polish remain queued next.
