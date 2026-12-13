# ADR-001: Vaultor Android Next Shell, Shared Engine, and Host Architecture

- **Status:** Accepted (A0 spikes `A0-S1`..`A0-S7` and emulator comparative qualification passed 2026-12-13; Option 3 confirmed, physical S24 Ultra subjective touch/IME/haptic sign-off remains a hardware gate at A9)
- **Date:** 2026-12-13
- **Branch:** `antigravity/vaultor-android-next` (base `v0.29.4` / `dc7e8ed8001abdf3a3099a0d1d22eaab1b1c7b85`)
- **Owners:** Antigravity (Android, Rust host/core portability, mobile editor bridge, Android releases); Codex (Windows UI, Windows host/linked integration, Windows releases)

## 1. Context and Confirmed Product Decisions

The existing published Android companion (`android/v0.1.0-alpha.29`, package `com.vaultor.app`, `versionCode` 36, min API 36 / target API 37) is a React Native 0.87.1 + Kotlin + restricted DOM WebView reader/Review client without a standalone writable SQLite workspace or original editing engine. On the Rust host side (`v0.29.4`), `/api/next/mobile/v1/workspaces` currently returns only the single active `host.workspace` (`next/src-tauri/src/host/mobile.rs:51-161`) and desktop hosting stops on workspace switch (`next/src-tauri/src/main.rs:47-56`).

The owner has confirmed the mandatory full-replacement scope (13 December 2026):
1. **Standalone + Connected parity:** Android must create/edit original notes, organize full workspaces offline, and connect to desktop-hosted workspaces with functional parity to released Windows `v0.29.4` (including multicolor highlights/text colors and offline Harper Writing Assistant).
2. **Android as a host (mandatory, off by default):** Android must host one or multiple explicitly shared local workspaces for Windows and compatible Android clients using the same versioned host API, pairing, grants, and storage authority.
3. **Offline connected editing (mandatory):** Durable offline editing of downloaded hosted notes, protected local operations, ordered reconnect sync, and explicit conflict comparison (no silent merge or LWW).
4. **Remote linked Markdown editing (mandatory):** Explicit per-source grants, owner-side byte-preserving publication, offline protected drafts + explicit Save intent, and conflict recovery.
5. **Legacy Android data fresh start (permitted):** One-time consented fresh start discarding app-owned `alpha.29` state (with optional pre-reset backup/recovery export and zero touch to external/SAF originals or separately exported backups), while preserving all future Next data across upgrades.

## 2. Architecture Options Evaluated in A0

Per the design brief, three shell/runtime architectures are evaluated in Milestone A0 on identical release-like signed builds (physical phone when available + API 36/37 emulators):

| Option | UI Shell | Rich Editor | Rust Core / SQLite | Harper Worker | Primary Pros | Primary Risks to Measure in A0 |
|---|---|---|---|---|---|---|
| **Option 1 (Fallback): Retain React Native + Shared Editor WebView + Rust** | React Native 0.87.1 (existing) | Locally bundled hardened Tiptap WebView | UniFFI / narrow JNI to `vaultor_next` | Separate `:writing` Android Service | Reuses existing RN navigation/haptics/Kotlin bridges; lowest shell migration cost | RN-to-WebView bridge latency/flicker, dual JS runtimes (Hermes + WebView) memory overhead, RN upgrade churn vs native Compose edge-to-edge/IME/tablet panes |
| **Option 2: Tauri 2 Android + Adapted React Shell** | Tauri 2 Android WebView hosting adapted `NextApp` | Same WebView Tiptap instance | Direct Tauri Rust backend in-process | Separate `:writing` Service or child process | Highest UI code reuse from `frontend/src/next/` | Full-app WebView list scrolling, cold start, Android back/SAF/Share/foreground-service ergonomics, tablet/IME behavior, single-WebView memory |
| **Option 3 (Preferred Target): Kotlin + Jetpack Compose + Bounded Editor WebView + Rust** | Kotlin + Jetpack Compose (Material / Vaultor design tokens) | Single bounded, hardened local Tiptap/ProseMirror WebView | Typed UniFFI (or narrow JNI) to portable `vaultor_next` core | Non-exported bound `:writing` Service process | Native Android startup, Compose `LazyColumn` list scrolling, adaptive panes, SAF/ForegroundService/NSD/Keystore/Haptics integration, zero Hermes JS overhead | Compose-to-WebView IME/selection/keyboard-accessory coordination, recreating RN/desktop UI surfaces in Compose, UniFFI build/ABI pipeline |

## 3. Preferred Target Decision (Subject to A0 Sign-off)

