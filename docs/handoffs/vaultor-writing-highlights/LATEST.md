Status: READY
Handoff-ID: WH-BE-003
Contract-Version: 3
Base-SHA: b7be70943b929a98ac5444c9b5badb6e5197578b
Backend-Code-SHA: 5c1ac8ed30161f87fcd091afc2784aa17d5d5b9d
Handoff-Path: docs/handoffs/vaultor-writing-highlights/003-writing-assistant.md
Frontend-Action: implement

## Summary

Backend Milestone 3 (`WH-BE-003`) completes the backend Writing Assistant implementation (`next/src-tauri/src/writing.rs`, `main.rs`, `domain.rs`, `bin/host.rs`) using `harper-core = "=3.2.0"` (`default-features = false, features = ["concurrent"]`).

- **Implemented (`READY` for frontend integration):**
  - Dedicated Tauri command `invoke('writing', { request })` (`status`, `check`, `rules`, `dictionaryList`/`Add`/`Remove`, `ignoreLint`/`clearIgnored`, `getNoteConfig`/`setNoteConfig`, `shutdown`).
  - Reclaimable isolated child worker (`--internal-writing-worker`) with Windows Job Object bounds (`KILL_ON_JOB_CLOSE` + 512 MiB cap): **0 MiB** when `off`, **100% RAM reclamation** on `shutdown` / workspace switch, zero `vaultor-storage` SQLite blocking.
  - Paragraph-scoped (`blockPaths`) and chunked review (`chunkOffset`/`chunkLimit`/`hasMore`) checking, 5 dialects including `indian`, Tiptap neutral-placeholder masking + exact UTF-16 & multi-segment mapping, workspace + personal dictionaries, SHA-256 `contextHash` ignores, and `checkEpoch` stale-result discard.
  - Full `next/src-tauri` `cargo test` suite passed (**95/95 tests**, including `writing_worker` subprocess integration test).
- **Not yet done:** Frontend UI (`frontend/src/next/`) and WebView2 / NSIS integrated qualification belong to Codex; active-mode Harper RAM (~157–217 MiB inside child worker) remains flagged for owner budget review.
