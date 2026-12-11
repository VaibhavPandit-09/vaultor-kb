# WH-BE-002 — Highlights Index, Rich Text Color Preferences/Exports & Harper Memory Audit

- **Handoff-ID:** `WH-BE-002`
- **Status:** `READY`
- **Contract-Version:** `2`
- **Branch:** `antigravity/vaultor-writing-highlights-backend`
- **Base-SHA:** `b7be70943b929a98ac5444c9b5badb6e5197578b`
- **Backend-Code-SHA:** `f74b719cb25093f04fd1f63fec64c1c5d6784d67`
- **Commit-Range:** `2e5c88f4a2ca9eb17e03cf41774f628056b7c79a..f74b719cb25093f04fd1f63fec64c1c5d6784d67` (plus this handoff doc commit)
- **Depends-On:** `WH-BE-001`

---

## 1. What Changed, Why & Remaining Work

### 1.1 Spec Reconciliation (`WH-BE-001` Open Questions Resolved)

Using *Vaultor Next — Writing Assistant, Rich Text Colors & Knowledge Capture*:
1. **Colors:** Semantic preset keys (`yellow`, `green`, `blue`, `red`, `orange`, `purple`, `pink`, `gray`) plus validated `#rrggbb` hex (`"default"` also allowed for `textStyle`). Two last-used colors + bounded MRUs (`<= 6`) persist in profile preferences (`desktop.rs`); preset aliases (`highlightAliases`) persist in workspace `settings`.
2. **Highlight Identity:** `highlight` mark stores `attrs.id` (or alias `attrs.highlightId`), `color`, and `createdAt` (nullable for legacy highlights; never fabricated). `textStyle` is presentational only and excluded from `note_highlights`.
3. **Browser & Mutation Safety:** Direct browser `recolor` / `remove` refuse `linked:*`, trashed notes, active `drafts`, and stale revisions so dirty/conflicting notes must edit in the editor.
4. **Exports:** Markdown (`<mark>`/`<span>` with warnings), DOCX (`<w:highlight>`/`<w:shd>` + `<w:color>`), and Typst PDF (`#highlight(fill: rgb(...))` / `#text(fill: rgb(...))`) resolve presets to a readable light-paper print palette and validate custom `#rrggbb`.
5. **Writing Assistant Architecture (Next Batch `WH-BE-003`):** Native Rust `harper-core = "=3.2.0"` (`default-features = false, features = ["concurrent"]`) accepted as preferred engine, isolated in a lazy-initialized, reclaimable child worker process (`--internal-writing-worker`, following `pdf_text.rs`) with paragraph-scoped checking, `AtomicU64` epoch cancellation, and zero SQLite owner-thread work.

### 1.2 File List (`f74b719cb25093f04fd1f63fec64c1c5d6784d67`)

| File | Change |
| --- | --- |
| `next/src-tauri/src/highlights.rs` | **NEW:** Derived `note_highlights` + `highlight_search` FTS5 tables/triggers, `extract_highlights`, `remap_highlight_ids`, `reconcile_note_in_tx`, `rebuild_in_tx`, `Request::Highlights` (`list`, `facets`, `resolveTarget`, `recolor`, `remove`, `rebuild`), color normalization & light-document export RGB mapping, 6 unit/integration tests. |
| `next/src-tauri/src/lib.rs` | Export `pub mod highlights;`. |
| `next/src-tauri/src/domain.rs` | Add `Request::Highlights`, `highlights::initialize(&db)`, and `highlightAliases` / `writingConfig` validation in `Request::Setting`. |
| `next/src-tauri/src/editing.rs` | Call `highlights::reconcile_note_in_tx` inside `Workspace::publish` transaction (`Save` and `CommitDraft`). |
| `next/src-tauri/src/desktop.rs` | Add `validate_highlight_aliases`, `validate_writing_config`, and profile preference keys (`lastHighlightColor`, `lastTextColor`, `recentHighlightColors`, `recentTextColors`, `writingAssistant`); raise `preferences.json` limit to 32 KiB. |
| `next/src-tauri/src/transfers/duplication.rs` | Remap highlight IDs (`remap_highlight_ids`) and reconcile `note_highlights` on note duplication. |
| `next/src-tauri/src/transfers/portable.rs` | Remap highlight IDs and reconcile `note_highlights` on workspace archive Merge. |
| `next/src-tauri/src/transfers.rs` | Reconcile `note_highlights` on note import and archive Replace/Restore; add `multicolor_highlights_and_text_colors_export_and_duplicate_safely` test. |
| `next/src-tauri/src/transfers/exports.rs` | Multicolor `highlight` + `textStyle` support in Markdown (`<mark>`/`<span>` + bounded warning) and DOCX (`<w:highlight>`/`<w:shd>` + `<w:color>`). |
| `next/src-tauri/src/transfers/exports/pdf.rs` | Multicolor `highlight` + `textStyle` support in Typst PDF (`#highlight(fill: rgb(...))` / `#text(fill: rgb(...))`). |
| `experiments/harper-probe/Cargo.toml` & `Cargo.lock` & `src/main.rs` & `results/memory-audit-windows.json` | Tested `default-features = false, features = ["concurrent"]` and component-by-component Windows memory breakdown + paragraph-scoped latency. |
| `docs/handoffs/vaultor-writing-highlights/fixtures/contract-v1-fixtures.json` | Updated to Contract v2 (separating `IMPLEMENTED` Highlights/Preferences/Exports from `PROPOSED_MOCK_ONLY` Writing Assistant). |

