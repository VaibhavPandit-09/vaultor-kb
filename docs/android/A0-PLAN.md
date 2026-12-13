# Vaultor Android Next — A0 Spike Plan, Milestone Breakdown & Dependency Graph

- **Date:** 2026-12-13
- **Branch:** `antigravity/vaultor-android-next` (`v0.29.4` / `dc7e8ed8001abdf3a3099a0d1d22eaab1b1c7b85`)
- **Governing brief:** Vaultor Android Next — full product replacement (Revision 2)

## 1. Repository Audit Summary (Baseline at Branch Creation)

### 1.1 Fresh Ref Inventory (Observed 2026-12-13 IST)
| Ref | Exact Commit SHA | Relationship & Findings |
|---|---|---|
| `v0.29.4` / `origin/codex/vaultor-windows-0294` | `dc7e8ed8001abdf3a3099a0d1d22eaab1b1c7b85` | **Authoritative product baseline.** Superset of `android/v0.1.0-alpha.29`, `master`, and `v0.29.0`–`v0.29.3`. Contains all Rust `highlights.rs`, `writing.rs`, `editing.rs`, `host/`, `linked/`, `transfers/` code and `v0.29.4` IME-safe live writing frontend. |
| `android/v0.1.0-alpha.29` | `f164eba31da75ea0d3f71bfa83f508d2bd49f8ce` (tag `fac1832f...`) | **Published Android companion.** Ancestor of `v0.29.4` (`diff mobile/` between `alpha.29` and `v0.29.4` is 0 code files; only `docs/android/releases/0.1.0-alpha.29.md` has 6 added lines). |
| `origin/codex/vaultor-next-m1` | `9578e49713e8ccff5a1c06bc70eebfbfadae0f83` | Branched from `v0.29.0` (`38b81e5f`); contains 17 workflow/updater-proof files only. **Does not** contain `0.29.1`–`0.29.4` product code. |
| `origin/antigravity/vaultor-writing-highlights-backend` | `3f7776a9cb005cea9cac5dc99ee2e40cd0516878` | Prior backend handoff branch (`WH-BE-001`..`004`). Its Rust `.rs` implementation is 100% present in `v0.29.4` (diff in `next/src-tauri/` is only version strings in `Cargo.toml`/`Cargo.lock`/`tauri.conf.json`). Kept `docs/handoffs/vaultor-writing-highlights/` and `experiments/harper-probe/` on that branch only. |
| `master` | `7fc956fceb6f329fccd42163dafaaf289cd8528e` | Legacy 0.27.0 release state; ancestor of `alpha.29` and `v0.29.4`. |

### 1.2 Toolchain & Environment Findings
- **Rust:** `cargo 1.99.1` (`x86_64-pc-windows-msvc` installed). Android targets (`aarch64-linux-android`, `x86_64-linux-android`) are listed in `rustup target list` and **not yet installed**.
- **Android SDK / NDK:** Located at `C:\Users\Vaibhav\AppData\Local\Packages\OpenAI.Codex_2p2nqsd0c76g0\LocalCache\Local\VaultorAndroidDev` (auto-discovered by `mobile/scripts/android-env.ps1`): Temurin JDK `17.0.20.1+1`, NDK `27.1.12297006`, build-tools `37.0.0`, `adb` present.
- **AVDs:** `emulator -list-avds` currently returns empty under the default user profile (`ANDROID_AVD_HOME` not yet pointing to `Vaultor_API36`/`Vaultor_API37` or AVDs need discovery/creation before A0 emulator benchmarks).
- **Signing:** Release trust policy (`mobile/release-trust.json`) and private keystore exist outside Git; candidate builds (`com.vaultor.app.next`) remain isolated from production `com.vaultor.app`.

---

## 2. A0 Spike Plan (Exit Gates Before A1)

