# AN-BE-002 — Multi-Workspace Host (`OwnerPool`, `HostCatalog`, Per-Workspace Permissions) & Accepted A0 Architecture

- **Handoff-ID:** `AN-BE-002`
- **Status:** `READY`
- **Contract-Version:** `2`
- **Branch:** `antigravity/vaultor-android-next`
- **Base-SHA:** `dc7e8ed8001abdf3a3099a0d1d22eaab1b1c7b85` (`v0.29.4`)
- **Backend-Code-SHA:** `ec1cc9d250acd0f18e4f370d325e9ede0572fc84`
- **Handoff-Path:** `docs/handoffs/vaultor-android-next/002-multi-workspace-host.md`
- **Frontend-Action:** `optional-when-ready` (Codex may adopt `Catalog`, `ShareWorkspace`, `UnshareWorkspace`, `GrantPermissions` desktop IPC and notice active workspace switching no longer stops hosting; existing v1 `mobile` and `browser` callers remain backward-compatible until `AN-BE-003` lands direct editing)
- **Updated-At:** `2026-12-13T01:55:00+05:30`

---

## 1. Multi-Workspace Rust Backend Summary (`ec1cc9d250acd0f18e4f370d325e9ede0572fc84`)

### 1.1 `OwnerPool` (`next/src-tauri/src/worker.rs`)
- Replaces the single `Host { workspace, root, storage }` coupling with a shared bounded pool (`MAX_POOL_OWNERS = 8`):
  - Every workspace root keeps **at most one** active `vaultor-storage` OS thread and exclusive `fs2` file lock (`workspace.lock`).
  - `Worker::start_existing(opened)` avoids re-opening/locking an already validated `Workspace`.
  - `OwnerHandle::Managed | OwnerHandle::External` shares pooled lifecycle cleanly between desktop active navigation (`DesktopOwner`, pinned via `set_pinned`) and hosted requests (`acquire`, `worker_for`, `worker_for_root`, `evict_if_unpinned`, `shutdown_all`).
  - `main.rs` no longer returns `"Stop hosting before switching workspaces"` on `Request::Open | Request::New`; switching the desktop workspace updates `active_hint` without stopping the running `Listener` or evicting shared workspaces.
- Also in `activity.rs` & `transfers.rs`: added `new_with_pool` and `storage_for(&root)` so background Activity jobs resolve their target `Storage` from `OwnerPool` when available.

### 1.2 `HostCatalog` (`next/src-tauri/src/host/catalog.rs`)
- Persistent host-owned catalog stored at `<access>/host-catalog.json` (max `16` entries, `64 KiB` cap).
- Supports `HostCatalog::open`, `in_memory` (tests), `list`, `enabled_list`, `resolve`, `contains_root`, `register`, `set_enabled`, `unregister`.
- Each `CatalogEntry` tracks `id` (`workspace_id`), `generation`, canonical `root`, `name`, and `enabled`.

### 1.3 Backward-Compatible Per-Workspace Permissions (`next/src-tauri/src/host/access.rs`)
- `WorkspacePermissions` fields (camelCase on wire):
  ```json
  {
    "read": true,
    "write": false,
    "manage": false,
    "linkedRead": false,
    "linkedWrite": false
  }
  ```
- Existing device grant records (`grants/<sha256>.json`) without `Record::permissions` default safely to `read: true` on granted workspaces, preserving full compatibility with `v0.29.4` pairing records (`read_record` cap raised to `8192` bytes).
- Added `Permission`, `Grant::permissions_for`, `Grant::permits`, `Grant::current_perm`, and `set_workspace_permissions`; `owner_command` supports:
  `grant-perms <device-uuid> <workspace-uuid> <read:bool> <write:bool> <manage:bool> <linked_read:bool> <linked_write:bool>`.
- `owner_command("devices")` emits `workspaces` alongside per-workspace `permissions`.

### 1.4 HTTP Host Routes & Concurrency Safety (`host.rs`, `host/*.rs`)
- **Added routes:**
  - `GET /api/next/v2/capabilities` (authenticated) ->
    ```json
    {
      "apiProtocolVersion": 3,
      "nextApiVersion": 2,
      "multiWorkspace": true,
      "hostCatalog": 1,
      "activeHint": "<uuid|null>",
      "capabilities": {
        "catalog": true,
        "workspacePermissions": true,
        "directEdit": false,
        "linkedMarkdown": false
      }
    }
    ```
  - `GET /api/next/v2/workspaces` (authenticated) -> array of `{ id, generation, name, active, permissions }` filtered to enabled catalog workspaces where the caller holds `permissions.read == true`.
  - `GET /api/next/v2/workspaces/{workspace}/changes` (authenticated) -> workspace-scoped SSE reset/keepalive/access stream.
