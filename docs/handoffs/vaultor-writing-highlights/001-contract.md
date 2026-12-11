# WH-BE-001 — Contract v1 & Harper Feasibility Qualification

- **Handoff-ID:** `WH-BE-001`
- **Status:** `READY` (Contract & Feasibility Milestone; **no production backend endpoints are shipped yet** — unshipped endpoints and schemas below are labeled `PROPOSED` or `MOCKED`)
- **Contract-Version:** `1`
- **Branch:** `antigravity/vaultor-writing-highlights-backend`
- **Base-SHA:** `b7be70943b929a98ac5444c9b5badb6e5197578b` (`origin/codex/vaultor-next-m1`)
- **Backend-Code-SHA:** `b208c33f7a9a0df88a0ea6a951673606c991d057`
- **Commit-Range:** `b7be70943b929a98ac5444c9b5badb6e5197578b..b208c33f7a9a0df88a0ea6a951673606c991d057` (plus this handoff doc commit)
- **Original Specification Status:** **Unavailable** — the referenced *Vaultor Next — Writing Assistant, Rich Text Colors & Knowledge Capture* specification was not present in the assignment prompt or in `origin/codex/vaultor-next-m1`. Per assignment rules, this batch delivers **Milestone 1 (Contract & Feasibility) only** and lists the unanswered product/spec questions blocking broad implementation.

---

## 1. What Changed, Verified Base & Unanswered Questions

### 1.1 Files Added in Backend Code Commit (`b208c33f7a9a0df88a0ea6a951673606c991d057`)

| Path | Purpose | Status |
| --- | --- | --- |
| `experiments/harper-probe/.gitignore` | Excludes `target/` and `node_modules/` | Qualification probe |
| `experiments/harper-probe/Cargo.toml` | Isolated probe crate pinning `harper-core = "=3.2.0"` | Qualification probe |
| `experiments/harper-probe/Cargo.toml` / `Cargo.lock` | Locked 542-package native dependency tree | Qualification probe |
| `experiments/harper-probe/src/main.rs` | Native Rust probe (cold/warm/typing latency, Windows memory/CPU, Unicode spans, Tiptap masking, cancellation, quality) | Qualification probe |
| `experiments/harper-probe/wasm-node/package.json` & `package-lock.json` | Isolated Node WASM probe pinning `harper.js@3.2.0` | Qualification probe |
| `experiments/harper-probe/wasm-node/probe.mjs` | Node V8/WASM `LocalLinter` comparison on equivalent inputs | Qualification probe |
| `experiments/harper-probe/results/native-windows.json` | Measured Windows 11 native Rust benchmark JSON | Evidence |
| `experiments/harper-probe/results/wasm-node-windows.json` | Measured Windows 11 Node WASM benchmark JSON | Evidence |
| `docs/handoffs/vaultor-writing-highlights/fixtures/contract-v1-fixtures.json` | Reusable mock payloads for UI development | Mock fixtures |

No production Rust files in `next/src-tauri/` and no frontend files in `frontend/` were modified.

### 1.2 Verified Current Baseline (`OBSERVED` on `b7be7094`)

1. **Storage & Worker Model (`next/src-tauri/src/worker.rs`, `domain.rs`):**
   - One dedicated `vaultor-storage` thread owns `rusqlite::Connection` (`PRAGMA user_version=2`, `WAL`, `synchronous=FULL`) and exclusive `workspace.lock` (`fs2`).
   - All workspace IPC calls serialize through `Request` enum (`#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]`) dispatched via `#[tauri::command] async fn workspace` in `next/src-tauri/src/main.rs`.
   - `Worker::start` supports `Request::Open`/`New` workspace switching, `Request::Preferences` (atomic temp-write + rename to profile `preferences.json`, 16 KiB limit), and `Worker::storage()` (`Storage::call` / `call_host`) for background tasks gated by workspace path.
2. **Editing, Save & Recovery (`next/src-tauri/src/editing.rs`, `frontend/src/next/editing.ts`):**
   - `editing::document` validates `content.type == "doc"`, `content.content` is a JSON array, and serialized JSON length `<= 8 MiB`.
   - Managed notes use protected drafts (`drafts` table keyed by `resource_id`, `base_revision`, `token`, `sequence`, capped at 64 notes / 32 MiB) and optimistic revision CAS (`UPDATE resources ... WHERE id=?3 AND revision=?4`).
   - `Request::Save` and `Request::CommitDraft` atomically increment `revision`, update `updated_at`, delete the matching `drafts` row, and trigger `search_update` + `resource_links_save`.
   - `EditingSession` (`frontend/src/next/editing.ts`) debounces `draft` protection at 250 ms (1000 ms deadline) and `commitDraft` autosave at `autosaveDelay` (0–1000 ms).
