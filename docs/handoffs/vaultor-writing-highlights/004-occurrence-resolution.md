# WH-BE-004: Revision-Scoped Highlight Occurrence Resolution (`resolveTarget`)

Status: `READY`
Branch: `antigravity/vaultor-writing-highlights-backend`
`Base-SHA`: `b7be70943b929a98ac5444c9b5badb6e5197578b` (`origin/codex/vaultor-next-m1`)
`Backend-Code-SHA`: `785b924faf35a1adc8599ee0e1d874867b1fce29`
Commit range (code): `2a9ea3ea50b2c749ee8ed6dd2127d0dc855d26eb..785b924faf35a1adc8599ee0e1d874867b1fce29`
`Contract-Version`: `4`
`Frontend-Action`: `adapt`

---

## 1. Change Summary & Files

### Problem
A single saved note can contain multiple independently listed occurrences that share one `highlightId` (for example, split spans across blocks/paragraphs or duplicated highlight marks). Previously, `Request::Highlights` (`op: "resolveTarget"`) matched only by `(resource_id, highlight_id)` and always returned the first row (`occurrence_idx = 0`), causing exact jump verification in the frontend Highlights browser to fail whenever the user selected the second or subsequent occurrence.

### Solution
- Exposed each derived row's zero-based `occurrenceIdx` and revision-scoped `occurrenceId` (`"<committedRevision>:<occurrenceIdx>"`) from `op: "list"`.
- Extended `op: "resolveTarget"` to accept optional `occurrenceId` and/or `occurrenceIdx`, resolving the exact `(resource_id, highlight_id, occurrence_idx)` row within the expected committed revision without ever falling back to another occurrence.
- Updated `stale_revision` handling in `op: "resolveTarget"` so `occurrenceIdx`, `occurrenceId`, `blockPath`, `nodePath`, and `utf16Span` are all returned as `null` when the saved revision has moved on.

### Files Modified (in `Backend-Code-SHA` `785b924faf35a1adc8599ee0e1d874867b1fce29`)
- `next/src-tauri/src/highlights.rs`
- `docs/handoffs/vaultor-writing-highlights/fixtures/contract-v1-fixtures.json` (`contractVersion: 4`, `$schema: "vaultor-writing-highlights-fixtures/v4"`)

### Known Limitations
- `occurrenceIdx` and `occurrenceId` are derived for saved revisions in SQLite `note_highlights`; unsaved client drafts are protected by `unsaved_draft` status and do not update `note_highlights` until saved.
- Frontend `HighlightsBrowser.tsx` currently resolves by `(resourceId, highlightId, expectedRevision)` only and must be adapted to pass `occurrenceId` / `occurrenceIdx` from `list` items.

---

## 2. API Contract & Behavioral Guarantees (`Contract-Version: 4`)

### `op: "list"` item fields
Each item returned by `op: "list"` now includes:
- `occurrenceIdx`: `number` — zero-based index (`0, 1, ...`) of this occurrence among rows sharing `highlightId` in the saved note (`note_highlights.occurrence_idx`).
- `occurrenceId`: `string` — revision-scoped composite identifier formatted as `"<committedRevision>:<occurrenceIdx>"` (for example, `"7:0"`, `"7:1"`).

#### Revision scoping
Because `occurrence_idx` is recomputed transactionally per saved revision during Save / CommitDraft / Import / Duplicate / Merge / Replace, an `occurrence_idx` alone is only meaningful against the committed revision that produced it (deleting an earlier occurrence shifts later `occurrence_idx` values down in the next revision). `occurrenceId` binds `<committedRevision>` and `<occurrenceIdx>` together so stale UI rows cannot silently resolve to a shifted occurrence after a later edit.

### `op: "resolveTarget"` request fields
Existing fields:
- `op`: `"resolveTarget"`
- `resourceId`: `string`
- `highlightId`: `string`
- `expectedRevision?`: `number`

New optional occurrence selectors (`#[serde(default)]`):
- `occurrenceId?`: `string` — revision-scoped `"<rev>:<idx>"` token returned by `op: "list"`.
- `occurrenceIdx?`: `number` — zero-based occurrence index (`0, 1, ...`) within `expectedRevision`.

### Validation Errors
Malformed or contradictory occurrence selectors fail cleanly with typed error codes:
- `INVALID_OCCURRENCE_ID`: `occurrenceId` does not match `"<rev>:<idx>"` with `rev >= 1` and a valid non-negative integer `idx`.
- `OCCURRENCE_REVISION_MISMATCH`: `occurrenceId` specifies `<rev>` that differs from `expectedRevision`.
- `OCCURRENCE_INDEX_MISMATCH`: both `occurrenceId` and `occurrenceIdx` were provided, and `<idx>` differs from `occurrenceIdx`.
- `EXPECTED_REVISION_REQUIRED`: `occurrenceIdx` was provided without `expectedRevision` or `occurrenceId` (preventing an unscoped index from resolving against an arbitrary newer revision).