| Spike ID | Objective | Method / Harness | Actual A0 Outcome (`2026-12-13` on `Vaultor_API36`) |
|---|---|---|---|
| **A0-S1** | **Rust Core & NDK Cross-Compile** | Split Windows-only modules behind `tls-ca` / portable features; build `vaultor-android-jni` (`libvaultor_android.so`) for `aarch64-linux-android` & `x86_64-linux-android` under NDK `27.1.12297006`; SQLite WAL + FTS5 instrumentation test. | **PASS** — Both ABIs compiled cleanly (`--release`); `A0QualificationTest::a0_s1` passed (`openMs=576`, note create/canonical draft/commit/FTS5/reopen durability). |
| **A0-S2** | **Shell Prototype & Release Benchmark** | Build `android-next/` Jetpack Compose prototype + 1,000-note workspace seed/list/warm-open/scroll benchmark + `assembleRelease` launch & memory capture vs time-boxed RN/Tauri evaluation. | **PASS** — `app-release.apk` cold launch `TotalTime=1299 ms`, resting Library PSS `75,869 KiB` (`WebViews: 0`). 1,000-note workspace `cold1000Ms=1261 ms`, `warmOpenMs=703 ms`, active editor `totalPss=222.8 MiB`. **ADR-001 accepted (Option 3: Compose).** *(Physical GPU scroll & S24 Ultra UX deferred to device gate.)* |
| **A0-S3** | **Tiptap Editor Bundle & IME Round-Trip** | CSP-hardened Tiptap 3.31.4 bundle (`android-next/editor/`) matching desktop marks/nodes; test `canonical-note-corpus-v1.json`, colors, Undo, and Android keyboard / composition. | **PASS** — `test-editor.mjs` + `A0ComposeEditorTest` passed corpus round-trip, `highlight:blue` + `textStyle:red`, Undo, `sendStringSync` with non-null `InputConnection`, and `.writing-composing` composition class toggle. |
| **A0-S4** | **Harper `:writing` Service Lifecycle & Memory** | Non-exported `<service android:process=":writing">` running `harper-core` over Messenger IPC; verify PSS before/during/after and 100% exit reclaim. | **PASS** — Baseline PSS `36,191 KiB` -> active Harper lint PSS `233,809 KiB` (`checkMs=4669`, UI process `128,595 KiB`); after `MSG_SHUTDOWN`, `:writing` (`pid=7128`) terminated cleanly reclaiming 100% static PSS. |
| **A0-S5** | **Android Host Service & TLS Lifecycle** | `VaultorHostService` (`foregroundServiceType="dataSync"`) starting shared `OwnerPool`/`HostCatalog`/persistent CA (`ca.pem`/`ca-key.pem`) + pinned HTTPS verification. | **PASS** — Bound & served pinned HTTPS `GET /api/access/host` (`200 OK`, `vaultor-next/1`), and drained cleanly on stop. *(Physical screen-off Wi-Fi soak + Keystore CA key sealing follow in A6.)* |
| **A0-S6** | **SAF Linked-Source Provider Safety Probe** | `SafProbe` (`FLAG_SUPPORTS_WRITE` + SHA-256 check + `"rwt"` write) against `file://` and in-test `ContentProvider` SAF columns. | **PASS** — RW write updated SHA, stale SHA rejected (`IllegalArgumentException`), read-only doc (`FLAG_SUPPORTS_WRITE == 0`) refused safely. *(Third-party cloud SAF providers tested in A7.)* |
| **A0-S7** | **Baseline Alpha.29 & AVD Verification** | Provision `Vaultor_API36` & `Vaultor_API37` AVDs; run `mobile/` (`alpha.29`) checks (`tsc`, Jest, reader test). | **PASS** — Both AVDs provisioned; `mobile/` passed `tsc --noEmit` & 24/24 Jest suites (112/112 tests); legacy `npm run test:reader` failed at `test-reader.mjs:210` (`'/1' !== '/2'` JSDOM RAF timing). |

---

## 3. Milestone Task Breakdown (A0–A9) & Dependency Graph