### 1.3 Known Limitations & Remaining Work

- **`Request::Writing` (Writing Assistant) is NOT YET IMPLEMENTED** — remains `PROPOSED_MOCK_ONLY` until `WH-BE-003`.
- **Browser host (`host/browser.rs`):** Desktop Tauri IPC (`workspace` command) is implemented; the optional HTTPS browser adapter routes are unchanged.
- **Large-workspace highlight scale (10,000+ highlights):** Not yet benchmarked.
- **Markdown table-cell inline HTML (`exports.rs:84`):** `markdown_table` uses `pulldown_cmark` and currently passes through only `<u>`/`</u>`; `<mark>`/`<span>` inside Markdown table cells will strip to text unless explicitly allowed later.

---

## 2. Implemented APIs, Schemas, Revision Rules & Migration

### 2.1 `Request::Highlights` (IMPLEMENTED in `highlights.rs` / `domain.rs`)

Invoked over Tauri IPC `workspace({ request: { kind: "highlights", request: ... } })`.

- **`op: "list"`**
  - Optional filters: `query` (`<= 256` chars, `<= 12` tokens), `searchTitle` (`bool`), `searchHeadings` (`bool`), `colors` (`string[]`, OR semantics), `collection` (`string | null`), `includeChildCollections` (`bool`), `tag` (`string | null`), `tags` (`string[]`, `<= 12`), `anyTag` (`bool`), `resourceId` (`string | null`), `dateFrom` / `dateTo` (`string | null`), `includeTrashed` (`bool`, default `false`).
  - `order`: `"newest"` (default) | `"oldest"` | `"noteTitle"` | `"documentOrder"` | `"relevance"`.
  - `limit`: `1..=100` (default `50`), `cursor`: `{ generation, offset, ... }` bound to `search_generation`.
  - Returns `{ items, next, total, generation, indexComplete }`.
- **`op: "facets"`**
  - Fields: `collection`, `includeChildCollections`, `resourceId`, `includeTrashed`.
  - Returns `{ colors: [{ color, count }], totalHighlights, totalNotes, generation, indexComplete }`.
- **`op: "resolveTarget"`**
  - Fields: `resourceId`, `highlightId`, `expectedRevision?`.
  - Returns `{ status, resourceId, committedRevision, highlightId, blockPath, nodePath, utf16Span, matchedText?, fallbackReason }` where `status` is `"resolved" | "stale_revision" | "unsaved_draft" | "highlight_missing" | "trashed" | "missing_resource"`.
- **`op: "recolor"` / `op: "remove"`**
  - Fields: `resourceId`, `expectedRevision`, `highlightId` (+ `color` for `recolor`).
  - Refuses `linked:*`, trashed notes (`HIGHLIGHT_TARGET_UNAVAILABLE`), active drafts (`DRAFT_PROTECTED`), and revision mismatch (`NOTE_REVISION_CONFLICT`). Updates `resources.content`, increments `revision`, reconciles `note_highlights` atomically, returns `{ resourceId, revision, highlightId, color }`.
- **`op: "rebuild"`**
  - Rebuilds `note_highlights` and `highlight_search` idempotently without modifying `resources.content`. Returns `{ indexedNotes, indexedHighlights, skippedInvalid }`.

### 2.2 Profile Preferences & Workspace Settings (IMPLEMENTED in `desktop.rs` / `domain.rs`)

- **Profile (`Request::Preferences`):** Added `lastHighlightColor`, `lastTextColor`, `recentHighlightColors` (`<= 6`), `recentTextColors` (`<= 6`), `writingAssistant` (`{ mode, dialect, showExplanations, checkTables, checkHeadings, disabledRules }`). Limit raised from `16384` to `32768` bytes.
- **Workspace (`Request::Setting`):** Added `"highlightAliases"` (`<= 8` preset keys -> 1–64 char labels) and `"writingConfig"`.
- **SQLite Migration (`highlights::initialize`):** Idempotently creates `note_highlights`, `highlight_search` (FTS5 + insert/delete triggers), and `highlight_index_meta`, backfilling existing managed notes once on upgrade without altering note revisions.

---

## 3. Harper Memory Investigation & Trade-Off Evidence

Measured on Windows 11 (`10.0.26340`), Intel Core Ultra 7 255HX (20 logical cores), 15,805 MB RAM, `rustc 1.99.1`, `harper-core = "=3.2.0"` with `default-features = false, features = ["concurrent"]` (`experiments/harper-probe/results/memory-audit-windows.json`):

