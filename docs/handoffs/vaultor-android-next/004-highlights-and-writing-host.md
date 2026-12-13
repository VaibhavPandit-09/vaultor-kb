# AN-BE-004 — Hosted Highlights Browser, Exact Jumps & Writing Assistant Sync API (`/api/next/v2`)

- **Handoff-ID:** `AN-BE-004`
- **Status:** `READY`
- **Contract-Version:** `4`
- **Branch:** `antigravity/vaultor-android-next`
- **Base-SHA:** `dc7e8ed8001abdf3a3099a0d1d22eaab1b1c7b85` (`v0.29.4`)
- **Backend-Code-SHA:** `b748ba623e9f51ae38f6c7c04f11906e9403f5a9`
- **Handoff-Path:** `docs/handoffs/vaultor-android-next/004-highlights-and-writing-host.md`
- **Frontend-Action:** `optional-when-ready` (Codex Desktop/Browser or Android A5 Highlights & Writing UIs may target these `/api/next/v2/workspaces/{workspace}/highlights/*` & `/writing/*` routes)
- **Updated-At:** `2026-12-13T09:25:00+05:30`

---

## 1. Capability Discovery (`GET /api/next/v2/capabilities`)

Adds `"highlights": true` and `"writingConfig": true` alongside `AN-BE-002`/`AN-BE-003` flags (`catalog`, `workspacePermissions`, `directEdit`, `operationReceipts`, `v2Organization`).

---

## 2. Highlights & Aliases Endpoints (`/api/next/v2/workspaces/{workspace}/highlights/...`)

| Method & Path | Permission | Body / Query | Contract & Safety |
|---|---|---|---|
| `POST /highlights/query` | `Permission::Read` | `HighlightQuery` (`query`, `searchTitle`, `searchHeadings`, `colors`, `collection`, `includeChildCollections`, `tag`, `tags`, `anyTag`, `resourceId`, `dateFrom`, `dateTo`, `includeTrashed`, `order`, `cursor`, `limit`) (`8 KiB` cap) | Proxies `crate::highlights::Request::List` identically to local desktop SQLite (`note_highlights` FTS + occurrence metadata). |
| `GET /highlights/facets` | `Permission::Read` | `?collection=&includeChildCollections=&resourceId=&includeTrashed=` | Returns highlight facet counts (`totalHighlights`, per-color counts, per-resource counts). |
| `POST /highlights/resolve` | `Permission::Read` | `{ "resourceId": Uuid, "highlightId": String, "expectedRevision": Option<i64>, "occurrenceIdx": Option<usize>, "occurrenceId": Option<String> }` (`4 KiB` cap) | Wraps `ResolveTarget`; returns canonical status payload (`resolved`, `stale_revision` with `committedRevision`, `unsaved_draft`, `highlight_missing`, `trashed`, `missing_resource`). |
| `PUT /highlights/mutate` | `Permission::Write` | `{ "operation": "recolor"\|"remove", "operationId": Option<Uuid>, "resourceId": Uuid, "expectedRevision": i64, "highlightId": String, ("color": String) }` (`8 KiB` cap) | Checks `host_operation_receipts` for `operationId`, rejects active host `drafts` with `409 protected_draft`, rejects stale revision with `409 revision_conflict`, executes `Recolor`/`Remove`, stores receipt, emits `workspace_changed`. |
| `GET /highlights/aliases` | `Permission::Read` | — | Reads `settings['highlightAliases']` (`{}` if unset). |
| `PUT /highlights/aliases` | `Permission::Manage` | `{ "<presetColor>": "<1–64 char label>", ... }` (`8 KiB` cap) | Validates via `desktop::validate_highlight_aliases`, updates workspace settings, notifies `workspace_changed`. |

---

## 3. Writing Config, Vocabulary & Ignore Endpoints (`/api/next/v2/workspaces/{workspace}/writing/...`)

| Method & Path | Permission | Body / Query | Contract & Safety |
|---|---|---|---|
| `GET /writing/config` | `Permission::Read` | Optional `?resourceId=<uuid>` | Returns `{ "config": <writingConfig>, "dictionary": <DictionaryList>, "note": <SnapshotForCheck|null>, "noteConfig": <GetNoteConfig|null> }`. |
| `PUT /writing/config` | `Permission::Manage` | `{ "config": Option<Value>, "resourceId": Option<Uuid>, "mode": Option<String>, "dialect": Option<String> }` (`16 KiB` cap) | Validates `writingConfig` via `desktop::validate_writing_config` (`off\|spellingOnly\|essential\|enhanced\|reviewOnly`, dialect, `checkTables`, `checkHeadings`, `disabledRules`) and/or note override via `StorageRequest::SetNoteConfig`. |
| `POST /writing/dictionary` | `Permission::Write` | `{ "word": String }` (`4 KiB` cap) | Adds workspace custom word (`StorageRequest::DictionaryAdd`). |
| `DELETE /writing/dictionary` | `Permission::Write` | `{ "word": String }` (`4 KiB` cap) | Removes workspace custom word (`StorageRequest::DictionaryRemove`). |
| `POST /writing/ignores` | `Permission::Write` | `{ "resourceId": Uuid, "contextHash": String }` (`4 KiB` cap) | Persists note/context Harper ignore (`StorageRequest::IgnoreLint`). |
| `DELETE /writing/ignores/{resource}` | `Permission::Write` | — | Clears ignored lint hashes for resource (`StorageRequest::ClearIgnored`). |

---

## 4. Verification Evidence (`b748ba623e9f51ae38f6c7c04f11906e9403f5a9`)

- `cargo test --manifest-path next/src-tauri/Cargo.toml --no-default-features --features host --lib host::tests`: **8/8 passed** (includes `direct_v2_highlights_and_writing_contracts_enforce_permissions_and_conflicts` verifying `highlights/{query,facets,resolve,mutate,aliases}` + `writing/{config,dictionary,ignores}` permission gates, idempotent `Recolor` replay, `stale_revision`, and validation).
- `cargo test --manifest-path next/src-tauri/Cargo.toml --no-default-features --features host --lib worker::tests`: **3/3 passed**.
- `cargo check --manifest-path next/src-tauri/Cargo.toml --bin vaultor-next`: **passed**.
- `cargo check --manifest-path next/src-tauri/Cargo.toml --no-default-features --features host --bin vaultor-next-host`: **passed**.
- `cargo check --manifest-path next/vaultor-android-jni/Cargo.toml --target x86_64-linux-android --target aarch64-linux-android`: **passed**.

## 5. Known Limitations & Remaining Backend Milestones
- **Offline queue & Android Keystore:** Client-side Keystore protection for paired host credentials (`HostProfileStore`) and durable pending-op queue replay (`AN-BE-005` / A4) remain pending.
- **Android Keystore CA sealing (`AN-BE-005`):** Currently `vaultor-android-jni` persists `ca.pem`/`ca-key.pem` inside `noBackupFilesDir/host-access`; Android Keystore AES-GCM sealing and `NsdManager` service advertisement land in A6.
- **Remote Linked Markdown (`AN-BE-006`):** `capabilities.linkedMarkdown` stays `false` until A7.