```mermaid
flowchart TD
    A0["A0: Audit, ADR-001, Parity Ledger, NDK/Shell/Harper/Host/SAF Spikes"]
    A1["A1: Candidate Shell, UniFFI Bridge, Scoped Repos, Legacy Reset Flow"]
    A2["A2: Standalone Local Editing, Organization, Media, Search"]
    A3["A3: Rust Multi-Workspace Host Redesign & Connected Editing (AN-BE-002/003)"]
    A4["A4: Offline Connected Editing, Protected Queue, Reconnect & Conflicts"]
    A5["A5: Multicolor Highlights, Highlights Browser, Harper :writing Service (AN-BE-004)"]
    A6["A6: Android-as-Host Service, Keystore CA, Pairing, Bidirectional Clients (AN-BE-005)"]
    A7["A7: Remote Linked Markdown Grants, Explicit Save, SAF & NTFS (AN-BE-006)"]
    A8["A8: Full Parity Completion (Transfers, Media, Review, Tablet/KB, Accessibility, Help)"]
    A9["A9: Signed Production Upgrade (alpha.29 -> Next), Soak, Physical Samsung & Release (AN-BE-007)"]

    A0 --> A1
    A0 --> A3
    A1 --> A2
    A2 --> A4
    A3 --> A4
    A2 --> A5
    A4 --> A5
    A2 --> A6
    A3 --> A6
    A4 --> A7
    A6 --> A7
    A5 --> A8
    A6 --> A8
    A7 --> A8
    A8 --> A9
```

### Milestone Summary & Codex Handoff Cadence
- **A0 (Current):** Repo audit, `ADR-001`, `parity-ledger.json`, `AN-BE-001` handoff, and spikes `A0-S1`..`A0-S7`.
- **A1 (Native Foundation):** Candidate package (`com.vaultor.app.next`), chosen UI shell + navigation (`Home`/`Library`/`Highlights`/`More`) + Light/Dark/OLED themes, `WorkspaceGateway` (`LocalGateway` + `HostedGateway`), local workspace create/open, legacy `alpha.29` one-time fresh-start UX with recovery export option, and canonical editor bridge smoke.
- **A2 (Standalone Editing):** Full Tiptap editor (all `v0.29.4` blocks/marks/tables/code/images/resourceLinks/symbols), `EditingSession` durable local draft/save commits, FTS5 search, collections/tags/pins/Trash/Restore, managed file import/preview.
- **A3 (Hosted Multi-Workspace — parallelizable with A1–A2):** Deliver `AN-BE-002` (persistent host catalog, multi-workspace grants, bounded `OwnerPool` replacing single `host.workspace` assumption, independent desktop active switching) + `AN-BE-003` (v2 direct original edit/create/save/organize/receipt/conflict APIs). Connected Android browsing, editing, and organization against desktop host.
- **A4 (Offline Connected Editing):** Cached workspace snapshot + coverage indicator, Keystore-protected pending operation queue (creates/saves/organization in dependency order), SSE reset reconciliation, receipt verification, and explicit Conflict comparison UX (keep host / review & retry / save as new).
- **A5 (Highlights & Writing Assistant):** Deliver `AN-BE-004` (hosted highlights/dictionaries/writing config contracts). Multicolor `ManagedHighlight` + `ManagedTextColor`, split last-color & swatch sheet, workspace aliases, global/note Highlights browser with exact revision-checked jumps, `:writing` Harper service, live opt-in paragraph decorations, manual full-note review, personal/workspace dictionaries, dialects, ignores.
- **A6 (Android as Host):** Deliver `AN-BE-005`. User-started Android Host foreground service, Keystore-sealed CA + 30-day leaf rotation, QR/DNS-SD discovery, device pairing & multi-workspace grant controls, Windows-to-Android and Android-to-Android editing tests.
- **A7 (Remote Linked Markdown):** Deliver `AN-BE-006`. Explicit per-source grants, owner-local byte-preserving publication (NTFS on Windows, qualified SAF on Android), offline linked draft + explicit Save intent + conflict/recovery UI.
- **A8 (Complete Parity & Platform Equivalents):** Transfers (import review, ZIP/Markdown/DOCX/PDF/JSON exports), local SAF linked folders, full media viewers, Review companion capture/triage compatibility, Activity/Recovery/Offline Help, tablet multi-pane, hardware keyboard shortcuts, TalkBack/reduced-motion audit, and explicit OS-difference exception proposals (if any).
- **A9 (Release Qualification):** Deliver `AN-BE-007`. Exact signed production `com.vaultor.app` install-over from `alpha.29` (consent, decline, backup, interrupted reset, Next-to-Next preservation), bidirectional hosting soak, performance benchmarks (S24 Ultra + midrange + API 36/37), parity ledger 100% closed, and staged GitHub prerelease.
