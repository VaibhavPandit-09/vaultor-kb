# WH-BE-003 — Writing Assistant Isolated Native Worker, Dictionaries, Ignore Rules & Tests

- **Handoff-ID:** `WH-BE-003`
- **Status:** `READY`
- **Contract-Version:** `3`
- **Branch:** `antigravity/vaultor-writing-highlights-backend`
- **Base-SHA:** `b7be70943b929a98ac5444c9b5badb6e5197578b`
- **Backend-Code-SHA:** `5c1ac8ed30161f87fcd091afc2784aa17d5d5b9d`
- **Commit-Range:** `ce158b3b140624fb15ba0cde6aaf9a5585d05d42..5c1ac8ed30161f87fcd091afc2784aa17d5d5b9d` (plus this handoff doc commit)
- **Depends-On:** `WH-BE-001`, `WH-BE-002`

---

## 1. What Changed, Why & Remaining Work

### 1.1 File List (`5c1ac8ed30161f87fcd091afc2784aa17d5d5b9d`)

| File | Change |
| --- | --- |
| `next/src-tauri/Cargo.toml` & `Cargo.lock` | Pinned `harper-core = { version = "=3.2.0", default-features = false, features = ["concurrent"] }` (drops `harper-thesaurus` / `zstd-sys`). |
| `next/src-tauri/src/writing.rs` | **NEW:** Isolated child-worker runner (`--internal-writing-worker`) with Windows Job Object (`KILL_ON_JOB_CLOSE` + 512 MiB memory cap), `WritingService` lazy lifecycle & epoch fencing, `WritingEngine` (5 dialects including `indian`, modes `off`/`spellingOnly`/`essential`/`enhanced`/`reviewOnly`, periodic `LintGroup` cache reset), Tiptap prose projection with neutral placeholder masking & exact UTF-16 + multi-segment mapping, workspace SQLite + profile `writing-dictionary.json` storage, SHA-256 `contextHash` ignores, and 3 unit tests. |
| `next/src-tauri/src/lib.rs` | Export `pub mod writing;`. |
| `next/src-tauri/src/domain.rs` | Add `Request::WritingData` storage operations and `writing::initialize(&db)` schema setup. |
| `next/src-tauri/src/main.rs` | Call `writing::run_worker_if_requested()`, manage `WritingService`, shut down child worker on `Open`/`New` workspace switch & exit, and expose `#[tauri::command] async fn writing(...)`. |
| `next/src-tauri/src/bin/host.rs` | Call `writing::run_worker_if_requested()` so headless host binary also supports `--internal-writing-worker` (tested by `writing_worker.rs`). |
| `next/src-tauri/tests/writing_worker.rs` | **NEW:** Integration test spawning real `--internal-writing-worker` child process over stdin/stdout JSON IPC. |
| `docs/handoffs/vaultor-writing-highlights/fixtures/contract-v1-fixtures.json` | Updated to Contract v3 marking `writingAssistant` as `IMPLEMENTED_BACKEND_ONLY` matching `CommandRequest`. |

### 1.2 Architecture & Memory Trade-Off Summary

- **Lazy Subprocess Isolation (`--internal-writing-worker`):**
  - `Off` mode spawns **0** child processes and allocates **0 bytes** for Harper.
  - Switching to `Off`, calling `op: "shutdown"`, switching workspaces, or exiting kills the child process immediately so Windows reclaims **100%** of `harper-core` static `LazyLock` allocations (~157–217 MiB private bytes).
  - Analysis runs in `tauri::async_runtime::spawn_blocking` over the child pipe, completely isolated from `vaultor-storage` (SQLite owner thread) and the UI event loop.
- **Explicit Memory Budget Disclosure:** While active, the child worker still allocates **~157–217 MiB Private Bytes** inside `harper-core 3.2.0` (`FstDictionary::curated()` + `MutableDictionary::curated()` + `harper_brill` `LazyLock`s), exceeding the specification's original `<= 50 MiB` aim / `> 100 MiB` review threshold. No silent budget relaxation was performed; owner review/acceptance of this active-mode footprint is required unless `harper-core` itself is forked to omit retaining `MutableDictionary::curated()`.

### 1.3 Known Limitations & Unverified Items

- **Frontend UI (`frontend/src/next/`) is untouched** per backend-only boundary — end-to-end WebView2 typing/IME/decoration/popover/accessibility behavior is **not verified** yet and belongs to Codex.
- **Browser host (`host/browser.rs`):** Desktop Tauri `writing` IPC is implemented; no HTTP browser-host endpoint was added for Writing Assistant (matching spec §8.4: desktop Windows managed notes first).
- **Large-scale Windows Tauri packaged NSIS size delta & 30-minute integrated soak:** Not run in this backend-only branch.

---

## 2. Exact `writing` Tauri Command Contract (`IMPLEMENTED` in `writing.rs` / `main.rs`)

Invoked via Tauri IPC: `invoke('writing', { request })`.

