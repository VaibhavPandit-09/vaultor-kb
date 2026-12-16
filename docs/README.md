# Documentation

Start with [CODEBASE.md](CODEBASE.md) for the current product, source map, architecture, contracts and limitations. Agents read [AGENTS.md](../AGENTS.md) and the [development workflow](development/AI_DEVELOPMENT_WORKFLOW.md) before changes. UI work additionally reads the design contracts below. [Root README](../README.md) and [mobile README](../mobile/README.md) are short discovery entry points; [.github release checklist](../.github/RELEASE_CHECKLIST.md) delegates to the release process.

Reviewed 2026-11-24. Windows x64 and macOS Apple Silicon 0.27.0 include Help. The [Android alpha.29 release record](android/releases/0.1.0-alpha.29.md) covers the direct upgrade from alpha.28. The [M26-C qualification](plans/VAULTOR-NEXT-M26-C.md) records the remaining Windows Next migration gate. Current topic guides own behavior. Qualification and versioned release records preserve historical evidence.

- [Vaultor Next M13 acceptance](plans/VAULTOR-NEXT-M13.md): original/current Windows screen matrix, checks, representative local evidence and remaining desktop parity.
- [Vaultor Next M26-B qualification](plans/VAULTOR-NEXT-M26-B.md) records the engineering candidate, acceptance evidence and remaining gates.
- [Vaultor Next M25 performance qualification](plans/VAULTOR-NEXT-M25.md) covers matched Windows measurements, managed autosave publication, and M26 gates.
- [Vaultor Next M17 acceptance closure](plans/VAULTOR-NEXT-M17.md): targeted UI fixes, critical desktop UX correction follow-up, shared Redo diagnostics, native workspace protection and controlled memory qualification.
- [Vaultor Next M16 workspace qualification](plans/VAULTOR-NEXT-M16.md): three-pane implementation and scoped visual/motion, responsive, safety and performance evidence.
- [Vaultor Next M15 acceptance candidate](plans/VAULTOR-NEXT-M15.md): supported Settings, mixed pins, session focus/arrangement, contextual controls and scoped Windows evidence.
- [Vaultor Next M14 acceptance](plans/VAULTOR-NEXT-M14.md): everyday sessions, Quick Access, controls, native checks and remaining visual/motion gates.

## User Help

Published Windows x64 and macOS Apple Silicon 0.27.0 Help, exact-source qualification and verified public delivery are tracked in [the release ledger](desktop/releases/v0.27.0.md).

The [Windows Next 0.28.0 candidate](desktop/releases/v0.28.0.md) records the planned one-time Electron replacement and the publication gate.

- [Help catalogue and articles](help/getting-started.md): offline user tasks; [catalogue](help/catalogue.json) indexes capabilities and platform baselines.
- [Help documentation governance](development/HELP-DOCUMENTATION.md): mandatory development and exact-source release reconciliation, validation and handoff.
- [Help Center tracker](plans/HELP-CENTER-TRACKER.md): development scope, coverage, checks and user acceptance.

## Architecture and security

- [WORKSPACES](architecture/WORKSPACES.md): Workspace identity, isolated contexts, adoption, selection and grants.
- [Synced Library](architecture/SYNCED-LIBRARY.md): Shared snapshot and outbox contract, GitHub repository grants and selected-folder isolation.
- [PLATFORM](architecture/PLATFORM.md): Shared/native transport, epochs, capability and platform boundaries.
- [MULTI-DEVICE](architecture/MULTI-DEVICE.md): Saved-change streams, conditional reconciliation and conflict limits.
- [COMPANIONS](architecture/COMPANIONS.md): Immutable host checkpoints, source authority, hashes/ranges, expiry and bounded manifest cache.
- [HOST-ACCESS](security/HOST-ACCESS.md): Owner bootstrap, pairing, pinned TLS, approval/revocation and agent access.
- [Vaultor Next HTTPS host](development/NEXT-HOST.md): Desktop discovery and pairing, Android transfers, browser certificate trust, versioned API and Docker setup.

## Design contracts

- [UI_PHILOSOPHY](design/UI_PHILOSOPHY.md): Authoritative desktop/shared density, continuity, motion, accessibility and reduced-motion rules.
- [Menu and copy audit,2026-10-29](design/MENU-UX-AUDIT-2026-10-29.md): Source/screenshot findings on Activity/window overlap, stale import history and wording across menus; historical baseline and rationale for the0.24.1 fixes.
- [ANDROID_UI_PHILOSOPHY](design/ANDROID_UI_PHILOSOPHY.md): Android extension: hybrid UI, reader, Back, platform adaptation and restrained semantic haptics.

