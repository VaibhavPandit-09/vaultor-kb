# ADR-001: Vaultor Android Next Shell, Shared Engine, and Host Architecture

- **Status:** Proposed (A0 comparative benchmark & lifecycle spikes required before irreversible shell commit)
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