3. **Document Marks & Linked Markdown (`frontend/src/next/NextEditor.tsx`, `next/src-tauri/src/linked/markdown.rs`):**
   - **Observed mismatch:** Legacy `frontend/src/components/editor/BlockEditor.tsx:177` configures `Highlight.configure({ multicolor: true })`, whereas `frontend/src/next/NextEditor.tsx:55` mounts plain `Highlight` (without `multicolor: true`). Neither `NextEditor.tsx` nor `frontend/package.json` includes `@tiptap/extension-text-style` or `@tiptap/extension-color`.
   - **Linked Markdown boundary (`linked/markdown.rs:328`):** `parse`/`patch` explicitly allows only `bold`, `italic`, `strike`, `code`, and `link` marks; any other mark (including `underline`, `highlight`, `textStyle`) is rejected with `"{k} formatting is not supported by linked Markdown Save"`.
   - **Exports (`transfers/exports.rs`, `transfers/exports/pdf.rs`):** Typst PDF (`pdf.rs:139`) and DOCX (`exports.rs:651`) currently hardcode yellow (`#fff2a8` / `yellow`) for `highlight` regardless of attrs; Markdown export (`exports.rs:280`) emits an issue `"An editor mark has no Markdown equivalent"` for `highlight` and `textStyle`.
4. **References & Occurrence Lookup (`next/src-tauri/src/references.rs`):**
   - `managed_occurrences` traverses `json_tree(r.content)`, constructs slash-separated child index paths (`nodePath`, e.g., `"1/1"`) from `fullkey`, caps occurrences at 20 per row and pages at 30 rows, and returns `sourceRevision` alongside each item's `revision`.
   - Exact jump validation (`docs/workspace/REFERENCES.md:43`) rechecks saved revision, local draft state, and child-index target match; when stale or dirty, the UI opens the note safely with a fallback notice.
5. **Search (`next/src-tauri/src/search.rs`):**
   - `note_search` FTS5 table (`tokenize='unicode61 remove_diacritics 2', prefix='2 3'`) is maintained synchronously by SQLite triggers (`search_insert`, `search_update`, `search_delete`) extracting `key='text' AND type='text'` from `json_tree(content)`.
   - `search_snippet` emits plain text bounded to 400 **UTF-16** code units with half-open `{ start, end }` UTF-16 highlight offsets.
   - `SearchCursor` binds `options` + `search_generation` + `seq` + `key`; stale cursors return `"Search changed; refresh results to continue paging"`.
6. **Preferences & Behavior (`next/src-tauri/src/desktop.rs`):**
   - `validate` and `validate_behavior` use a strict key allowlist (`maxVisiblePanes`, `noteOpening`, `autosaveDelay`, `focusMode`, appearance keys, `shortcuts`), 16 KiB max JSON size. Any new writing-assistant or highlight preferences MUST be explicitly added to `desktop::validate` (and/or `validate_behavior` if workspace-scoped).
7. **Windows Packaging & Security Constraints (`next/src-tauri/Cargo.toml`, `build.rs`, `tauri.conf.json`, `tauri.windows-release.conf.json`, `host/browser.rs`):**
   - `tauri.conf.json` enforces `script-src 'self'` (no `'wasm-unsafe-eval'`, no `blob:` worker URLs). `host/browser.rs` enforces the same `script-src 'self'`.
   - `build.rs` embeds `frontend/dist-next-browser` via `include_bytes!` into both `vaultor-next` and `vaultor-next-host` binaries. Any large WASM asset placed in `dist-next-browser` directly bloats the compiled Rust executables.
   - `next/scripts/build-windows.ps1` compiles `LegacyReplacement.cs` + `tauri build --bundles nsis` and runs `validate-help.mjs`.

### 1.3 Unanswered Questions (Blocked on Missing Original Spec)

Because the original *Vaultor Next — Writing Assistant, Rich Text Colors & Knowledge Capture* specification was unavailable, the following product decisions must be confirmed before backend implementation begins:

1. **Color Palette & Attributes:**
   - Are font colors (`textStyle.attrs.color`) and highlight colors (`highlight.attrs.color`) restricted to a curated theme-token/hex palette (and/or custom `#RRGGBB`), and should palette choices adapt or normalize across Light / Dark / OLED themes?
2. **Knowledge Capture Metadata on Highlights:**
   - Beyond `id` and `color`, do durable highlights carry capture metadata in mark attrs (e.g., `createdAt`, `note`/annotation, `category`/semantic label, `sourceQuote`), or is Knowledge Capture strictly a highlight-color-indexed excerpt browser?
   - Can a user attach multiple overlapping highlights or split/merge highlights with distinct IDs, or does Tiptap's single-mark-per-type model (`excludes` / merging adjacent equal attrs) apply?