## Native desktop initiative

- [Windows workspace and editor UX v2](desktop/windows-ux-v2/README.md) tracks the released baseline, inspector design and qualification.
- [Windows editor conversion](desktop/EDITOR-CONVERSION.md) tracks selection conversions, qualification and later conversion stages.

- [Vaultor Next migration tracker](plans/VAULTOR-NEXT.md): experimental Windows Tauri/Rust/SQLite foundation, build/run and deferred scope; [benchmark records](../benchmarks/tauri-rust/README.md) own comparisons. Published Electron releases remain separate.

- [Desktop experience tracker](plans/DESKTOP-EXPERIENCE-TRACKER.md): Authoritative D1–D4 and S audit, Windows D2/S interaction acceptance, D3 native implementation/qualification boundaries, task dependencies, acceptance, validation, commit and platform status. Complete D1–D4/S history is integrated into master and published Windows-only0.26.0. D1/D2/S Windows interaction review is accepted; D3/D4 subjective Windows acceptance remains pending. Fresh actual packaged startup/restart/journal/source/draft-recovery gates pass; historical journal-owner provenance remains unproven.

## Development and validation

- [AI_DEVELOPMENT_WORKFLOW](development/AI_DEVELOPMENT_WORKFLOW.md): Repository-wide AI efficiency policy, risk-based verification/evidence reuse, master-centered work, integration/protections and immutable recovery points.
- [OPERATIONS](development/OPERATIONS.md): Build/dev/Docker, environment, logs and targeted disposable diagnostics.
- [PERFORMANCE-TESTING](development/PERFORMANCE-TESTING.md): One-command local Windows Electron size and structural benchmarks, isolated workloads, typing diagnostics, reports and compatible history/baselines.
- [API](development/API.md): Shared domain APIs, revisions, compatibility and diagnostics.
- [PRIMARY-TEST-WORKSPACE](development/PRIMARY-TEST-WORKSPACE.md): Marked Small/Atlas fixtures, guarded launch/reset and reproducible seed.
- [ATLAS-BASELINE](development/ATLAS-BASELINE.md): Historical0.4.1 corpus measurements and sample limitations.
- [FILE-SEARCH-MEASUREMENTS](development/FILE-SEARCH-MEASUREMENTS.md): Historical bounded extraction/coverage and search observations.
- [SCALE-INTEGRATION](development/SCALE-INTEGRATION.md): Historical0.7.1 scale/fault results; compare only under stated conditions.

## Desktop delivery

- [Windows0.26.0 release](desktop/releases/v0.26.0.md): Desktop Experience consolidation; packaged native/recovery, isolated upgrade and original-key public updater qualification pass.

- [Windows0.25.2 release](desktop/releases/v0.25.2.md): Single-click linked Markdown navigation; Windows-only publication and verification.
- [Windows0.25.1 release](desktop/releases/v0.25.1.md): Linked Markdown hyperlink rendering/activation fix; Windows-only publication and verification.
- [Windows0.25.0 release](desktop/releases/v0.25.0.md): Consistency/relationships/unified import, final integrity checks, Windows-only publication and user-owned detailed Windows/macOS acceptance.

- [Windows/Mac0.24.2 release](desktop/releases/v0.24.2.md): Search, filters and paging remain available through animated browse-header compression.
- [Windows0.24.1 release](desktop/releases/v0.24.1.md): Caption overlap, current import inventory and clearer menu actions; qualification and platform status.
- [Windows0.24.0 release](desktop/releases/v0.24.0.md): Activity, safe repeat imports/all-pages Trash, one-row compact headers and first-paint themes; exact qualification/publication status.

- [Windows0.23.1 release](desktop/releases/v0.23.1.md): published performance/fidelity patch, packaged native acceptance, original-key public updater verification and remaining large-document limits.

- [Windows0.23.0 release](desktop/releases/v0.23.0.md): explicitly authorized Windows-only publication, verified public updater and disclosed failed1MiB performance qualification.

- [0.22.0 release candidate](desktop/releases/v0.22.0.md): recursive collection deletion, Windows artifact/acceptance status and exact-source Mac handoff.

- [0.21.0 release ledger](desktop/releases/v0.21.0.md): Both public platform pairs, Latest status and explicit Windows remaining-runtime-test waiver.