### Resolution Precedence & Edge Cases
Resource & draft checks keep their existing precedence before occurrence lookup:
1. `missing_resource` — resource does not exist (`null` locators).
2. `trashed` — resource is in trash (`null` locators).
3. `unsaved_draft` — dirty-draft safeguard: resource has an active unsaved draft (`hasUnsavedDraft`), so saved `note_highlights` locators are withheld (`null` locators, `occurrenceIdx: null`, `occurrenceId: null`).
4. `stale_revision` — effective expected revision (from `expectedRevision` and/or `occurrenceId`) does not equal the current `committedRevision`: returns `status: "stale_revision"` with `committedRevision` set to the current revision and `null` for `occurrenceIdx`, `occurrenceId`, `blockPath`, `nodePath`, and `utf16Span`. Never returns shifted coordinates from the newer revision.
5. `highlight_missing` — revision matches, but either `highlightId` is absent or the specific `(highlight_id, occurrence_idx)` requested does not exist in `note_highlights`: returns `status: "highlight_missing"` with `null` for `occurrenceIdx`, `occurrenceId`, `blockPath`, `nodePath`, and `utf16Span`. Never falls back to index `0` or another occurrence.
6. `resolved` — returns `status: "resolved"`, `committedRevision`, `occurrenceIdx`, `occurrenceId`, `blockPath`, `nodePath`, and `utf16Span`.

### Compatibility for Old Callers
- Callers that omit both `occurrenceId` and `occurrenceIdx` retain prior behavior: when `expectedRevision` matches (or is omitted), `resolveTarget` resolves the first matching row for `(resource_id, highlight_id)` and still populates `occurrenceIdx` and `occurrenceId` in the `resolved` response alongside `blockPath`, `nodePath`, and `utf16Span`.

---

## 3. Frontend Adaptation Instructions

Canonical fixtures: [contract-v1-fixtures.json](file:///c:/GitDev/vaultor-writing-highlights-backend/docs/handoffs/vaultor-writing-highlights/fixtures/contract-v1-fixtures.json) (`contractVersion: 4`).

Recommended frontend updates in `HighlightsBrowser.tsx` (observed at baseline commit `3678552424e763f897f0449a6853f3128eadb8e6`; frontend was not edited here):
1. Extend the highlight list item type (`HighlightRow`) with:
   - `occurrenceIdx: number`
   - `occurrenceId: string`
2. Extend `resolveTarget` request payload and response type:
   - Request: pass `expectedRevision: item.committedRevision`, `occurrenceIdx: item.occurrenceIdx`, and `occurrenceId: item.occurrenceId`.
   - Response (`resolved`): includes `occurrenceIdx: number | null` and `occurrenceId: string | null`.
3. Optionally extend `matchesHighlight(row, target)` to verify `target.occurrenceIdx === row.occurrenceIdx` and `target.occurrenceId === row.occurrenceId` in addition to `committedRevision`, `blockPath`, `nodePath`, and `utf16Span`.
4. Ensure React list keys in the Highlights browser distinguish shared-ID rows (e.g., key by `${item.resourceId}:${item.occurrenceId}` rather than `highlightId` alone).

---

## 4. Verification Results

Commands executed in `next/src-tauri` after final code edit (`785b924faf35a1adc8599ee0e1d874867b1fce29`):
- `cargo test highlights::tests` — **7 passed; 0 failed**
  - Includes new acceptance test `highlights::tests::shared_mark_id_lists_and_resolves_each_occurrence_independently`, covering:
    - Saved note with two occurrences sharing mark ID `hl-shared` and non-BMP emojis (`😀`, `🚀`) verifying distinct block/node paths and UTF-16 ranges.
    - `op: "list"` returning distinct `"2:0"` and `"2:1"` occurrence identifiers.
    - Independent `resolveTarget` round-trips for both occurrence `0` and occurrence `1` via `occurrenceId` and via `occurrenceIdx + expectedRevision`.
    - Backward-compatible old caller behavior (omitting `occurrenceId` / `occurrenceIdx`).
    - `EXPECTED_REVISION_REQUIRED` rejection when `occurrenceIdx` is sent without revision scoping.
    - `stale_revision` returning `null` locators for `"2:1"` after revision `3` removes occurrence `0` (preventing fallback to shifted index `0`).
    - `highlight_missing` returning `null` locators for missing occurrence `"3:1"`.
    - `unsaved_draft` safeguard withholding locators for `"3:0"`.
- `cargo test multicolor_highlights_and_text_colors_export_and_duplicate_safely` — **1 passed; 0 failed**

Not run in this follow-up batch:
- Full workspace `cargo test` suite across all unrelated modules
- Frontend unit/E2E tests (backend-only boundary)

---

## 5. Integration, Dependencies & Rollback

- **Builds on:** `WH-BE-001`, `WH-BE-002`, `WH-BE-003` on branch `antigravity/vaultor-writing-highlights-backend` from `Base-SHA` `b7be70943b929a98ac5444c9b5badb6e5197578b`.
- **SQLite schema:** Unchanged (uses existing `note_highlights.occurrence_idx`); zero migration risk.
- **Compatibility & Rollback:** Additive optional fields on `resolveTarget` and additive metadata fields on `list`/`resolved`; old callers omitting occurrence selectors continue working without breaking changes. Reverting `785b924faf35a1adc8599ee0e1d874867b1fce29` cleanly restores `Contract-Version: 3` behavior.