3. **Writing Assistant Scope & Triggering Policy:**
   - Given the measured Harper latency (Section 3: ~108 ms/edit on 24 KB, ~1,100 ms/edit on 256 KB), is live checking debounced (e.g., 750–1500 ms idle) and scoped to changed blocks/paragraphs for large notes, or **on-demand only** above a note size threshold (e.g., >32 KB)?
   - Should Writing Assistant checks run on **managed notes only**, or also read-only/on-demand on **linked Markdown** buffers (never auto-writing external files)?
   - Should Writing Assistant also be exposed over the optional HTTPS browser host (`/api/next/browser/v1/...`), or remain desktop-only (`vaultor-next`)?
4. **User Dictionary & Ignored Lints Scope:**
   - Are custom dictionary words and ignored-lint hashes **workspace-scoped** (SQLite + optional portable archive inclusion) or **profile-scoped** (`app_data_dir`)?
   - Which Harper rules should be disabled by default for Vaultor technical notes (e.g., `UseTitleCase`, `OrthographicConsistency`, `Spaces`)?
5. **Export Fidelity Requirements:**
   - Should Markdown export emit `<mark data-color="...">` / `<span style="color:...">` HTML for colors & highlights, or remain plain/warned? Should DOCX and Typst PDF preserve exact highlight & text colors (within safe CSS/hex validation)?
6. **Trash & Drafts in Highlights Browser:**
   - Should the Workspace Highlights Browser strictly reflect **committed revisions** only (like FTS5 `note_search`), or optionally surface an indicator (`hasDraft: true`) when a note has uncommitted draft changes?

---

## 2. Backend-to-Frontend Contract v1

All contracts in Section 2.1–2.4 marked **`PROPOSED`** are **not yet implemented** in Rust. Existing behavior is marked **`OBSERVED`**.

### 2.1 Managed Notes vs. Linked Markdown & Mark Model

| Aspect | Managed Notes (`resources`, `id` UUID) | Linked Markdown (`linked:<uuid>`) |
| --- | --- | --- |
| **Font Color (`textStyle`)** | **`PROPOSED`:** Supported in Tiptap JSON (`marks: [{ "type": "textStyle", "attrs": { "color": "#rrggbb" } }]`). Presentational only; never indexed in `note_highlights`. | **`OBSERVED`:** Refused on Save by `linked/markdown.rs:328` (`textStyle formatting is not supported by linked Markdown Save`). No automatic external file writes. |
| **Durable Highlight (`highlight`)** | **`PROPOSED`:** Supported with `attrs: { "id": "<uuid-or-hl-id>", "color": "#rrggbb" }` (optional `createdAt` TBD). Indexed into `note_highlights` on commit. | **`OBSERVED`:** Refused on Save by `linked/markdown.rs:328` (`highlight formatting is not supported by linked Markdown Save`). |
| **Legacy / Imported Marks** | **`PROPOSED`:** Existing `highlight` marks lacking `id` or `color` (e.g., `{"type":"highlight"}` from pre-v1 notes) remain valid in `resources.content`; assigned deterministic fallback color `"#fef08a"` and synthetic index key `legacy:<resource_id>:<node_path>:<span_start>` in `note_highlights` until edited/normalized by the editor. | N/A |

#### Highlight Identity, Revision & Lifecycle Rules (`PROPOSED`)

1. **Authoritative Source:** `resources.content` (committed Tiptap JSON) is authoritative. `note_highlights` is a **derived SQLite index** (like `note_search` and `resource_links`), excluded from `vaultor-next` authoritative truth and rebuildable from `resources.content`.
2. **Identity Stability & Duplication:**
   - The editor assigns a fresh UUID (`id`) when creating a highlight mark.
   - **Undo / Redo:** Preserves the mark's `id` within the transaction history.
   - **Split within a note (e.g., pressing Enter inside a highlighted paragraph):** Both resulting text nodes may share the same `id` across blocks; `note_highlights` groups or indexes occurrences per `(resource_id, highlight_id, occurrence_index)` so contiguous/split spans under one `id` remain navigable.
   - **Copy / Paste (same note or cross-note):** If the editor duplicates a highlight `id` into a different note (or disjoint pasted block), `note_highlights` keys rows by `(resource_id, highlight_id, occurrence_idx)` rather than globally unique `highlight_id` across the workspace, preventing SQLite `UNIQUE` constraint failures from blocking `Save`/`CommitDraft`. (Frontend should still regenerate `id` on cross-note/disjoint paste so copied highlights get distinct IDs.)
   - **Multiple panes (`SharedNoteDocuments`):** Shared transactions preserve `id` identically across panes; `EditingSession` serializes draft & commit writes per note ID.
