# Vaultor Next quality dossier

Baseline: `d6e8af9`, Windows x64 Tauri. Scope: desktop and its connected browser surface where they share interaction contracts. Android and legacy Electron are references, not redesign targets. This is the living execution and evidence register, not a new design contract. Use the [UI philosophy](../design/UI_PHILOSOPHY.md), [parity register](VAULTOR-NEXT-PARITY.csv) and [release qualification](VAULTOR-NEXT-M26-C.md) for existing decisions. Findings from the old audit are leads, not current defects until reproduced.

## Execution and acceptance

| Gate | Evidence to collect and acceptance rule | Current state |
|---|---|---|
| Q1 — Safeguard work | Managed and linked notes: edit, switch workspace or pane, cold reopen, conflict, cancel, and deliberate failure. Compare saved text and draft, caret and navigation receipts where promised, and original external bytes. An interrupted save must leave recoverable work or a clear warning. | Started. Existing save/recovery fixes have focused coverage; full flow audit not yet completed. |
| Q2 — Trust imports and exports | Representative Markdown, media and workspace archives: round trip with exact-byte comparisons where required; malformed/cancelled import and interrupted export, duplicate handling and safe retry. Verify workspace switch and wrong/expired connected session where applicable. Preserve external files and independent backups. | Open. Reuse existing tests before adding new fixture coverage. |
| Q3 — Design language across the app | Compare Library, Recent, Search, Collections, Tags, Sources, Trash, editor, previews, Settings, Help and Activity on matching data. Check density/typography, action placement, icon meaning, selection/focus, empty/error/loading states, surface hierarchy, header compression and continuity. Compare Light, Dark and OLED, narrow and wide, normal and scaled Windows layouts. Reuse patterns where meaning is shared; document intentional platform differences. | Open. Capture mismatches by screen, contract, and concrete effect. Screenshots support layout only, not motion. |
| Q4 — Motion and responsiveness | Trace sidebar compression, pane changes, resize, selection, menu opening, scrolling, preview transitions and theme change with realistic notes/PDFs and a large library. Test interruption, reversal and reduced motion. Avoid avoidable synchronous layout/repaints; no correctness depending on transition completion. Assess dropped frames, frame interval p95/p99 and input-to-visible response, not average FPS alone. | Open. Native physical refresh-rate coverage is not established. |
| Q5 — Everyday interaction and accessibility | Exercise mouse, keyboard, and OS input where available. For drag/drop test action discoverability, target, feedback, invalid drop, keyboard alternative, cancel, narrow layout and retained focus. Compare right-click menus by resource/selection; options must be relevant, consistently ordered, and safe, with clear disabled states and undo/confirmation where appropriate. Check Escape priority, focus return, menus at screen edges, readable zoom, screen reader names, and reduced motion. | Started. Scroll-menu focus and pane-drop regression are covered; complete matrix still open. |
| Q6 — Release exact tested bytes | Verify clean tracked source, production updater signature against unchanged pinned key, fresh install and supported predecessor/Next update, failure/tamper refusal, restart, version and Help, safe uninstall, and a public download matching the qualified digest. Separate fixture, signed candidate, and published status. | Fixture baseline passed; existing production signer is not yet available to the authorized release runner. |

## Motion measurement protocol

Use a clean native Windows setup, record Windows/WebView2 version, profile, hardware, GPU acceleration, power mode, display scaling, fixed refresh/VRR mode and actual refresh. Use at least five warmed repetitions per interaction and retention of one first-use trace. Compare a small workspace and a realistic large one. Expected frame budgets are **16.67 ms at 60 Hz**, **8.33 ms at 120 Hz**, **6.94 ms at 144 Hz** and **4.17 ms at 240 Hz**. Compare measured displayed-frame intervals where available; renderer timings and synthetic throttling are diagnostics, not physical-display evidence. Flag repeatable misses, consecutive missed frames, and forced layout/paint or input blockers. App-owned stutters must be reproduced, fixed and remeasured or left explicitly open with evidence. Record exact rates covered; mark unavailable rates unverified. Do not certify physical displays from CI.

## Triage and evidence

- **P0:** work loss, corrupted output, trust breach, inability to open/install/update, or an irrecoverable workflow. Fix before release.
- **P1:** repeated broken or misleading daily workflow, missing keyboard path, inconsistent meaning across surfaces, or visibly repeatable stutter. Fix or explicitly document why release is limited.
- **P2:** meaningful polish without a correctness, usability, or safety gap. Group by shared cause; avoid one-off visual overrides.
- Each issue entry should record baseline/build, workflow and fixture, expected vs observed, priority, red check or trace, fix, green evidence, and remaining platform limitations. No supported rate, app flow, or release gate is closed on screenshots or unit tests alone.

| Evidence ID | Result | Boundary |
|---|---|---|
| E1 | Baseline: 16 product fixes and two test-only commits. 907 frontend tests and both Next UI builds passed. | Does not establish native input, physical refresh rates, or release readiness. |
| E2 | [Windows fixture run](https://github.com/VaibhavPandit-09/vaultor-kb/actions/runs/47614371224): fresh plus three predecessor cases passed. | Same baseline product tree with disposable updater signer, not a qualified release artifact. |

Next actions: audit the Q1 recovery matrix first; inventory recurring Q3/Q5 inconsistencies using paired screens and the current implementation; profile one high-frequency Q4 flow before changing motion. Keep development moving while Q6 signing is pending. On every tested batch, update the relevant issue evidence, then push a fast-forward to the existing Tauri development branch.
