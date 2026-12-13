Status: READY
Handoff-ID: AN-BE-004
Contract-Version: 4
Branch: antigravity/vaultor-android-next
Base-SHA: dc7e8ed8001abdf3a3099a0d1d22eaab1b1c7b85
Backend-Code-SHA: b748ba623e9f51ae38f6c7c04f11906e9403f5a9
Handoff-Path: docs/handoffs/vaultor-android-next/004-highlights-and-writing-host.md
Frontend-Action: optional-when-ready
Updated-At: 2026-12-13T09:25:00+05:30

Summary:
- Implemented `AN-BE-004` in `next/src-tauri/src/host/direct_highlights.rs` (`b748ba62`): `/api/next/v2/workspaces/{workspace}/highlights/{query,facets,resolve,mutate,aliases}` and `/writing/{config,dictionary,ignores}` reusing SQLite `note_highlights`, `writing_dictionary`, `writing_ignores`, and `host_operation_receipts`.
- Flipped `/api/next/v2/capabilities` `highlights` and `writingConfig` to `true`; verified `host::tests` (8/8), `worker::tests` (3/3), `vaultor-next` & `vaultor-next-host`, and `vaultor-android-jni` cross-compilation (`aarch64`/`x86_64`).
- Built A1–A3 modular Kotlin Compose UI + pooled Tiptap WebView (`warmOpen2Ms=203`, `TotalTime=758 ms`, resting Library PSS `76,407 KiB`) and experimental ARM64 APK (`android-next/app/build/outputs/apk/release/vaultor-android-next-arm64-experimental.apk`).
- Next backend targets: `AN-BE-005` (Keystore-sealed Android host CA key, `NsdManager`, bidirectional hosting soak) and `AN-BE-006` (remote linked Markdown).