- [Windows 0.20.0 milestone](desktop/releases/v0.20.0.md): Efficiency policy, per-volume NTFS carriers, Settings layout and update visibility; exact source/platform qualification.

- [INSTALLATION-AND-UPDATES](desktop/INSTALLATION-AND-UPDATES.md): User installation/update order and honest platform availability.
- [DESKTOP](desktop/DESKTOP.md): Electron/owned server, storage/processes, native files and connections.
- [UPDATES](desktop/UPDATES.md): Original-key verification, update staging, stopped-host backups and recovery.
- [RELEASE-PROCESS](desktop/RELEASE-PROCESS.md): Agent-owned versions/builds/signing/native gates and publication.
- [RELEASE-NOTES-TEMPLATE](desktop/RELEASE-NOTES-TEMPLATE.md): Per-release compatibility/platform/evidence template.
- [DESKTOP-SETUP-TROUBLESHOOTING](desktop/DESKTOP-SETUP-TROUBLESHOOTING.md): Toolchain, npm/Electron and bundling failures.
- [MAC-HANDOFF](desktop/MAC-HANDOFF.md): Current exact-source native Mac blockers/qualification; old tags remain evidence.

## Workspace behavior

- [ACTIVITY](workspace/ACTIVITY.md): Background task ownership, scoped receipts, admission, pause/restart, verified outputs and typed maintenance waits.

- [LINKED-SOURCES](workspace/LINKED-SOURCES.md): Windows external folders, bounded rich-text fidelity, explicit Save, private recovery and reference-only portability.
- [IMPORTS](workspace/IMPORTS.md): Ordinary file/folder acquisition, batch relationship resolution, limits, resume and UI disclosure patterns.
- [LIBRARY](workspace/LIBRARY.md): Resource browsing, collections/tags/pins and organization.
- [SEARCH](workspace/SEARCH.md): Title-first Library/Ctrl+K, explicit saved content, extraction and coverage.
- [REFERENCES](workspace/REFERENCES.md): Categories, thumbnails, saved references/occurrence counts and safe navigation.
- [RESOURCE-LIFECYCLE](workspace/RESOURCE-LIFECYCLE.md): Trash/Restore/purge, revisions, drafts, cleanup and portable state.
- [SESSIONS](workspace/SESSIONS.md): Session restoration, protected drafts, save conflicts and scoped recovery.
- [NAVIGATION](workspace/NAVIGATION.md): Open Notes sessions, visible slots, explicit splits, session journeys and navigation/save barriers.
- [TABLES](workspace/TABLES.md): Same-editor expanded tables, IDs, filtering, paste/copy and CSV.
- [IMAGES](workspace/IMAGES.md): Managed resource-backed images, placement/original distinction and byte bounds.
- [NOTE-EXPORTS](workspace/NOTE-EXPORTS.md): Immutable note/graph formats, fidelity, evidence scope and limits.
- [WORKSPACE-TRANSFERS](workspace/WORKSPACE-TRANSFERS.md): Full archives, import-as-new, replacement and independent desktop copies.
- [REVIEWS](workspace/REVIEWS.md): Immutable evidence, conditional triage, retention and portability.
- [SETTINGS](workspace/SETTINGS.md): Scoped settings/search/reset/save and keyboard behavior.
- [APPEARANCE](workspace/APPEARANCE.md): Theme/OLED tokens, opacity and coordinated theme reveal.
- [MOTION](workspace/MOTION.md): Shared desktop motion lifecycle, identity and reduced motion.

## Android behavior and delivery