- All v1 mobile (`host/mobile.rs`, `checkpoints.rs`), browser (`browser.rs`, `browser_organization.rs`), `collected.rs`, `companion.rs`, `companion_exports.rs`, and `download::stream` handlers acquire the target workspace via `host.acquire(workspace)` and reject unknown, unshared, or unauthorized workspace UUIDs.
- Fixed the mutex-ordering hazard flagged in `AN-BE-001` (`browser.rs` no longer acquires `host.enrollment.lock()` inside `call_host(...)` storage thread closures).
- Portable feature `tls-ca` (`rcgen`, `x509-parser`, `zeroize`) in `next/src-tauri/Cargo.toml` is enabled by `desktop` and reusable on non-desktop targets (Android JNI host).

---

## 2. Desktop Tauri IPC Additions (`desktop_host.rs` for Codex UI Planning)

`hosting` command (`next/src-tauri/src/desktop_host.rs`) now accepts:
- `{ "command": "Catalog" }` -> returns `{ "activeHint": "<uuid|null>", "workspaces": [CatalogEntry...] }`
- `{ "command": "ShareWorkspace", "path": "<dir>", "name": "<optional>" }` -> opens/registers workspace in `OwnerPool` and enables it in `HostCatalog`
- `{ "command": "UnshareWorkspace", "id": "<workspace-uuid>" }` -> sets `enabled: false` in `HostCatalog` and evicts unpinned owner from `OwnerPool`
- `{ "command": "GrantPermissions", "id": "<device-uuid>", "workspace": "<workspace-uuid>", "read": bool, "write": bool, "manage": bool, "linked_read": bool, "linked_write": bool }` -> updates per-workspace `WorkspacePermissions` via `owner_command`

*Note:* Direct hosted editing (`AN-BE-003`), offline client operation receipts, and remote linked-Markdown publication remain `directEdit: false` / `linkedMarkdown: false` until `AN-BE-003` and `AN-BE-006`.

---

## 3. Accepted Android Next Architecture (`ADR-001`)

`docs/android/ADR-001-ANDROID-NEXT.md` is now **Accepted** (`Option 3`: Kotlin + Jetpack Compose shell + single CSP-hardened Tiptap WebView + shared Rust JNI core `next/vaultor-android-jni/` + isolated `:writing` Harper service + `VaultorHostService`) following passing `Vaultor_API36` emulator qualification (`A0-S1`..`A0-S7`).

---

## 4. Verified Test Evidence (`AN-BE-002` + A0 Backend/Bridge)

- `cargo test --manifest-path next/src-tauri/Cargo.toml --no-default-features --features host --lib worker::tests`: **3/3 passed** (includes `owner_pool_reuses_single_owner_across_desktop_and_hosted_acquires`).
- `cargo test --manifest-path next/src-tauri/Cargo.toml --no-default-features --features host --lib host::tests`: **6/6 passed** (includes `multi_workspace_catalog_grants_isolation_and_unshare`).
- `cargo check --manifest-path next/src-tauri/Cargo.toml --bin vaultor-next`: **passed**.
- `cargo check --manifest-path next/src-tauri/Cargo.toml --no-default-features --features host --bin vaultor-next-host`: **passed**.
- `cargo build --manifest-path next/vaultor-android-jni/Cargo.toml --release --target x86_64-linux-android --target aarch64-linux-android`: **passed** (NDK `27.1.12297006`).
- `node android-next/editor/test-editor.mjs`: **passed** (canonical corpus round-trip, multicolor highlight & font color marks, undo, unknown-node refusal).
- `am instrument` on `emulator-5554` (`Vaultor_API36`, `A0QualificationTest`, `A0ComposeEditorTest`, `A0BenchmarkTest`): **6/6 passed** (`A0-S1`..`A0-S6` + 1,000-note benchmark).

## 5. Known Limitations & Next Backend Work
- **Pool capacity fixed at `MAX_POOL_OWNERS = 8`:** Concurrent idle eviction only triggers automatically above cap or explicit `UnshareWorkspace`.
- **Direct edit routes pending:** Next backend increment is **`AN-BE-003`** (`/api/next/v2/workspaces/{workspace}/notes`, `/notes/{id}/save`, `/organize`, idempotent `operationId` receipts, and `revision` / protected-draft `409` conflict payloads).
- **Android physical hardware gates:** S24 Ultra scroll GPU performance, Gboard/Samsung predictive IME, haptic tuning, and Keystore-sealed CA key persistence remain tracked for A1–A9 before any production upgrade.