- **`op: "status"`** -> `{ available, engine: "harper-core", engineVersion: "3.2.0", initialized: boolean, isolation: "subprocess", personalWordCount: number }`.
- **`op: "check"`**
  - Fields: `noteId`, `documentRevision`, `checkEpoch` (`u64`), `mode` (`"off" | "spellingOnly" | "essential" | "enhanced" | "reviewOnly"`), `dialect` (`"american" | "british" | "australian" | "canadian" | "indian"`), `blockPaths?` (`string[]`, empty = chunked full-note), `chunkOffset?` (default `0`), `chunkLimit?` (default `100`, max `256` blocks), `checkTables?` (default `true`), `checkHeadings?` (default `true`), `disabledRules?` (`string[]`), `content` (Tiptap JSON `doc`).
  - Returns `{ noteId, documentRevision, checkEpoch, engine, engineVersion, durationMs, truncated, hasMore, lints }`.
  - Each lint: `{ id, rule, kind, message, blockPath, nodePath, utf16Span: { start, end }, segments: [{ nodePath, utf16Span: { start, end }, text }], problemText, contextHash, suggestions: [{ kind: "replace"|"remove"|"insertAfter", text }] }`.
  - Stale epochs or workspace switches fail with `"STALE_CHECK_DISCARDED: ..."`.
- **`op: "rules"`** -> `{ mode?, dialect? }` -> `{ rules: [{ id, description, enabled }], mode }`.
- **`op: "dictionaryList" | "dictionaryAdd" | "dictionaryRemove"`** -> `scope: "workspace" | "personal"`, `word` (1–128 non-whitespace non-control chars, max 10,000 per scope).
- **`op: "ignoreLint"`** (`resourceId`, `contextHash`) / **`op: "clearIgnored"`** (`resourceId`) -> persisted in SQLite `writing_ignored` (`ON DELETE CASCADE`).
- **`op: "getNoteConfig"`** (`resourceId`) / **`op: "setNoteConfig"`** (`resourceId`, `mode: string | null`, `dialect: string | null`) -> persisted in SQLite `writing_note_settings` without modifying `resources.content`.
- **`op: "shutdown"`** -> terminates child worker process immediately, freeing 100% of Harper RAM.

---

## 3. Next Concrete Frontend Steps & Fixtures

1. **Create `frontend/src/next/writing.ts` client + scheduler** calling `invoke('writing', { request })` against [contract-v1-fixtures.json](fixtures/contract-v1-fixtures.json):
   - Lazy-initialize only when `writingAssistant.mode !== 'off'` (or per-note override is active).
   - Debounce active paragraph (`blockPaths: [activeBlockPath]`) at 300–400 ms idle; use `chunkOffset`/`chunkLimit` + `hasMore` for full-note "Review writing".
   - Enforce client-side `checkEpoch` + `documentRevision` fencing before painting ProseMirror decorations or applying an accepted suggestion.
   - Apply suggestions via one undoable ProseMirror transaction using `segments` (`nodePath` + `utf16Span`) after verifying live slice matches `problemText`.
2. **Codex Verification Needed:**
   - ProseMirror decoration rendering & zero layout shift under light/dark/OLED + 100%/125%/150% DPI.
   - Windows IME composition safety, centralized Escape/focus layering for suggestion popovers, and native WebView2 spellcheck suppression when Writing Assistant is active.
   - End-to-end typing latency (`<= 5 ms` p95 typing impact) and 30–60 minute Windows soak.

---

## 4. Verification Evidence (Windows 11, `rustc 1.99.1`, After Final Edit)

- `cargo test` in `next/src-tauri` (full backend Rust suite):
  - `vaultor_next` lib unit tests: **91 passed, 0 failed** (`5.39s`), including `writing::tests::*` (3/3) and `highlights::tests::*` (6/6) and `transfers::tests::multicolor_highlights_and_text_colors_export_and_duplicate_safely`.
  - `vaultor_next` main bin unit tests: **2 passed, 0 failed**.
  - `tests/pdf_worker.rs`: **1 passed, 0 failed** (`1.64s`).
  - `tests/writing_worker.rs`: **1 passed, 0 failed** (`4.44s`, real child process `--internal-writing-worker`).
  - Total: **95 passed, 0 failed, 0 warnings**.
- **Not run:** Frontend `npm test` / `tsc`, WebView2 integrated runtime tests, Windows NSIS installer build/qualification.

---

## 5. Merge Order & Rollback

- **Dependencies:** Builds on `WH-BE-001` and `WH-BE-002` on `antigravity/vaultor-writing-highlights-backend`.
- **Merge Order:** Ready for Codex UI implementation against this backend branch (or review/merge into `codex/vaultor-next-m1` only after coordinated frontend integration & Windows qualification).
- **Safe Disable / Rollback:** Default Writing Assistant mode is `off` (zero child process spawned). `op: "shutdown"` terminates any active child worker immediately.