- [ANDROID](android/ANDROID.md): Android onboarding, platform/storage authority, build/signing/upgrade/release and test boundaries.
- [Android Next UI-R2 focused visual evidence](android/UI-R2-FOCUSED-EVIDENCE.md)
- [Android Next test distribution](android/ANDROID-NEXT-TEST-DISTRIBUTION.md)
- [SHELL-NAVIGATION](android/SHELL-NAVIGATION.md): Home/Library/Review, Sources/management, contextual settings, retained resource motion.
- [READER](android/READER.md): Safe immutable renderer, reading controls, journeys and legacy recovery.
- [READER-CONTEXT](android/READER-CONTEXT.md): Reading anchors, contextual Find/media, Back and interaction states.
- [MEDIA](android/MEDIA.md): Native image/PDF previews, original-file output/cache and legacy media recovery.
- [OFFLINE](android/OFFLINE.md): Verified activation/search/retention, policies, persistent locks and recovery.
- [REVIEW-CAPTURE](android/REVIEW-CAPTURE.md): Protected drafts, frozen evidence, one-action queue completion and feedback timing.
- [REVIEW-SYNC](android/REVIEW-SYNC.md): Captured-source dispatch, uncertain retries, receipts and desktop status.
- [IMPORTS](android/IMPORTS.md): Acquisition/staging, confirmed destinations, durable host creation/provenance and ZIP approval.
- [EXPORTS-AND-CONNECTIONS](android/EXPORTS-AND-CONNECTIONS.md): Full/partial exports, discovery, pinned recovery and verified APK updates.
- [INTERACTION-FOUNDATIONS](android/INTERACTION-FOUNDATIONS.md): Current hybrid motion/theme/haptic engine and physical acceptance limits.
- [HAPTIC-CAPTURE-TRACE](android/HAPTIC-CAPTURE-TRACE.md): Build-gated genuine capture diagnostics and user-owned hardware procedure.
- [ADR-001-ANDROID-NEXT](android/ADR-001-ANDROID-NEXT.md): Android Next shell, shared Tiptap engine, Rust core portability, and hosting ADR (proposed, pending A0 benchmarks).
- [A0-PLAN](android/A0-PLAN.md): Android Next repository audit, A0 spikes, A0–A9 milestone breakdown, and dependency graph; paired with [parity-ledger.json](android/parity-ledger.json) and [AN-BE-001](handoffs/vaultor-android-next/LATEST.md).

## Remaining work

- [future-roadmap](plans/future-roadmap.md): Unqualified platforms/acceptance, known debt, deferred backups and future ideas; no implicit implementation authorization.

## Qualification evidence

- [Linked Markdown1MiB candidate](development/qualification/LINKED-MARKDOWN-1M.md): implemented range/worker improvements, current before/after results, native fidelity checks and unresolved foreground performance gate.

- [Linked external folders implementation](development/LINKED-SOURCES.md): current authorized L1–L6 production implementation, practical Windows contract, integration and release progress.
- [Linked Markdown Gate 1](development/qualification/LINKED-MARKDOWN-G1.md): editing engine and remediation, current bounded capability contract, mounted/IME/performance evidence and Conditional verdict; no linked-folder writes or release.
- [Linked Markdown Gate 2](development/qualification/LINKED-MARKDOWN-G2.md): isolated native ownership, revision/draft API, durable exclusive saving, recovery and watcher qualification; Conditional Windows verdict, no public authority or release.
- [Linked Markdown Gate 3](development/qualification/LINKED-MARKDOWN-G3.md): BLOCKED private qualification; Gate3B new-inode hardlink/revision/crash evidence, metadata blockers, rejected candidates and review prerequisites; source writes refused, no public activation or release.

- [Linked Markdown](development/qualification/LINKED-MARKDOWN.md): completed five-phase feasibility qualification and historical source-fidelity/filesystem experiments; subsequent engineering contracts live in the Gate reports above, with no production feature or release.

- [R6](development/qualification/R6.md): Historical R6 integrated/native/upgrade evidence with failures and corrected reruns.
- [R7-R9](development/qualification/R7-R9.md): Source-lock security defect/repair, actual upgrades, OS consent and published artifact checks.
- [R10](development/qualification/R10.md): Final integrated measurements, faults, security advisories, native/release results and remaining limits.

## Release and candidate records

These retain immutable source/artifact/signing identities, migration/compatibility, actual checks and explicit platform/manual limits. An unpublished candidate is not a public update. Historical future tense or stop gates apply only to that dated release; use current topic guides for development. All records are retained because they provide unique release/upgrade or acceptance evidence.

Desktop: [v0.3.0](desktop/releases/v0.3.0.md) · [v0.3.1](desktop/releases/v0.3.1.md) · [v0.3.2](desktop/releases/v0.3.2.md) · [v0.4.0](desktop/releases/v0.4.0.md) · [v0.4.1](desktop/releases/v0.4.1.md) · [v0.5.0](desktop/releases/v0.5.0.md) · [v0.6.0](desktop/releases/v0.6.0.md) · [v0.7.0](desktop/releases/v0.7.0.md) · [v0.7.1](desktop/releases/v0.7.1.md) · [v0.8.0](desktop/releases/v0.8.0.md) · [v0.9.0](desktop/releases/v0.9.0.md) · [v0.10.0](desktop/releases/v0.10.0.md) · [v0.11.0](desktop/releases/v0.11.0.md) · [v0.12.0](desktop/releases/v0.12.0.md) · [v0.13.0](desktop/releases/v0.13.0.md) · [v0.14.0](desktop/releases/v0.14.0.md) · [v0.15.0](desktop/releases/v0.15.0.md) · [v0.16.0](desktop/releases/v0.16.0.md) · [v0.16.1](desktop/releases/v0.16.1.md).