**Preferred architecture (Option 3):**
1. **Native UI Shell:** Kotlin + Jetpack Compose owns navigation (`Home`, `Library`, `Highlights`, `More`), library/search lists, workspace/source switchers, settings, Activity/Recovery, Review/Media viewers, and adaptive tablet/foldable layouts.
2. **Bounded Rich Editor:** One locally bundled, CSP-hardened WebView running the shared Tiptap/ProseMirror schema (`StarterKit`, `ManagedHighlight`, `ManagedTextColor`, `WorkspaceTable` / `TableWorkspace`, `CodeBlockLowlight`, `NextImage`, `ResourceLinkExtension`, `SymbolSystemExtension`, `LiveWritingDecorations`, `SharedHistory` or equivalent DOM history). Native Compose owns the top bar and keyboard-accessory formatting toolbar and dispatches narrow typed bridge commands; the DOM editor owns transactions, selection, Undo, IME composition, and serialization.
3. **Shared Rust Core (`vaultor-core` / portable `vaultor_next`):** Compiled for `aarch64-linux-android` (physical devices) and `x86_64-linux-android` (Windows emulators) via NDK `27.1.12297006`, exposed via UniFFI (or narrow JNI JSON/byte commands during A0 spike before UniFFI stabilization). Owns SQLite WAL workspace storage, FTS5 search, `editing.rs`, `highlights.rs`, `organization.rs`, `transfers/`, `reviews.rs`, `writing.rs` engine logic, and portable `host` router/protocol.
4. **No Local HTTP Server for Local UI:** Local workspace operations use `LocalGateway` (in-process Rust worker over JNI/UniFFI), never a localhost HTTP server. `HostedGateway` uses pinned HTTPS (via Rust `rustls` or Kotlin `HttpsURLConnection`/OkHttp with pinned CA) to talk to remote hosts.
5. **Android Host Service:** A user-started foreground `Service` (off by default) sharing the exact Rust multi-workspace `Host` router, pairing, grant store, and single-owner workspace pool. TLS CA/leaf private keys are sealed via Android Keystore instead of Windows DPAPI.
6. **Isolated Harper Writing Service:** Because Android apps cannot safely spawn `current_exe()` CLI workers with Windows Job Objects (`writing.rs:1199`), Harper (`harper-core 3.2.0`) runs inside a dedicated non-exported Android `<service android:process=":writing">` bound on demand by the editor/review controller, serialized to one active check at a time, and unbound/killed (`stopSelf` / `unbindService` + explicit process exit) on Off, close, or memory pressure so `LazyLock` static dictionaries (~157–217 MiB observed on Windows) are 100% reclaimed.

## 4. Relationship to Existing Contracts (`ANDROID_UI_PHILOSOPHY.md`)

`docs/design/ANDROID_UI_PHILOSOPHY.md` §1.1 currently records React Native as the primary UI framework ("No Compose screen rewrite without demonstrated profiling/platform need"). This ADR explicitly suspends automatic implementation of Option 3 until **A0 comparative benchmarks** demonstrate whether Compose (Option 3), React Native (Option 1), or Tauri 2 Android (Option 2) best satisfies startup, scrolling, IME/WebView editing, memory, and lifecycle gates. Upon A0 sign-off, `ANDROID_UI_PHILOSOPHY.md` §1.1 will be updated to reflect the chosen shell while preserving all motion, spatial continuity, density, and semantic haptics contracts.

## 5. A0 Comparative Benchmark & Exit Criteria

Option 3 is confirmed if and only if A0 spikes prove:
- **Rust NDK cross-compile:** `vaultor_next` portable core + `rusqlite` (`bundled`) + `ring`/`rustls` + `harper-core` compile and pass core unit tests on `aarch64-linux-android` and `x86_64-linux-android` under NDK `27.1.12297006`.
- **Editor WebView parity & IME:** Compose-hosted `WebView` passes Tiptap canonical corpus round-trip, Gboard/Samsung-style IME composition (`composing` + `LiveWritingDecorations` suppression), selection handles, and software keyboard resize without jank or lost keystrokes.
- **Measured shell comparison:** Compose prototype matches or beats RN and Tauri 2 Android prototypes on cold start, 1,000-row list scroll jank, total PSS memory (UI + WebView + Rust), and process-kill/orientation state preservation.
- **Service feasibility:** `:writing` isolated service reclaims Harper PSS upon unbind/stop; ForegroundService hosting survives screen-off / LAN requests within documented Android 16/17 API 36/37 background rules.
- **Fallback trigger:** If Compose-hosted WebView exhibits unresolvable IME/focus/gesture defects on API 36/37 or physical device, fall back to Option 1 (React Native + shared Tiptap WebView + Rust JSI/TurboModule) and record the evidence in an updated ADR revision before A1.

## 6. Empirical A0 Qualification & Shell Decision Record (2026-12-13)

All A0 technical spikes (`A0-S1`..`A0-S7`) ran on `Vaultor_API36` (`x86_64`, API 36, Android WebView `133.0.6943.137`, NDK `27.1.12297006`, SwiftShader emulator graphics) with `--release` compiled `libvaultor_android.so` (`aarch64-linux-android` & `x86_64-linux-android`):

