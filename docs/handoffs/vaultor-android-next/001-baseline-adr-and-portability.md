# AN-BE-001 — Baseline Audit, ADR-001, Concurrency Map & Core Portability Plan

- **Handoff-ID:** `AN-BE-001`
- **Status:** `READY` (Phase A0 Baseline, Architecture & Portability Plan; **no shared host API routes or Rust schema changes shipped yet**)
- **Contract-Version:** `1`
- **Branch:** `antigravity/vaultor-android-next`
- **Base-SHA:** `dc7e8ed8001abdf3a3099a0d1d22eaab1b1c7b85` (`v0.29.4`)
- **Backend-Code-SHA:** `dc7e8ed8001abdf3a3099a0d1d22eaab1b1c7b85` (unmodified baseline; docs/fixtures added on branch)
- **Handoff-Path:** `docs/handoffs/vaultor-android-next/001-baseline-adr-and-portability.md`
- **Frontend-Action:** `none` (Codex review of ADR-001, shared fixture corpus, and upcoming `AN-BE-002` multi-workspace host contract boundaries; no Windows UX edits requested in this handoff)
- **Updated-At:** `2026-12-13T01:05:00+05:30`

---

## 1. Verified Repository Baseline & Ancestry

All baseline SHAs were verified directly against `origin` on 2026-12-13 IST:

| Ref | Exact Commit SHA | Role & Ancestry |
|---|---|---|
| `v0.29.4` / `origin/codex/vaultor-windows-0294` | `dc7e8ed8001abdf3a3099a0d1d22eaab1b1c7b85` | Published Windows baseline (includes multicolor highlights, Highlights browser, and IME-safe opt-in Harper Writing Assistant). Superset of `alpha.29`, `master`, and `v0.29.0`–`v0.29.3`. |
| `android/v0.1.0-alpha.29` | `f164eba31da75ea0d3f71bfa83f508d2bd49f8ce` (tag `fac1832f...`) | Published Android companion (`com.vaultor.app`, `versionCode` 36). Ancestor of `v0.29.4` with zero `mobile/` code deltas in `v0.29.4`. |
| `origin/codex/vaultor-next-m1` | `9578e49713e8ccff5a1c06bc70eebfbfadae0f83` | Branched from `v0.29.0` (`38b81e5f`); carries 17 CI workflow and updater-proof files only (`0.29.1`–`0.29.4` product code is on `v0.29.4`, not `codex/vaultor-next-m1`). |
| `origin/antigravity/vaultor-writing-highlights-backend` | `3f7776a9cb005cea9cac5dc99ee2e40cd0516878` | Prior backend handoff branch (`WH-BE-001`..`004`). All `.rs` implementation files are already integrated in `v0.29.4`. |
| `antigravity/vaultor-android-next` | Branched from `dc7e8ed8` in isolated worktree `c:\GitDev\vaultor-android-next` | Isolated Android Next & host redesign lane. |

**Architecture & Parity Artifacts:**
- [ADR-001: Shell, Shared Engine, and Host Architecture](../../android/ADR-001-ANDROID-NEXT.md) (`Proposed`, pending A0 benchmark sign-off)
- [A0 Spike Plan & Milestone Dependency Graph](../../android/A0-PLAN.md)
- [Machine-Readable Parity Ledger (51 capabilities)](../../android/parity-ledger.json)
- [Canonical Note Corpus v1 Fixture](fixtures/canonical-note-corpus-v1.json)

---

## 2. Current Owner & Host Concurrency Map (Observed at `v0.29.4`)

```
Desktop / Standalone Process (next/src-tauri/src/main.rs, worker.rs, host.rs)
├─ Worker (single `vaultor-storage` OS thread)
│   ├─ Owns 1 active `Workspace { db: rusqlite::Connection (WAL, FULL), root: PathBuf, _lock: fs2::File }`
│   ├─ Single `std::sync::mpsc::Sender<Message>` queue (Request | Operation | Stop)
│   ├─ `active: Arc<AtomicUsize>` blocks `Request::Open | New` while Activity jobs run
│   └─ `changes: tokio::sync::watch::Sender<u64>` fires on `search_generation` increment
├─ DesktopHost (main.rs / desktop_host.rs)
│   ├─ `running: tokio::sync::Mutex<Option<(Host, Listener)>>`
│   ├─ `main.rs:workspace` enforces: if `listener.running()`, return Err("Stop hosting before switching workspaces")
│   └─ `DesktopHost::monitor` polls network interface changes every 5s when recovery is active
├─ Host (host.rs, cloned per Axum request)
│   ├─ `workspace: Uuid`, `root: Arc<PathBuf>` -> HARD-CODED TO SINGLE HOSTED WORKSPACE
│   ├─ `requests: Semaphore(24)`, `updates: Semaphore(2)`, `streams: Semaphore(16)`
│   ├─ `enrollment: Arc<Mutex<Pairing>>` (also acquired synchronously inside `call_host` mutations in `browser.rs`!)
│   ├─ `access: Arc<PathBuf>` -> `Identity` holds exclusive `fs2` lock on `host.lock`; grants read from `grants/<sha256>.json`
│   └─ `host/mobile.rs`: `GET /workspaces` returns `[host.workspace]` or `[]`; `read()` asserts `ws.review_generation() == workspace`
├─ Activity (`activity.rs` / `transfers.rs`)
│   └─ Serial background job thread using `Storage::call(&root, ...)` and incrementing `storage.active`
├─ WritingService (`writing.rs`)
│   └─ Mutex-guarded lazy child process (`current_exe() --internal-writing-worker`) with Windows Job Object (512 MiB cap)
└─ LinkedMonitor (`linked/monitor.rs`, Windows only)
    └─ Separate NTFS directory watcher coalescing events into `Worker`
```