3. **Font Color Separation:** `textStyle` (`color`) is ignored by `note_highlights` extraction and never appears in Workspace Highlights Browser results.
4. **Index Consistency & Failure Isolation:**
   - `note_highlights` updates inside the `Save` / `CommitDraft` / `Merge` / `Replace` SQLite transaction (or trigger/helper called within that transaction).
   - If highlight extraction encounters malformed or unexpected mark attrs, it skips/falls back gracefully (or logs diagnostic) rather than corrupting or dropping `resources.content` or `drafts`.
   - `Workspace::open` / diagnostics exposes a rebuild operation so `note_highlights` can always be reconstructed from `resources`.
5. **Drafts, Trash, Restore & Portable Archives:**
   - **Drafts (`drafts`):** Uncommitted drafts are NOT indexed in `note_highlights` (matches `note_search` FTS5). Highlight browser items include `hasDraft: boolean` so UI can warn before jumping.
   - **Trash / Restore:** `resource_state.trashed = 1` hides a note's highlights from default `highlights.list` queries (`includeTrashed: false`); restoring the note makes its highlights visible again without re-parsing. Permanent purge deletes rows via `ON DELETE CASCADE` on `resources(id)`.
   - **Portable Archives (`transfers/portable.rs`):** Highlight marks live inside `resources.content`, so archives v5–v10 already carry them! On **Merge**, `transfers/portable.rs` rewrites `resourceLink`/`image`/`table` IDs; `note_highlights` rebuilds cleanly for the newly allocated `resource_id`s with zero schema bump required unless archive-level highlight metadata outside `resources.content` is later requested.
   - **Note Exports (`transfers/exports.rs`, `pdf.rs`):** Proposed adaptation: preserve valid `#RRGGBB` highlight/text colors in DOCX (`<w:highlight>` / `<w:shd>` + `<w:color>`) and Typst PDF (`#highlight(fill: rgb(...))` / `#text(fill: rgb(...))`) with strict `#RRGGBB` allowlisting.

### 2.2 Workspace Highlights Browser & Exact-Jump Contract (`PROPOSED — NOT YET IMPLEMENTED`)

Dispatched via new `Request::Highlights { request: HighlightsRequest }` variant on `workspace` Tauri IPC (`next/src-tauri/src/main.rs`).

#### Commands & Payloads (`PROPOSED`)

- **Request envelope:**
  ```json
  { "kind": "highlights", "request": { "op": "...", ... } }
  ```
- **Operations:**
  1. `op: "list"`
     - **Fields:**
       - `query?: string` (max 256 chars; literal substring/FTS match on highlighted text + surrounding excerpt)
       - `color?: string | null` (exact normalized `#rrggbb` filter)
       - `collection?: string | null` (collection UUID)
       - `tag?: string | null` (tag UUID)
       - `resourceId?: string | null` (scope to one note)
       - `includeTrashed?: boolean` (default `false`)
       - `order?: "updated" | "created" | "noteTitle"` (default `"updated"`)
       - `cursor?: HighlightsCursor | null` (bound to `generation`)
       - `limit?: number` (clamped `1..=100`, default `50`)
     - **Response:** `{ items: HighlightSummary[], next: HighlightsCursor | null, total: number, generation: number }`
     - **`HighlightSummary` fields:**
       - `highlightId: string`
       - `resourceId: string`
       - `resourceTitle: string`
       - `committedRevision: number`
       - `updatedAt: string`
       - `color: string` (`#rrggbb`)
       - `excerpt: string` (bounded plain text around highlight, max 400 UTF-16 code units)
       - `excerptHighlight: { start: number, end: number }` (half-open UTF-16 offsets inside `excerpt`)
       - `nodePath: string` (slash-separated child-index path matching `references.rs`, e.g., `"1/1"`)
       - `utf16Span: { start: number, end: number }` (half-open UTF-16 offsets within the target text node / paragraph)
       - `collections: { id: string, name: string }[]`
       - `tags: { id: string, name: string, color: string }[]`
       - `hasDraft: boolean`
  2. `op: "facets"`
     - **Fields:** `includeTrashed?: boolean`, `collection?: string | null`
     - **Response:** `{ colors: { color: string, count: number }[], totalHighlights: number, totalNotes: number, generation: number }`
  3. `op: "resolveTarget"`
     - **Fields:** `resourceId: string`, `highlightId: string`, `expectedRevision?: number`
     - **Response (`ResolveHighlightTarget`):**
       - `status: "resolved" | "stale_revision" | "unsaved_draft" | "highlight_missing" | "trashed" | "missing_resource"`
       - `resourceId: string`
       - `committedRevision: number | null`
       - `highlightId: string`
       - `nodePath: string | null`
       - `utf16Span: { start: number, end: number } | null`
       - `fallbackReason: string | null`
     - **Exact-Jump Fallback Rules:**
       - `resolved`: `committedRevision` matches (or `expectedRevision` omitted), no blocking draft, and `highlightId` is found in committed `resources.content` -> UI opens note and selects/scrolls to `(nodePath, utf16Span)`.
       - `unsaved_draft`: Note has an active entry in `drafts` -> UI opens the note (preserving/recovering draft per existing `EditingSession`), does **not** force a stale jump, and shows `fallbackReason`.
       - `stale_revision`: `committedRevision != expectedRevision` and `highlightId` was moved/located -> backend returns fresh `nodePath`/`utf16Span` if `highlightId` still exists, or transitions to `highlight_missing` if removed; UI either jumps to fresh locator with notice or opens at top.
       - `highlight_missing`: Note exists and is active, but `highlightId` was deleted in a newer revision -> open note at default position and display `fallbackReason`.
       - `trashed` / `missing_resource`: Do not open editor; surface explicit actionable state (`Restore` or unavailable notice).
  4. `op: "rebuild"`
     - Rebuilds `note_highlights` transactionally from active/trashed `resources` in bounded batches (outside UI thread, returning `{ indexedNotes, indexedHighlights, skippedInvalid }`).

