# AN-BE-003 — Authenticated Direct Note Editing, Receipts & Conflict Resolution API (`/api/next/v2`)

- **Handoff-ID:** `AN-BE-003`
- **Status:** `READY`
- **Contract-Version:** `3`
- **Branch:** `antigravity/vaultor-android-next`
- **Base-SHA:** `dc7e8ed8001abdf3a3099a0d1d22eaab1b1c7b85` (`v0.29.4`)
- **Backend-Code-SHA:** `450ca23850f4774121c8f26c80420bc6ecddcada`
- **Handoff-Path:** `docs/handoffs/vaultor-android-next/003-direct-v2-editing.md`
- **Frontend-Action:** `optional-when-ready` (Codex Desktop/Android Connected clients may target `/api/next/v2/workspaces/{workspace}/...` once desktop multi-workspace hosting UI lands; existing v1/browser callers are unaffected)
- **Updated-At:** `2026-12-13T02:02:00+05:30`

---

## 1. `/api/next/v2/capabilities` Discovery Contract

```json
GET /api/next/v2/capabilities
{
  "apiProtocolVersion": 3,
  "nextApiVersion": 2,
  "multiWorkspace": true,
  "hostCatalog": 1,
  "activeHint": "<uuid|null>",
  "capabilities": {
    "catalog": true,
    "workspacePermissions": true,
    "directEdit": true,
    "operationReceipts": true,
    "v2Organization": true,
    "linkedMarkdown": false
  }
}
```

## 2. Authenticated Direct Editing Routes (`/api/next/v2/workspaces/{workspace}`)

All routes require a valid paired device bearer token (`Authorization: Bearer <token>`) and enforce workspace-scoped permissions via `host.acquire(&headers, workspace, perm)` plus `ws.review_generation() == workspace` inside the single-owner `OwnerPool` storage worker. No browser session cookies (`browser_only`) are used.

| Method & Path | Permission | Body / Params | Response / Guarantees |
|---|---|---|---|
| `POST /notes` | `Permission::Write` | `{ "operationId": Uuid, "title": String, "collection": Option<Uuid> }` (`8 KiB` cap) | Creates managed note atomically via `insert_note`; stores `{ id, revision: 1, title, updatedAt, content, operationId }` in `host_operation_receipts`. |
| `PUT /note-creates/{operation}` | `Permission::Write` | `{ "title": String, "collection": Option<Uuid> }` (`8 KiB` cap) | Same handler & idempotency guarantee as `POST /notes`. |
| `GET /notes/{id}` | `Permission::Read` | — | Reads canonical managed note JSON (`Request::Read`). |
| `PUT /notes/{id}` | `Permission::Write` | `{ "operationId": Option<Uuid>, "revision": i64, "title": String, "content": Value }` (`1 MiB` cap) | Validates Tiptap doc (`editing::document`), refuses linked Markdown & immutable managed files (`409`), refuses if `drafts` has an owner draft (`409 protected_draft`), refuses stale revision with full host `current` note (`409 revision_conflict`), saves atomically, records receipt, emits `workspace_changed`. |
| `PUT /resources/{id}/organization` | `Permission::Manage` | Same JSON ops as `browser::OrganizationChange` + optional `"operationId": Uuid` (`8 KiB` cap) | Shares `browser::apply_organization_change`; checks revision (`409 revision_conflict`), refuses Trash mutations on non-Trash ops (`409 trashed`), records optional receipt, emits `workspace_changed`. |
| `GET /collections` | `Permission::Read` | — | `{ "items": [{ id, name, parentId, pinned }] }` |
| `PUT /collections/{id}` | `Permission::Manage` | `browser_organization::CollectionChange` (`8 KiB` cap) | Shares `apply_collection_change`. |
| `GET /tags` | `Permission::Read` | `?q=...&after=...` | Paginated tags (`Org::Tags`). |
| `PUT /tags` | `Permission::Manage` | `browser_organization::TagChange` (`8 KiB` cap) | Shares `apply_tag_change`. |
| `GET /receipts/{operation}` | `Permission::Write` | — | `200 OK` `{ "status": "applied", "operationId", "intentSha256", "result" }` or `404` `{ "status": "unknown", "operationId" }`. |

### Idempotent Receipt & Conflict Rules (`host_operation_receipts`)
- Keyed by `(workspace, device, operation_id)`.
- Same `operationId` + identical SHA-256 intent after a dropped HTTP response returns `200 OK` with the original committed payload and `"replayed": true` (never returns a false `revision_conflict`).
- Same `operationId` + different intent returns `409 Conflict` `{ "error": "operation_mismatch", ... }`.
- `409 protected_draft` -> `{ "error": "protected_draft", "message": "Local draft retained on host", "currentRevision": <i64> }`.
- `409 revision_conflict` -> `{ "error": "revision_conflict", "expectedRevision": <i64>, "currentRevision": <i64>, "current": <note_or_summary> }`.
- `400 invalid_document` -> `{ "error": "invalid_document", "message": <reason> }` when Tiptap top-level `doc`/`content` or size check fails.

---

## 3. Verification Evidence (`450ca23850f4774121c8f26c80420bc6ecddcada`)

- `cargo test --manifest-path next/src-tauri/Cargo.toml --no-default-features --features host --lib host::tests`: **7/7 passed** (includes `direct_v2_editing_receipts_conflicts_and_workspace_isolation` exercising RO/Writer/Manager permissions, create/save replay, `operation_mismatch`, `protected_draft`, `revision_conflict` with `current` snapshot, `400 invalid_document`, organization, cross-workspace `403`, and active-hint independence).
- `cargo test --manifest-path next/src-tauri/Cargo.toml --no-default-features --features host --lib worker::tests`: **3/3 passed**.
- `cargo check --manifest-path next/src-tauri/Cargo.toml --bin vaultor-next`: **passed**.
- `cargo check --manifest-path next/src-tauri/Cargo.toml --no-default-features --features host --bin vaultor-next-host`: **passed**.
- `cargo check --manifest-path next/vaultor-android-jni/Cargo.toml --target x86_64-linux-android --target aarch64-linux-android`: **passed**.

## 4. Remaining Backend Work
- **`AN-BE-004` (A5):** Hosted highlights index/filter/occurrence API & per-workspace writing dictionary/ignore contracts.
- **`AN-BE-005` (A6):** Keystore-backed Android CA key sealing, leaf rotation, and cross-client Android/Windows bidirectional host verification.
- **`AN-BE-006` (A7):** Explicit remote linked-Markdown source grants, owner-local byte-preserving publication, and `409` external-change conflict handling.
