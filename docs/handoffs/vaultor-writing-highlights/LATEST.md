Status: READY
Handoff-ID: WH-BE-002
Contract-Version: 2
Base-SHA: b7be70943b929a98ac5444c9b5badb6e5197578b
Backend-Code-SHA: f74b719cb25093f04fd1f63fec64c1c5d6784d67
Handoff-Path: docs/handoffs/vaultor-writing-highlights/002-highlights-and-memory.md
Frontend-Action: implement

## Summary

Backend Milestone 2 (`WH-BE-002`) implements Rich Text Color preferences/aliases, the derived SQLite Highlights index & browser API (`Request::Highlights`), multicolor/textStyle exports (Markdown/DOCX/PDF), duplication/merge highlight-ID remapping, and the Windows Harper `3.2.0` memory investigation.

- **Implemented (`READY` for backend integration):**
  - `Request::Highlights` (`list`, `facets`, `resolveTarget`, `recolor`, `remove`, `rebuild`) in `next/src-tauri/src/highlights.rs`.
  - Profile preferences (`lastHighlightColor`, `lastTextColor`, `recentHighlightColors`, `recentTextColors`, `writingAssistant`) in `desktop.rs` and workspace settings (`highlightAliases`, `writingConfig`) in `domain.rs`.
  - Multicolor highlight + textStyle export in Markdown, DOCX, and Typst PDF (`transfers/exports.rs`, `pdf.rs`).
- **Still `PROPOSED_MOCK_ONLY`:** `Request::Writing` (Writing Assistant worker) — scheduled next (`WH-BE-003`).
- **Memory Investigation Finding:** `harper-core = "=3.2.0"` (`default-features = false`) drops binary size by 4.15 MiB (`11.70 MiB` probe exe), and paragraph-scoped checking meets latency (`p95 = 7.13 ms`), **but** `FstDictionary::curated()` + `harper_brill` `LazyLock` statics permanently retain **~132–217 MiB Private Bytes** in-process (`> 100 MiB` spec review threshold). `WH-BE-003` will isolate Harper in a lazy, reclaimable child worker subprocess (`--internal-writing-worker`) so `Off` uses 0 MiB and turning `Off` frees 100% of Harper RAM.