### 2.3 Writing Assistant Contract (`PROPOSED — NOT YET IMPLEMENTED`)

Dispatched via `Request::Writing { request: WritingRequest }` (routing to an isolated background `WritingWorker` thread, **never** blocking `vaultor-storage` SQLite transactions or the UI thread).

#### Commands & Payloads (`PROPOSED`)

1. `op: "status"`
   - **Response:** `{ available: boolean, engine: "harper-core", engineVersion: "3.2.0", initialized: boolean, workerBusy: boolean, defaultMode: "onDemand" | "debounced", activeDialect: "american" | "british" | "australian" | "canadian" | "indian", customWordCount: number, ruleCount: number }`
2. `op: "check"`
   - **Request:**
     - `noteId: string`
     - `documentRevision: number` (or string for linked read-only preview if ever enabled)
     - `checkEpoch: number` (client-monotonic `u64` per note/pane; worker drops queued requests with `checkEpoch < latest_epoch_for_note`)
     - `dialect?: "american" | "british" | "australian" | "canadian" | "indian"`
     - `mode?: "onDemand" | "debounced"`
     - `blockScope?: { nodePath: string } | null` (optional single-block check for fast typing-path updates on large notes)
     - `content: Value` (validated Tiptap JSON `doc`, max 8 MiB; or plain-text segments)
   - **Response:**
     - `noteId: string`
     - `documentRevision: number`
     - `checkEpoch: number`
     - `engine: "harper-core"`
     - `engineVersion: "3.2.0"`
     - `durationMs: number`
     - `truncated: boolean`
     - `lints: WritingLint[]`, where each `WritingLint` contains:
       - `id: string`
       - `rule: string` (Harper rule key, e.g. `"AnA"`, `"The"`, `"SpellCheck"`)
       - `kind: string` (e.g. `"Spelling"`, `"Typo"`, `"Grammar"`, `"Style"`, `"Punctuation"`, `"Miscellaneous"`)
       - `message: string` (plain text; never inject unescaped HTML into Tiptap)
       - `nodePath: string` (slash-separated Tiptap child path to target `text` node)
       - `utf16Span: { start: number, end: number }` (half-open **UTF-16 code-unit** span relative to the target text node's `.text` string!)
       - `problemText: string`
       - `contextHash: string` (decimal/hex u64 from `harper_core` context hash for stable ignore)
       - `suggestions: { kind: "replace" | "remove" | "insertAfter", text: string }[]`
3. `op: "rules"` / `op: "setRules"`
   - Read/update rule toggles (`Record<string, boolean | null>`) and dialect.
4. `op: "dictionaryList"` / `op: "dictionaryAdd"` / `op: "dictionaryRemove"`
   - Manage user custom dictionary words (max 10,000 words, max 128 chars/word, trimmed, no control chars).
5. `op: "ignoreLint"`
   - Persist `contextHash` so a dismissed suggestion stays suppressed.

#### Offset, Masking, Revision Fencing & Privacy Rules (`PROPOSED`)

- **Offset Unit Contract:** `harper-core` produces `Span<char>` (Unicode scalar indices). The Rust backend **always** converts `Span<char>` -> UTF-16 code-unit offsets (`utf16Span`) and maps back to Tiptap `(nodePath, localUtf16Start..localUtf16End)` before returning over IPC. The frontend uses `utf16Span` directly with JS strings / ProseMirror positions (`nodeStartPos + utf16Start`).
- **Tiptap Masking Contract:** `codeBlock`, inline `code` marks, `link` marks (URLs), `resourceLink`, and `image` nodes are excluded from checking. **Crucial probe finding:** excluded inline spans must be bridged with a **neutral non-space placeholder** (not deleted to `""`), otherwise adjacent spaces collapse into `"  "` and cause false `Spaces` lints.
- **Revision Fencing & Stale Discard:**
  - Worker checks `checkEpoch == latest_epoch` both **before** starting `Document::new` and **before** returning results. Superseded requests return `STALE_CHECK_DISCARDED` (or are dropped before emission).
  - The frontend MUST also verify `response.noteId`, `response.documentRevision`, and `response.checkEpoch` against the live editor state before rendering decorations or applying any user-accepted suggestion.
  - Suggestions are **never** auto-applied by backend or frontend; the editor applies an explicitly accepted suggestion as a single undoable ProseMirror transaction only if the target slice still matches `problemText`.
- **Privacy:** All checking runs 100% locally in-process; zero note prose leaves the device or enters logs/diagnostics.

### 2.4 Error States & Limits (`OBSERVED` + `PROPOSED`)

- **Limits (`OBSERVED`):** Max note JSON `8 MiB` (`editing.rs:28`); max drafts `64 notes / 32 MiB` (`editing.rs:65`); search query `256 chars` (`search.rs:113`); preferences JSON `16 KiB` (`desktop.rs:12`).
- **Proposed Writing & Highlights Limits:** Highlight browser page `1..=100` (default 50), excerpt `400` UTF-16 units; Writing check single request `<= 8 MiB` Tiptap JSON, max returned lints per check `500` (`truncated: true` above cap), custom dictionary `<= 10,000` words.
- **Error Codes (`PROPOSED` typed strings / problem details matching existing backend style):**
  - `UNSUPPORTED_LINKED_MARK` — attempting to save `highlight` or `textStyle` in linked Markdown (observed today).
  - `STALE_CHECK_DISCARDED` — check superseded by newer `checkEpoch`.
  - `WRITING_WORKER_UNAVAILABLE` — worker failed to initialize or stopped.
  - `HIGHLIGHT_TARGET_UNAVAILABLE` — note missing or trashed on `resolveTarget`.
  - `INVALID_COLOR_FORMAT` — color is not normalized `#rrggbb`.

---

## 3. Harper 3.2.0 Feasibility Qualification Report

### 3.1 Environment, Versions & Exact Commands

- **Host OS:** Microsoft Windows 11 Home Insider Preview Single Language (`10.0.26340`, Build `26340`)
- **CPU:** Intel Core Ultra 7 255HX (20 cores / 20 logical processors, 2400 MHz base)
- **RAM:** 15,805 MB physical
- **Toolchains:** `rustc 1.99.1 (58cf8f9c3 2026-10-13)`, `cargo 1.99.1`, `Node.js v24.18.1`
- **Pinned Versions:** `harper-core = "=3.2.0"` (Rust, Apache-2.0), `harper.js = "3.2.0"` (npm/WASM, Apache-2.0)
- **Commands Executed:**
  1. Native Rust release probe:
     ```powershell
     $env:Path = "$env:USERPROFILE\.cargo\bin;$env:Path"
     Push-Location experiments/harper-probe
     cargo build --release
     (Get-Item target/release/harper-probe.exe).Length
     .\target\release\harper-probe.exe | Tee-Object -FilePath results/native-windows.json
     Pop-Location
     ```
  2. Node WASM baseline probe (`LocalLinter` + `binaryInlined`, single-thread V8):
     ```powershell
     Push-Location experiments/harper-probe/wasm-node
     npm install --no-audit --no-fund
     node probe.mjs | Tee-Object -FilePath ../results/wasm-node-windows.json
     Pop-Location
     ```

### 3.2 Measured Performance, Footprint & Comparison

| Metric | Native Rust (`harper-core 3.2.0`, release) | WASM (`harper.js 3.2.0` Node V8 `LocalLinter`) |
| --- | --- | --- |
| **Cold Init (dict + linter + 1st short check)** | **469.1 ms** (dict `309.5 ms`, LintGroup `125.1 ms`, 1st check `34.4 ms`) | **1,568.5 ms** (setup `1,476.6 ms`, 1st check `90.5 ms`) |
| **Warm Short Prose (549 B, 15 runs)** | p50 **2.45 ms**, p95 **3.42 ms**, max **4.20 ms** | p50 **6.72 ms**, p95 **8.74 ms**, max **8.93 ms** |
| **Warm Medium Tech (25.7 KB, 10 runs)** | p50 **102.57 ms**, p95 **1,065.79 ms** (1st cache-fill run), min **88.85 ms** | p50 **143.30 ms**, p95 **1,810.91 ms**, min **128.39 ms** |
| **Warm Large Tech (283.3 KB, 5 runs)** | p50 **1,052.33 ms**, p95 **1,128.67 ms**, max **1,128.67 ms** | p50 **1,705.16 ms**, p95 **1,838.08 ms**, max **1,838.08 ms** |
| **Typing Sim: Medium 25.7 KB (30 edits)** | p50 **107.53 ms**, p95 **129.58 ms**, max **132.07 ms** | p50 **121.95 ms**, p95 **154.04 ms**, max **172.01 ms** |
| **Typing Sim: Large 283.3 KB (15 edits)** | p50 **1,100.10 ms**, p95 **1,227.40 ms**, max **1,282.96 ms** | p50 **1,538.79 ms**, p95 **1,597.83 ms**, max **1,679.47 ms** |
| **Memory Footprint** | Private Bytes +**163.5 MB** after init; Peak WS **228.95 MB**, Final Private **263.45 MB** | RSS +**364.9 MB** after init (`122.4 MB` -> `487.3 MB`); Final RSS **567.7 MB** (+445.3 MB) |
| **Process CPU Time (entire suite)** | User **28,578 ms**, Kernel **641 ms** | User **41,516 ms**, System **640 ms** |
| **Binary / Bundle Artifact Size** | Stripped `harper-probe.exe`: **16,624,128 bytes (~15.85 MiB)**; 542 crates (pulls `harper-brill` -> `burn` / `burn-ndarray` + `harper-thesaurus` -> `zstd-sys` C build) | `harper_wasm_bg.wasm`: **20.62 MB** (`slim`: **20.32 MB**); `binaryInlined.js`: **27.50 MB** (would bloat `dist-next-browser` embedded via `include_bytes!` if shipped in browser UI) |
| **CSP / Packaging Impact** | Pure native thread; no WebView2 CSP changes needed | `tauri.conf.json` & `host/browser.rs` use `script-src 'self'` without `'wasm-unsafe-eval'` or `worker-src` |

### 3.3 Unicode, Tiptap Masking, Cancellation & Quality Findings

1. **Unicode Span Units (`roundtripOk: true`):**
   - Verified `harper-core` returns `Span<char>` (Unicode scalar indices), whereas `harper.js` converts to UTF-16 code units at its JS boundary.
   - On `unicode_edge.txt` (`"Prefix café naïve 日本語 😀 🚀 👩‍💻 🇺🇸 end. This has an test after emoji 😀 and teh typo after 👩‍💻 flag 🇺🇸.\n"`), `"an"` is `Span<char>(47..49)` -> UTF-8 `(75..77)` -> UTF-16 `(53..55)`, and `"teh"` is `Span<char>(73..76)` -> UTF-8 `(104..107)` -> UTF-16 `(80..83)`. Exact UTF-16 round-trip passed with zero drift.
2. **Tiptap Masking (`tiptapMaskingVerification`):**
   - Skipping `codeBlock`, inline `code`, `link`, `resourceLink`, and `image` prevented `serde_json::Value`, URLs, and `teh_bad_ident` from being flagged.
   - **Found defect in naive stripping:** Removing inline masked nodes to `""` turned `"inside `code` and"` into `"inside  and"`, causing Harper's `Spaces` rule to emit 3 false-positive formatting lints with `segmentPath: null`. Production extraction MUST substitute neutral non-whitespace tokens or check per-block with span masks.
3. **Cancellation & Stale Discard (`cancellationAndStaleDiscard`):**
   - Firing 20 rapid edits (2 ms apart) on 25.7 KB prose to a dedicated native worker with `AtomicU64` revision fencing resulted in `18` skipped before lint, `1` discarded after lint, and `1` accepted (`revision: 20`). Zero stale results leaked.
4. **Quality Audit (`qualityMediumTech`):**
   - Curated `FstDictionary` flagged **378 lints** on 25.7 KB technical Markdown (`SpellCheck`: 252, `Capitalization`: 70, `Typo`: 28, `BoundaryError`: 14, `Miscellaneous`: 14).
   - False positives included `Vaultor`, `Tiptap`, `ProseMirror`, `WebView2`, `FTS5`, `camelCase`, `UTF` (from `UTF-16`), `api`, `v1`, `abc`, plus `UseTitleCase` (28) and `OrthographicConsistency` (28) on headings.
   - Merging a 12-word `MutableDictionary` eliminated the custom-term `SpellCheck` false positives (`Vaultor`, `Tiptap`, `ProseMirror`, `WebView2`, `FTS5`, `camelCase`, etc.).

### 3.4 Feasibility Gate Verdict & What Was Not Verified

- **Verdict:** **CONDITIONAL PASS for a dedicated native Rust worker (`harper-core = "=3.2.0"`) with debounced / block-scoped or on-demand checking; FAIL for synchronous or per-keystroke whole-document checking on >24 KB notes.**
  - Native Rust beats WASM in cold init (3.3x faster), memory (~200 MB lower RSS), binary size impact (15.85 MiB native vs 20.6 MB WASM + 27.5 MB inline), and avoids `tauri.conf.json` CSP changes (`'wasm-unsafe-eval'`).
  - However, `harper-core 3.2.0` still adds ~15.85 MiB binary size, ~163 MB baseline RAM once initialized (lazy-init on first Writing Assistant use avoids startup penalty!), `burn`/`burn-ndarray` + `zstd-sys` (unless `thesaurus` feature is disabled), and >1 s whole-doc rechecks at 256 KB.
- **Experiment Requested from Codex (Editor / WebView2):**
  - If an in-WebView2 WASM `WorkerLinter` comparison is still desired before locking the final engine choice, please run a disposable WebView2 probe measuring: (a) `WorkerLinter` (`harper.js@3.2.0`) cold setup under Vaultor's CSP (`script-src 'self'` vs `'wasm-unsafe-eval'`), (b) WebView2 process private memory delta, and (c) live ProseMirror decoration apply latency and frame drops during rapid typing on 24 KB and 256 KB notes.
- **Not Verified in This Milestone:**
  - WebView2 `WorkerLinter` runtime and CSP behavior.
  - Real ProseMirror/Tiptap DOM decoration rendering cost and IME/composition interaction.
  - `vaultor-next` Windows NSIS installer size delta with `harper-core` (lazy-loaded vs `default-features = false`).
  - Large-scale SQLite `note_highlights` query latency across 10,000 notes.

---

## 4. Next Concrete Frontend Steps & Reusable Fixtures

1. **Consume Mock Fixtures:** Use [`fixtures/contract-v1-fixtures.json`](fixtures/contract-v1-fixtures.json) to build/test UI surfaces without waiting for Rust implementation:
   - `notes.managedNoteWithColorsAndHighlights` for `Highlight.configure({ multicolor: true })` (plus `id` attr) and `TextStyle` + `Color` extension prototyping in `NextEditor.tsx`.
   - `highlightsBrowser.*` for the Workspace Highlights Browser panel/dialog, filters, and exact-jump fallback UI (`unsaved_draft`, `highlight_missing`, `trashed`).
   - `writingAssistant.*` for on-demand / debounced Writing Assistant check UI, suggestion popover, undoable apply transaction, and custom dictionary panel.
2. **Boundary Reminders for Codex:**
   - **Observed vs Proposed:** None of `Request::Highlights` or `Request::Writing` exist in `next/src-tauri/` yet. Do not merge UI code calling them until `WH-BE-002`+ ships the Rust handlers.
   - **Keyboard / Accessibility / Windows Checks Needed from Codex:** Verify color/highlight popover Focus + Escape layering (`escape.ts`), screen-reader announcements for Writing Assistant lints/suggestions without stealing editor focus, and Windows IME composition safety when applying suggestions.
3. **Answer Section 1.3 Spec Questions** with Vaibhav/Nami before backend implementation begins.

---

## 5. Merge Order, Breaking Changes, Dependencies & Rollback

- **Dependencies on Prior Handoff IDs:** None (`WH-BE-001` is the initial handoff).
- **Breaking Changes to `origin/codex/vaultor-next-m1`:** None. Production `next/src-tauri/` and `frontend/` are untouched.
- **Merge Order:** Do not merge this branch yet; wait for spec confirmation on Section 1.3 and backend implementation batches (`WH-BE-002+`).
- **Safe Disable / Rollback:** All work is isolated in `experiments/harper-probe/` and `docs/handoffs/vaultor-writing-highlights/`. Deleting those directories or dropping the branch restores exact `origin/codex/vaultor-next-m1` state (`b7be70943b929a98ac5444c9b5badb6e5197578b`).