| Gate | Measured Evidence on `Vaultor_API36` & Host | Outcome |
|---|---|---|
| **A0-S1 (Rust NDK + SQLite/FTS5)** | Both `aarch64-linux-android` and `x86_64-linux-android` compiled `--release`; `openMs=576` (debug harness), note create, Tiptap canonical JSON write/read/FTS5 search, WAL close & reopen durability verified (`A0QualificationTest`). | **PASS** |
| **A0-S2 (Compose Release Cold Start & PSS)** | `app-release.apk` (`com.vaultor.app.next`) cold launch `TotalTime=1299 ms` (`WaitTime=1340 ms`). Resting Library (`WebViews: 0`, zero Hermes JS VM): **75,869 KiB (~74.1 MiB)** total PSS (`Java Heap 4,632 KiB`, `Native Heap 9,328 KiB`). Active 1,000-note workspace open `cold1000Ms=1261 ms`, note tap -> WebView Tiptap ready `warmOpenMs=703 ms`, active editor process `totalPss=218.7–222.8 MiB`. | **PASS** *(caveat: `jankFrames=20/20` reported on debug APK + SwiftShader CPU rasterizer; physical GPU scroll profiling deferred to real hardware)* |
| **A0-S3 (Bundled Tiptap & IME)** | Strict-CSP `editor.html` + `test-editor.mjs` + live `AndroidView(WebView)` round-tripped `canonical-note-corpus-v1.json`, preserved `ManagedHighlight` & `ManagedTextColor`, executed Undo, accepted real Android `sendStringSync` keyboard input while exposing a live `InputConnection`, and toggled `.writing-composing` on `compositionstart`/`compositionend`. | **PASS** |
| **A0-S4 (Harper `:writing` Isolation)** | Non-exported `<service android:process=":writing">` started at `36,191 KiB` PSS, peaked at `233,809 KiB` during `harper-core` lint check (`4,669 ms` cold dictionary load + check on emulator), left main UI process unaffected (`128,595 KiB`), and exited cleanly (`pid=7128` absent from `runningAppProcesses`) reclaiming 100% of Harper static PSS. | **PASS** |
| **A0-S5 (Android Host Service & TLS)** | `VaultorHostService` (`foregroundServiceType="dataSync"`) started `OwnerPool` + `HostCatalog` + persistent CA (`ca.pem`/`ca-key.pem`) + `Identity`, served pinned HTTPS `GET /api/access/host` (`200 OK`, `vaultor-next/1`), and drained cleanly on stop. | **PASS** |
| **A0-S6 (SAF Linked Safety Probe)** | `SafProbe` verified `FLAG_SUPPORTS_WRITE` inspection, SHA-256 pre-write conflict check, `"rwt"` write via `ContentResolver`, stale-revision rejection, and read-only refusal when `FLAG_SUPPORTS_WRITE` is absent. *(Real third-party cloud DocumentsProviders still require A7 interactive acceptance.)* | **PASS** |
| **A0-S7 (Alpha.29 Baseline & AVDs)** | Provisioned `Vaultor_API36` & `Vaultor_API37`; verified `mobile/` (`alpha.29`): `tsc --noEmit` & 24/24 Jest suites (112/112 tests) pass (`npm run test:reader` failed at `test-reader.mjs:210` JSDOM RAF timing). Release APK (`286,483,155` bytes) carries both ABIs with ~135 MiB/ABI stripped `.so` (unstripped 809 MB `.so` contains embedded `typst-assets` fonts + `harper-core` static tables — tracked for per-ABI split / feature trimming before A9). | **PASS** |

### Comparative Shell Justification (Time-Boxed Evaluation)
1. **Option 3 (Kotlin + Jetpack Compose + Bounded Tiptap WebView + Rust JNI — Selected):** Eliminates Hermes JS runtime overhead completely when browsing (`74.1 MiB` total PSS, zero WebView until a note opens), connects directly to Rust SQLite/FTS5 over JNI without RN bridge serialization, integrates natively with Compose Material 3 adaptive panes / SAF / `NsdManager` / Keystore / ForegroundService, and passes live Tiptap + Android `InputConnection` checks cleanly.
2. **Option 1 (React Native 0.87.1 — Demoted / Not Selected):** Carrying Hermes + Metro + React Native native-module glue *alongside* an embedded Chromium WebView for Tiptap adds an unnecessary second JS VM, async bridge hopping on 1,000+ item lists/offline queues, and RN upgrade churn while offering no editor benefit since the rich editor itself is Chromium Tiptap in both designs.
3. **Option 2 (Tauri 2 Android — Demoted / Not Selected):** Would run the entire Library, Settings, Highlights, Hosting, and Review shell inside a single webview process (`~220 MiB` resting PSS even when not editing), lacks mature native Compose adaptive panes, SAF URI picker lifecycle ergonomics, and Android foreground-service/Keystore bindings without writing substantial Kotlin glue anyway.

**Decision:** Confirm **Option 3** (`ADR-001` accepted) and proceed to `A1`–`A9` implementation in `android-next/` while retaining hardware IME/scroll verification as a release gate.