### Critical Concurrency & Hosting Gaps Identified for `AN-BE-002` / `AN-BE-003`
1. **Single-workspace `Host` lock-in:** `Host` binds one `root` and one `workspace: Uuid`. Even though `/capabilities` advertises `multiWorkspace: true`, `/workspaces` returns at most one entry (`host/mobile.rs:154-161`) and `main.rs:48-51` forbids switching desktop workspace while hosting.
2. **Target `OwnerPool` + `HostCatalog` (for `AN-BE-002`):**
   - Replace `Host { root, workspace }` + single `Worker` coupling with a shared **`OwnerPool`** keyed by canonical `workspace_id` + `root`:
     - Each open workspace retains **exactly one** `vaultor-storage` thread + exclusive `fs2` lock (`workspace.lock`). Never start a second SQLite owner on the same root.
     - Desktop active UI points to one `OwnerHandle` in the pool; switching the desktop active workspace moves the desktop UI pointer without stopping `Listener` or evicting hosted workspaces.
     - Hosted routes resolve `X-Vaultor-Workspace` (or path `{workspace}`) through an explicit `HostCatalog` (`host-catalog.json` in `access` dir: registered `workspace_id`, `generation`, `root`, `displayName`, per-device read/write/manage/linked-source grants) -> `OwnerPool::acquire(workspace_id)`.
     - Bounded pool with idle eviction (only when no active `Activity` job, SSE stream, or in-flight request holds a lease) and clean drain on Stop/Unshare.
3. **Mutex ordering hazard in `browser.rs`:** `browser.rs:332,417,486` acquires `host.enrollment.lock()` *inside* `host.storage.call_host(...)` (on the `vaultor-storage` thread). In multi-workspace `OwnerPool`, never acquire `enrollment` inside a workspace storage thread while an HTTP handler could hold `enrollment` and call storage; keep `enrollment` strictly outside storage closures or use lock-free/scoped access checks.

---

## 3. Rust Core Portability Plan (`next/src-tauri/` -> Portable Core + Android Targets)

### 3.1 Verified Baseline Compilation
- `cargo check --manifest-path next/src-tauri/Cargo.toml --no-default-features --features host` passed on Windows x64 (`Finished dev profile in 1m 13s`), confirming `desktop` (Tauri) is already decoupled from `host`.