Android: [0.1.0-alpha.1](android/releases/0.1.0-alpha.1.md) · [0.1.0-alpha.2](android/releases/0.1.0-alpha.2.md) · [0.1.0-alpha.3](android/releases/0.1.0-alpha.3.md) · [0.1.0-alpha.4](android/releases/0.1.0-alpha.4.md) · [0.1.0-alpha.5](android/releases/0.1.0-alpha.5.md) · [0.1.0-alpha.6.1](android/releases/0.1.0-alpha.6.1.md) · [0.1.0-alpha.7.2](android/releases/0.1.0-alpha.7.2.md) · [0.1.0-alpha.8](android/releases/0.1.0-alpha.8.md) · [0.1.0-alpha.9.1](android/releases/0.1.0-alpha.9.1.md) · [0.1.0-alpha.9](android/releases/0.1.0-alpha.9.md) · [0.1.0-alpha.10](android/releases/0.1.0-alpha.10.md) · [0.1.0-alpha.11](android/releases/0.1.0-alpha.11.md) · [0.1.0-alpha.12](android/releases/0.1.0-alpha.12.md) · [0.1.0-alpha.13](android/releases/0.1.0-alpha.13.md) · [0.1.0-alpha.14](android/releases/0.1.0-alpha.14.md) · [0.1.0-alpha.15](android/releases/0.1.0-alpha.15.md) · [0.1.0-alpha.16](android/releases/0.1.0-alpha.16.md) · [0.1.0-alpha.17](android/releases/0.1.0-alpha.17.md) · [0.1.0-alpha.18](android/releases/0.1.0-alpha.18.md) · [0.1.0-alpha.19](android/releases/0.1.0-alpha.19.md) · [0.1.0-alpha.20](android/releases/0.1.0-alpha.20.md) · [0.1.0-alpha.21](android/releases/0.1.0-alpha.21.md) · [0.1.0-alpha.22](android/releases/0.1.0-alpha.22.md) · [0.1.0-alpha.23](android/releases/0.1.0-alpha.23.md) · [0.1.0-alpha.24](android/releases/0.1.0-alpha.24.md) · [0.1.0-alpha.27](android/releases/0.1.0-alpha.27.md) · [0.1.0-alpha.28](android/releases/0.1.0-alpha.28.md).

- [Desktop 0.18.2 release evidence](desktop/releases/v0.18.2.md): pane placement, diagnostic classification and partial-platform qualification.
- [Desktop 0.18.1 release evidence](desktop/releases/v0.18.1.md): collection compression, directory modes and patch qualification.
- [Desktop 0.18.0 release evidence](desktop/releases/v0.18.0.md): nested collections, recursive imports, Windows qualification and the Mac/Latest gate.
- [Desktop 0.17.0 release evidence](desktop/releases/v0.17.0.md): Open Notes/session migration, Windows qualification and the incomplete Mac/Latest gate.

- [Desktop0.19.0 release evidence](desktop/releases/v0.19.0.md): Windows linked external folders, bounded filesystem/editor contract and original-key publication.

- [Desktop0.19.1 release evidence](desktop/releases/v0.19.1.md): ordinary NTFS tracking-ID admission and formatted read-only Markdown patch.

- [Mac 0.21.0 release](desktop/releases/v0.21.0.md): native APFS linked folders, actual Mac publication evidence and exact-tag Windows/complete-platform handoff.

Vaultor Next acceptance includes the [migration tracker](plans/VAULTOR-NEXT.md), [functional parity register](plans/VAULTOR-NEXT-PARITY.csv), [UI reconciliation audit](plans/VAULTOR-NEXT-UI-AUDIT.md), [quality dossier](plans/VAULTOR-NEXT-QUALITY-DOSSIER.md), and [direct-upgrade qualification](plans/VAULTOR-NEXT-M26-C.md). Published Electron release documentation remains separate.