1. **Binary Size Impact:** Dropping `thesaurus` (`harper-thesaurus` + `zstd-sys` C build dep) reduced stripped `harper-probe.exe` from **16,624,128 bytes (15.85 MiB)** to **12,270,080 bytes (11.70 MiB)** (**-4.15 MiB / -26%**).
2. **Memory Attribution (`--memory-audit` Private Bytes delta from `679,936 B` baseline):**
   - `1_afterFstDictionaryCurated`: **+132.18 MiB** (`139.28 MB` Private, `109.11 MB` WS)
   - `2_afterSpellOnlyLintGroup`: **+147.41 MiB** (`155.25 MB` Private)
   - `3_afterFirstDocumentAndBrillTagger`: **+153.73 MiB** (`161.88 MB` Private)
   - `4_afterFullCuratedLintGroup`: **+156.75 MiB** (`165.04 MB` Private)
   - `5_afterMedium25KB`: **+229.08 MiB** (`240.89 MB` Private — `LintGroup` LRU caches)
   - `6_afterLarge283KB`: **+245.71 MiB** (`258.32 MB` Private)
   - `7_afterDropLinterAndDocs_LazyLockRetained`: **+217.03 MiB** (`228.25 MB` Private, `172.95 MB` WS) — **permanently retained** after dropping all `Document` and `LintGroup` instances because `FstDictionary::curated()`, `MutableDictionary::curated()`, and `harper_brill` statics live in `LazyLock` globals!
3. **Paragraph-Scoped Checking Latency (30 edits on ~600 B paragraph):**
   - **p50 = 4.93 ms**, **p95 = 7.13 ms**, **max = 18.27 ms** (well under the `<= 100 ms` paragraph budget).
4. **Trade-Off Analysis & Decision for `WH-BE-003`:**
   - **Why memory exceeds `<= 50 MiB` (and `> 100 MiB`):** `harper-core 3.2.0`'s `FstDictionary::curated()` internally materializes `MutableDictionary::curated()` (`WordMap`) in a static `LazyLock` alongside the compiled FST, retaining ~132–217 MiB permanently in whichever process hosts `harper-core`. Reducing this inside the active process would require forking `harper-core` (e.g., build-time FST serialization without retaining `MutableDictionary::curated()`).
   - **Adopted Mitigation (No Silent Budget Relaxation):** Run `harper-core` inside a **lazy-spawned, reclaimable child worker subprocess** (`--internal-writing-worker` with Windows Job Object bounds, matching `pdf_text.rs`), keeping `Off` mode at **0 MiB**, reclaiming **100%** of Harper's RAM immediately when turned `Off` or switching workspaces, and keeping `LintGroup` caches small via **paragraph-scoped checks** — while explicitly disclosing to the owner that **while active**, the child worker process adds **~157–217 MiB Private Bytes** (`> 100 MiB` spec review threshold).

---

## 4. Next Concrete Frontend Steps & Test Results

- **Frontend Steps (using [contract-v1-fixtures.json](fixtures/contract-v1-fixtures.json)):**
  1. Enable `Highlight.configure({ multicolor: true })` (extending attrs with `id` and `createdAt`) and `@tiptap/extension-text-style` + `@tiptap/extension-color` in `NextEditor.tsx` (managed notes only; keep linked Markdown refused).
  2. Wire selection toolbar / header disclosure color split-buttons and palette to `Request::Preferences` (`lastHighlightColor`, `lastTextColor`, `recentHighlightColors`, `recentTextColors`) and `Request::Setting` (`highlightAliases`).
  3. Build the Workspace Highlights Browser route against `Request::Highlights` (`list`, `facets`, `resolveTarget`, `recolor`, `remove`) and verify keyboard/Escape/reduced-motion/scaling on Windows.
  4. Keep `Request::Writing` UI against mocks only until `WH-BE-003`.

- **Actual Backend Checks Run (Windows 11, `rustc 1.99.1`, after final edit):**
  - `cargo test highlights::tests`: **6 passed, 0 failed** (`0.11s`)
  - `cargo test multicolor_highlights_and_text_colors_export_and_duplicate_safely`: **1 passed, 0 failed** (`0.44s`)
  - `cargo test m2_tests`: **5 passed, 0 failed** (`1.35s`)
  - `cargo test m5_tests`: **7 passed, 0 failed** (`0.21s`)
  - `experiments/harper-probe`: `cargo build --release` (`12,270,080` bytes) + `--memory-audit` exited 0.
  - **Not run:** Full `cargo test` across all 88 tests (only targeted suites run per `AGENTS.md`), WebView2 UI integration, NSIS packaging.

---

## 5. Merge Order & Rollback

- **Merge Order:** Still do not merge; `WH-BE-003` (Writing Assistant backend) follows on this branch.
- **Rollback:** Revert `f74b719cb25093f04fd1f63fec64c1c5d6784d67` or drop `antigravity/vaultor-writing-highlights-backend`; existing M2 databases without `note_highlights` remain untouched if `highlights::initialize` is removed.