### 3.2 Exact Windows-Only Surface Audit (22 files matched)
| Category | Files | Current Windows Coupling | Android / Cross-Platform Plan |
|---|---|---|---|
| **Tauri Desktop Shell** | `main.rs`, `desktop_host.rs`, `windows_drag.rs`, `windows_shell.rs`, `windows_update.rs` | `#[cfg(feature = "desktop")]` / `#[cfg(windows)]` + `tauri`, `windows`, `windows_sys` | Already excluded when building `--no-default-features` / library target; move `desktop_host` network-recovery trait if shared with Android host. |
| **TLS Automatic CA** | `host/access/automatic.rs`, `host.rs` (`listen_automatic`) | `#[cfg(all(windows, feature = "desktop"))]` + `CryptProtectData` (DPAPI) | Split `rcgen`/`x509-parser`/`zeroize` into a `tls-ca` feature independent of `desktop`; inject a `AuthoritySealer` trait (Windows DPAPI vs Android Keystore AES-GCM callback over JNI/UniFFI). |
| **mDNS Discovery** | `host/discovery.rs`, `host.rs` | `#[cfg(feature = "desktop")]` (`mdns-sd`) | On Android, prefer native `NsdManager` (`VaultorDiscovery.kt` + `NsdManager.registerService`) controlled by Kotlin host service, avoiding raw multicast socket issues on Android 16/17. |
| **Browser Asset Embedding** | `build.rs`, `host/browser.rs` | `build.rs` always embeds `frontend/dist-next-browser` + `backend/.../access.html` under `host` feature | Split `host` (core Axum/rustls API + pairing) from `host-browser` (embedded web UI) so Android builds do not bloat APKs with desktop browser bundles unless explicitly enabled. |
| **Writing Worker** | `writing.rs` | `std::process::Command::new(current_exe())` + `windows_sys` Job Objects (`512 MiB` cap) | Export `WritingEngine` directly behind a narrow `harper-engine` module/FFI for Android's isolated `:writing` `<service android:process=":writing">` instead of spawning `current_exe()`. |
| **PDF Text Worker** | `pdf_text.rs` | `current_exe()` subprocess + `windows_sys` Job Objects / `libc::setrlimit` on `#[cfg(unix)]` | On Android, either isolate `pdf_text` inside a bound `:worker` service or invoke pure-Rust `lopdf` bounded parser with strict input/output byte caps (spike in A2/A8). |
| **Linked NTFS Sources** | `linked/mod.rs`, `linked/native.rs`, `linked/inventory.rs`, `linked/monitor.rs`, `transfers.rs` | `#[cfg(windows)]` + NTFS handle pinning / volume GUID / `FILE_ATTRIBUTE_HIDDEN` | Keep NTFS implementation `#[cfg(windows)]`; introduce a `LinkedProvider` trait (`NtfsProvider` on Windows, `SafBridgeProvider` on Android via Kotlin `ContentResolver` callbacks). |
| **Transfers / Staging** | `transfers.rs`, `transfers/staging.rs`, `media.rs` | `MoveFileW` (`windows`), `renameat2` (`target_os = "linux"` — works on Android!), `SetFileAttributesW` (`windows`), `dev()/ino()` (`unix`) | `transfers/staging.rs` and `transfers.rs` already have `#[cfg(unix)]` / `#[cfg(target_os = "linux")]` branches! Verify `renameat2` availability on Android Bionic / fallback to `rename` with `ENOTEMPTY`/`EEXIST` safety check on API 36+. |
| **Cargo Dependencies** | `Cargo.toml` | `windows` / `windows-sys` / `notify` already under `[target."cfg(windows)".dependencies]`; `rusqlite` uses `bundled`; `rustls` uses `ring` | Add `uniffi` (or thin `jni` crate) behind `#[cfg(target_os = "android")]` / `android` feature; verify `ring`, `rusqlite` (`bundled`), `typst-as-lib`, and `harper-core` compile cleanly with NDK `27.1.12297006`. |

---

## 4. Shared Editor Schema & Canonical Corpus Contract

- `mobile/reader/render.js` currently maps `highlight` to bare `<mark>` and ignores `textStyle` (`color`) and `ManagedHighlight` attributes (`color`, `id`, `highlightId`, `createdAt`).
- Android Next must match `frontend/src/next/NextEditor.tsx` & `frontend/src/next/editorColors.tsx` 1:1:
  - **ManagedHighlight (`highlight`):** `color` (preset `yellow|green|blue|red|orange|purple|pink|gray` or `#RRGGBB`), `id` (UUID), `highlightId` (legacy optional), `createdAt` (ISO-8601).
  - **ManagedTextColor (`textStyle`):** `color` (preset or `#RRGGBB`).
  - **WorkspaceTable (`table`):** `tableId`, `columnIds`, `sourceResourceId`, `sourceResourceTitle`, `sourceResourceType`.
  - **ManagedImage (`image`):** `resourceId`, `alt`, `caption`, `width`, `alignment`.
  - **ResourceLink (`resourceLink`):** `resourceId`, `label`, `type`.
  - **Linked Markdown subset:** `StarterKit` + `SourceLink` + `Table` + `TaskList`/`TaskItem` + plain `Highlight` (no `ManagedHighlight`/`ManagedTextColor` persistence on linked Markdown, matching `linked/markdown.rs`).
- Shared round-trip fixture published at [`fixtures/canonical-note-corpus-v1.json`](fixtures/canonical-note-corpus-v1.json).

---

## 5. Checks Run & Known Limitations

| Check | Scope | Result |
|---|---|---|
| `git fetch origin --tags` + ref/diff audit | `v0.29.4`, `alpha.29`, `codex/vaultor-next-m1`, `antigravity/vaultor-writing-highlights-backend`, `master` | Passed; ancestry verified (`v0.29.4` = `dc7e8ed8` is the authoritative baseline). |
| `cargo check --manifest-path next/src-tauri/Cargo.toml --no-default-features --features host` | Portable host + domain build on Windows host (`x86_64-pc-windows-msvc`) | Passed (`Finished dev profile in 1m 13s`). |
| JSON schema validation (`parity-ledger.json`, `canonical-note-corpus-v1.json`) | Syntax, 43/43 `catalogue.json` coverage + 8 Next extensions | Verified via Node script (`node -e JSON.parse`). |

**Known Limitations / Open Gates:**
- Android NDK cross-compile (`aarch64-linux-android`, `x86_64-linux-android`), shell shootout (Compose vs RN vs Tauri 2), `:writing` service PSS reclaim, Android Host ForegroundService, and SAF write-safety matrix are **not yet run** (scheduled in A0 spikes `A0-S1`–`A0-S7`).
- `emulator -list-avds` returned empty under the default user profile; AVD discovery/provisioning is an A0 prerequisite.
- Next handoff: **`AN-BE-002`** (Multi-workspace `HostCatalog`, `OwnerPool`, v2 capability negotiation, and Windows hosting UI contract).
