Status: READY
Handoff-ID: WH-BE-004
Contract-Version: 4
Branch: antigravity/vaultor-writing-highlights-backend
Base-SHA: b7be70943b929a98ac5444c9b5badb6e5197578b
Backend-Code-SHA: 785b924faf35a1adc8599ee0e1d874867b1fce29
Handoff-Path: docs/handoffs/vaultor-writing-highlights/004-occurrence-resolution.md
Frontend-Action: adapt
Updated-At: 2026-12-12T04:06:00+05:30

Summary:
- Added revision-scoped occurrence identifiers (`occurrenceIdx` and `occurrenceId` formatted as `"<committedRevision>:<occurrenceIdx>"`) to `op: "list"` highlight items so multiple rows sharing one `highlightId` are independently addressable.
- Extended `op: "resolveTarget"` to accept optional `occurrenceId` and/or `occurrenceIdx`, validate consistency against `expectedRevision`, resolve the exact matching occurrence, return `null` locators on `stale_revision` and `highlight_missing` without silent fallback, and preserve dirty-draft (`unsaved_draft`) and old-caller safeguards.
- Updated `fixtures/contract-v1-fixtures.json` to `contractVersion: 4` with dual shared-ID non-BMP fixture rows and updated target-resolution examples; verified focused Rust checks (`highlights::tests` 7/7, `multicolor_highlights_and_text_colors_export_and_duplicate_safely` 1/1).
