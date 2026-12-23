# Current Mac release qualification handoff

Reviewed 2026-11-08. Complete-platform 0.21.0 remains published as Latest; its ledger records the explicit remaining Windows-runtime waiver. The 0.22.0 release candidate remains a separate pending platform record. 0.23.0/0.23.1 retain disclosed performance limits. 0.24.2 Mac arm64 qualification is completed. 0.26.0 Mac arm64 qualification is completed. 0.27.0 Mac arm64 qualification is completed and the verified Mac pair is published to v0.27.0.

Windows-only 0.25.2 is published; [its ledger](releases/v0.25.2.md) owns delivery and actual acceptance.

## Vaultor Next on request

The Windows 0.29.0 candidate uses a fresh Windows updater identity. A macOS handoff still requires version-specific authorization and its own approved macOS update trust and signing setup. Use only the final qualified Windows source record when identifying the companion build.

Start only after authorization for the specific version. In that version's release ledger, record the exact immutable Windows release tag and full commit SHA, the source and installed version used for macOS, and the Windows installer and updater digests before adding assets. Check out the exact release SHA cleanly. If the tag lacks a supported Next macOS build, record the blocker and use a separately reviewed, versioned source handoff. Leave the Windows tag in place.

Build natively on Apple Silicon for `aarch64-apple-darwin`. Record macOS, Xcode/Command Line Tools, Rust, Node/npm, and the locked Tauri build versions. Use separately authorized Developer ID signing and notarization credentials and the updater trust approved for this Next macOS release. Verify app code signing, Gatekeeper assessment, notarization and stapling, installer architecture, updater signature, exact digests, and a disposable install with saved-note recovery, Help, and safe uninstall. Test update behavior if offered for that version.

Append only new macOS asset names and macOS-specific metadata to the versioned release after approval. Compare downloaded digests and confirm the existing Windows setup executable, signature and feed manifest are byte-for-byte unchanged. macOS does not block the routine Windows gate.

### Windows UX v2 / 0.30.0

If a Mac companion is requested, start from the published 0.30.0 tag after resolving its commit and independently recording the Windows asset digests. The W0–W5 slice adds the workspace inspector, independent manual Writing review and inline actions, saved Highlights browsing and exact jumps, optional docked formatting, and shared popup behavior. Follow the native Apple Silicon procedure above. Exercise inspector focus and resizing, an exact Highlights jump, editor selection and Undo, keyboard and reduced-motion behavior, offline What's New, and disposable note and linked-source preservation. Mac signing, packaging, updater trust and runtime qualification remain open. Leave the Windows release files and feed intact.

### Managed-note conversion / 0.31.0

If a companion build is requested, start from the final 0.31.0 Windows tag after recording its resolved source and public installer and feed digests. Follow the native Apple Silicon signing and packaging procedure above. Exercise the toolbar and context menu with selected highlighted lines, one Undo per conversion, saved reopen and exact Highlights navigation. Check code whitespace, CSV/TSV previews, whole-table TSV, text transforms, and offline What's New. Verify the macOS key equivalents, assistive technology and source preservation on disposable data. No macOS installer or updater is qualified here. Preserve the tagged Windows assets and feed.

### Highlights and Library Trash / 0.32.0

If a companion build is requested, start from the final 0.32.0 Windows tag after recording the source and published Windows installer and feed digests. On Apple Silicon, follow the macOS signing and notarization procedure above. Check empty and populated Highlights at narrow and wide widths, menu contrast and keyboard access, drag cancellation and confirmation, Restore after a full restart, and byte preservation of a disposable linked Markdown original. Verify offline What's New. The exact macOS installer, updater identity and native behavior require their own qualification.

### Library keyboard and Trash / 0.32.1

If a Mac companion is requested, use the final Windows tag after resolving its source and recording the installer and feed digests. In an installed Mac build with disposable notes, focus a Library row and then More. Check Return and Space, Escape focus return, and the existing row and checkbox shortcuts. Check overflow placement in narrow split panes with reduced motion. Verify Empty Trash contrast in Light, Dark, and OLED, and use Escape and Cancel to confirm the trashed note is preserved. Check bundled What's New offline.

Hosted Windows checks leave WKWebView, Mac keyboard traversal, VoiceOver, and physical displays unverified. Follow the Apple Silicon signing and notarization process above only for a separately authorized Mac build.

### List selection boundary / 0.32.2

For a separately authorized Mac companion, resolve the final Windows tag and record its installer and feed digests. In a managed note, select from within a marked numbered item through the start of the next item. Convert to bullets from the toolbar and keyboard menu. Confirm the untouched item retains its number, the converted item keeps nesting, line breaks and inline marks, one Undo restores the original, and the converted list survives save and reopen. Check the bundled notes offline. Hosted Windows evidence leaves native Mac selection, WKWebView, signing and updater qualification open.

## 0.27.0 Mac qualification summary

On Apple Silicon (macOS arm64, Temurin OpenJDK 25+36, Node v22.16.0), verified clean immutable `v0.27.0` source (`7b7cf824e5f637b0918c49e8518b11054b1211f1`). Used matching original private release key from `desktop/cache/release-signing/private.pem` matching `desktop/release-trust.json`. Rebuilt UI (`npm --prefix desktop run build`), embedded backend JAR (`npm --prefix desktop run prepare-server`), Darwin ABI helper (`libvaultor-files.dylib`) and pinned `darwin-arm64` runtime into original-key `Vaultor-0.27.0-mac-arm64.dmg` (280,750,080 bytes, SHA256 `e0f9a227c834c76a00d24eb507347c11b825360cad1e7dbe984705b1094ccf65`) and `.dmg.vaultor.json` (401 bytes, SHA256 `8d6e157cfd850ab4016e3d2432bf5a64d8a0264eb41ccf2ce4564a5da2e4586f`). Verified ad-hoc codesign (`codesign --verify --deep --strict desktop/releases/mac-arm64/Vaultor.app`), valid DMG CRC32 checksums (`hdiutil verify`), read-only mount, and Applications symlink.

Native qualification passed:
- Desktop test suite: 143 passed, 0 failed, 2 skipped (Windows-specific helpers), including all 34 linked documents tests and native channel test with canonicalized APFS TMPDIR.
- Root Help validator tests: 17 passed, 0 failed (`node scripts/validate-help.test.mjs`).
- Packaged release startup qualification (`VAULTOR_RELEASE_STARTUP_CHECK=1`): Library, bundled host, protocol3 and desktop/updater identity 0.27.0 verified.
- Packaged Help smoke qualification (`VAULTOR_HELP_CHECK=1`): verified on disposable owned workspace (`vaultor-chrome-native-MaOsxj`), application menu IPC, contextual editor/Settings, eight required searches with renderer network disabled, live shortcuts, copy, narrow table layout, read-only rendering, retained mounted draft, and Settings Help focus.
- Absent Mac pair uploaded via `npm --prefix desktop run publish:release -- --publish --add-platform --notes docs/desktop/releases/v0.27.0.md`.
- All four public release assets (Windows EXE + sidecar and Mac DMG + sidecar) verified via independent download and digest matching against `desktop/release-trust.json`.
- Complete-platform Latest remains 0.21.0 per 0.23.0+ large-document limits; 0.4.1+ updaters discover their matching platform pair independently. [0.27.0 ledger](releases/v0.27.0.md).

## 0.26.0 Mac qualification summary

On an arranged Apple Silicon Mac mini (macOS 27.0.1 arm64, Temurin OpenJDK 25+36, Node v22.16.0), verified clean immutable `v0.26.0` source (`4352b9c17929b7240d4ee44bfef03cd201709369`). Used matching original private release key from `desktop/cache/release-signing/private.pem` matching `desktop/release-trust.json`. Rebuilt UI (`npm --prefix desktop run build`), embedded backend JAR (`npm --prefix desktop run prepare-server`), Darwin ABI helper (`libvaultor-files.dylib`) and pinned `darwin-arm64` runtime into original-key `Vaultor-0.26.0-mac-arm64.dmg` (280,708,400 bytes, SHA256 `c2cf13f7912c3ed37a8a01f05a6fa072b05dc53fc83aef1adecbe469e243f372`) and `.dmg.vaultor.json` (SHA256 `8d6f9e9e3495c89b59c723935116af144b473dc05a98c59490e13a8c700f5318`). Verified ad-hoc codesign (`codesign --verify --deep --strict desktop/releases/mac-arm64/Vaultor.app`), valid DMG CRC32 checksums (`hdiutil verify`), read-only mount, and Applications symlink.

Native qualification passed:
- Desktop test suite: 143 passed, 0 failed, 2 skipped (Windows-specific helpers), including all 34 linked documents tests and native channel test with canonicalized APFS TMPDIR.
- Packaged release startup qualification (`VAULTOR_RELEASE_STARTUP_CHECK=1`): Library, bundled host, protocol3 and desktop/updater identity 0.26.0 verified.
- Packaged Desktop Experience (D1) qualification (`VAULTOR_DESKTOP_EXPERIENCE_CHECK=1`): eight visits, bounded history, edge menu, keyboard focus, native text menu.
- Packaged Adaptive Sidebar / Navigator Refinement qualification (`VAULTOR_NAVIGATOR_REFINEMENT_CHECK=1`): zero-tag states/first creation, three-level sidebar grant/tree/open, editor draft retained, category state, linked→tag through shared drag with fixed source geometry, file bytes unchanged, narrow floating bounds and cleanup.
- Packaged Contextual Command Menu Refinement qualification (`VAULTOR_D3_MENU_REFINEMENT=1`): 36px computed tree, 7-level hierarchy/keyboard, contextual rename/create/membership preservation, D2 hover/Escape source continuity, narrow floating overflow and menu placement.
- Packaged browse compression qualification (`VAULTOR_BROWSE_COMPRESSION_CHECK=1`): tested all 25 configurations across five browse screens (Library, Recent, Pinned, Collections, Collection) at five window widths (1440, 1000, 680, 600, 440px). Evaluated 250 scroll-driven frames throughout forward/reverse scroll depths. Verified zero overflow (`scrollWidth <= clientWidth`), continuous input identity (`input === window.__compressionInput`), hit-testable controls (search, filters, pagination, heading actions), retained input value and focus across compression transitions, context disclosure opening/closing with Escape key handling, and prefers-reduced-motion media emulation.
- Absent Mac pair uploaded via `npm --prefix desktop run publish:release -- --publish --add-platform --notes docs/desktop/releases/v0.26.0.md`.
- All four public release assets (Windows EXE + sidecar and Mac DMG + sidecar) verified via independent download and digest matching against `desktop/release-trust.json`.
- Complete-platform Latest remains 0.21.0 per 0.23.0+ large-document limits; 0.4.1+ updaters discover their matching platform pair independently. [0.26.0 ledger](releases/v0.26.0.md).


## 0.25 milestone and 0.25.2 patch — explicitly deferred

The user authorized Windows x64 only and owns later macOS runtime acceptance. No0.25.x Mac build, installer, runtime test or publication is authorized in this release task. Existing0.24.2 Mac downloads remain unchanged. This deferral does not block the Windows-only non-latest release. Use the immutable v0.25.2 source for a future separately authorized Mac qualification; never imply Windows checks certify it or replace historical artifacts.

## 0.24.2 Mac qualification summary

On an arranged Apple Silicon Mac mini (macOS 27.0.0 arm64, Temurin OpenJDK 25+36, Node v22.16.0), verified clean immutable `v0.24.2` source (`ae0a674a0924d11cde84190865f1bab1189af909`). Used matching original private release key from `desktop/cache/release-signing/private.pem` matching `desktop/release-trust.json`. Rebuilt UI, embedded backend JAR, Darwin ABI helper and pinned `darwin-arm64` runtime into original-key `Vaultor-0.24.2-mac-arm64.dmg` (280,589,298 bytes, SHA256 `d170569db89289def67270735ce0ebd15efb4a44d1db4b3522a3d42ab88b247a`) and `.dmg.vaultor.json`. Verified ad-hoc codesign (`codesign --verify --deep --strict`), valid DMG CRC32 checksums (`hdiutil verify`), read-only mount, and Applications symlink.

Native qualification passed:
- Packaged browse compression qualification (`native-browse-compression-check.mjs` via `chrome-smoke.mjs` with `VAULTOR_BROWSE_COMPRESSION_CHECK=1`): tested all 25 configurations across five browse screens (Library, Recent, Pinned, Collections, Collection) at five window widths (1440, 1000, 680, 600, 440px). Evaluated 250 scroll-driven frames throughout forward/reverse scroll depths. Verified zero overflow (`scrollWidth <= clientWidth`), continuous input identity (`input === window.__compressionInput`), hit-testable controls (search, filters, pagination, heading actions), retained input value and focus across compression transitions, context disclosure opening/closing with Escape key handling, captured 20 motion frames (forward 0-9, reverse 0-9), and prefers-reduced-motion media emulation settling to compact endpoints.
- Desktop test suite: 120/120 passed, 2 skipped (Windows-specific helper tests).
- Absent Mac pair uploaded via `npm --prefix desktop run publish:release -- --publish --add-platform --notes docs/desktop/releases/v0.24.2.md`. All four public release assets verified via independent download and digest matching against `desktop/release-trust.json`.
- Complete-platform Latest remains 0.21.0 per 0.23.0+ large-document limits; 0.4.1+ updaters discover their matching platform pair independently.

## 0.24.1 Windows-only menu and import reliability release

Windows0.24.1 is published at immutable v0.24.1/source`acbd2e4334331cbe7a05f7ff1aee6777a014487b`. Mac build/acceptance access is unavailable. [The0.24.1 ledger](releases/v0.24.1.md) records Windows qualification and the final immutable source. Use that exact v0.24.1 tag and matching package/lock version, original signer, fresh UI/server and native arm64 packaging. Qualify native menu commands/focus, Activity/control geometry at supported widths/scales, import recognition after collection deletion/Trash/purge, paused import/purge restart and clear action-specific confirmations. Windows acceptance does not certify macOS geometry or platform behavior. Add only an absent verified Mac pair through RELEASE-PROCESS; never move the tag or replace published Windows bytes.

## 0.24.0 Windows-only UX reliability release

Windows0.24.0 is published at immutable v0.24.0/source`4bde1ab944aacbf29bffb0aee193bad1a4c51332`, separately tracked in [its ledger](releases/v0.24.0.md). Mac access is unavailable in this Windows session; no0.24.0 DMG or native acceptance is claimed. Use that exact immutable tag and package/lock0.24.0, original key, fresh UI/server and native arm64 packaging. Qualify Activity dispatch/navigation/restart, source/generation refusal, byte-verified reimport choices, all-pages snapshot purge/cleanup, compact width/focus behavior and pre-paint/native Light/Dark/OLED/OS. Windows evidence does not establish Mac first-paint/window behavior or APFS/native integration. Only add an absent Mac pair under RELEASE-PROCESS after native qualification; never replace the Windows bytes or move its tag.

## 0.23.1 Windows-only performance and fidelity patch

Windows0.23.1 is published with explicit Windows-only release authorization at immutable v0.23.1 /`343fafa5f6b9bea9abd341dcbd6215a72fc346b3`. On separately arranged native Apple Silicon access, use immutable v0.23.1 (resolve the exact commit from the tag), preserve package/lock0.23.1 and the original signing key. Build fresh UI/server/native arm64 DMG and verify APFS source preservation, coalesced code/table/list checkpoints, explicit Save/conflict/protected draft/restart and focus/navigation. Windows sequential benchmark evidence and the remaining packaged rapid-input limitation do not certify Mac performance. Mac stays0.21.0; no0.23.1 DMG or acceptance is claimed. Follow RELEASE-PROCESS for any separately authorized absent-platform addition; never move the tag or replace the Windows pair.

## 0.23.0 linked Markdown candidate — deferred batch qualification

Windows0.23.0 is now published with explicit user authorization despite the unresolved performance gate. No Mac publication or performance acceptance is implied. Use immutable v0.23.0 /`4b5fbc5797fbba471cb1faec8cd4fecbdb499360` (implementation `a3564c7f2f8254d7fe09c675c16adf3cf7f6c32c`), not moving master or an older tag; preserve package/lock0.23.0 and the original signing key. [Candidate evidence](../development/qualification/LINKED-MARKDOWN-1M.md) owns current results/blockers. On later arranged Apple Silicon access, build fresh UI/server/native arm64 artifacts; rerun the shared differential/source-fidelity checks and APFS Save/conflict/durable-draft/restart/carrier checks at256KiB,512KiB and1MiB. Measure packaged typing/selection/history/long tasks and context-sensitive full parsing, including beginning/middle/end byte-local edits, BOM/CRLF/protected syntax, panes/navigation/search and recovery. Retain0.22.0 recursive-deletion semantics. Windows results cannot certify Mac UI/APFS. Do not upload Mac assets until separately authorized and native Mac qualification is complete; preserve the failed performance evidence in any batch acceptance. No Mac qualification is performed in this milestone.

## 0.22.0 recursive collection deletion

Use immutable tag v0.22.0 /55c1f1b47add18bed785dc6f3b960705621cc6eb from the release candidate ledger, not moving master, and verify its resolved commit against the GitHub draft source. Preserve desktop package/lock0.22.0 and original signer. On arranged Apple Silicon access, follow RELEASE-PROCESS.md to build fresh UI, bundled server/runtime and original-key DMG/sidecar. Run the focused shared collection/lifecycle regressions only when changed source/evidence requires it; run the packaged disposable native-collection-deletion-check (VAULTOR_COLLECTION_DELETION_CHECK=1 through chrome-smoke.mjs) for the actual204-file import, keep mode, Trash197/shared7, dirty-note/Restore, root/parent navigation, Escape/focus and narrow layout. Use existing owned first/save/PDF/restart checks and Mac mount/codesign/installer/sidecar acceptance. No linked-folder filesystem/Android requalification is needed for this collection-only behavior.

Add only the absent verified Mac pair to the existing v0.22.0 draft from that exact tag using publish:release -- --publish --notes docs/desktop/releases/v0.22.0.md. Verify both platform pairs and native results before publishing complete-platform stable/Latest. Do not move the tag or replace Windows bytes. Source defects require a new version. Windows evidence does not certify Mac acceptance. The [0.22.0 ledger](releases/v0.22.0.md) owns exact Windows results and remaining limits.

## 0.18.2 pending qualification

Windows0.18.2 is published from immutable v0.18.2 / 6dc689e0065a0b6636fbccc7a77223a568eef14a; native Mac access was unavailable on2026-10-24 (trusted endpoint connection timed out). Keep complete-platform Latest at0.18.1. On arranged Apple Silicon access, check out immutable v0.18.2 and verify its exact source hash against the release ledger. Preserve package/lock0.18.2 and original signing identity. Build fresh UI/server/arm64 runtime and DMG using RELEASE-PROCESS.md. Run packaged native-navigation-check (Fill/reuse, real browser delivery classification, genuine error/save conflict, resize/scroll, reduced motion and restore), native-session-check, native-collection-check, first/save/PDF/relaunch, mount/codesign and original-key sidecar verification. Add only the absent DMG/sidecar using --publish --add-platform from that tag. Download/verify both public platform pairs and updater discovery before explicitly promoting Latest. Do not move the tag or replace Windows bytes; source corrections require another version. No Mac0.18.2 result is claimed.

## 0.18.1 Mac qualification summary

On an arranged Apple Silicon Mac mini (macOS 27.0.0 arm64, Temurin OpenJDK 25+36, Node v22.16.0), verified clean immutable `v0.18.1` source. Obtained the matching original private release key privately outside Git. Built fresh UI, embedded backend JAR and pinned arm64 JRE into original-key `Vaultor-0.18.1-mac-arm64.dmg` (280,180,540 bytes, SHA256 `ac61e4d95d3c8d2ff0e54eec63165b70f49f04cdd54dcddddfe105f1c9d41712`) and `.dmg.vaultor.json`. Verified ad-hoc codesign (`codesign --verify --deep --strict`), valid DMG CRC32 checksums (`hdiutil verify`), read-only mount, Applications symlink and standard Gatekeeper consent.

Native qualification passed:
- Packaged first/save/PDF/relaunch (`native-owned-smoke.mjs`) with system Java removed from PATH (`/usr/bin:/bin`). Verified bundled runtime auto-start, note creation, typing, save indicator, PDF export and native PDF rendering, close-to-tray and session restoration across relaunch.
- Packaged native collection qualification (`native-collection-check.mjs`): 100 direct resources, immediate children, nested collections (`docs/android/releases`), 180 animated frames sampled during scroll reversals (no breadcrumb/title collisions, no overflow, `titleTop >= navBottom - 1`), Path disclosure dialog, Escape key handling, 1320/680/440px window sizes, prefers-reduced-motion emulation, All vs Hierarchy directory presentation, keyboard tree expansion (ArrowRight), server-persisted view preference verified across reload, and deep ancestry with 9 parent nodes and long 2-line title.
- Native folder qualification (`native-folder-check.mjs`): 204 files, empty directories, managed links, backlinks, code preservation, bounded review, themes/narrow layout, export and renderer restart.
- Native review qualification (`native-review-check.mjs`): review triage, counts/paging, original revision preservation, scoped entry, Escape, themes (Light/Dark/OLED), narrow layouts, preview switching (side/floating).
- Native transfer and workspace qualification checks: staged ZIP preview, commit, open, refresh, isolated destinations, workspace selection.
- Absent Mac pair uploaded using `npm --prefix desktop run publish:release -- --publish --add-platform --notes docs/desktop/releases/v0.18.1.md`. All four public release assets verified via GitHub metadata and SHA256 digests. Release promoted explicitly to Latest via `gh release edit v0.18.1 --draft=false --latest`.

## Next handoff guidance for future releases

For future releases requiring native Mac qualification: fetch and verify clean immutable tag against the GitHub release source commit; package/lock must agree. Obtain the matching original private release key privately outside Git; preserve `desktop/release-trust.json`. Follow RELEASE-PROCESS.md: npm ci; BUILD_VERSION/VITE_BUILD_VERSION; fresh UI, embedded JAR and pinned arm64 runtime; original-key DMG and `.dmg.vaultor.json`. Verify ad-hoc codesign, mount/Finder installation and normal Gatekeeper consent. Never disable security or replace existing Windows assets/tag.

Run compilation/shared regressions and disposable native checks appropriate to the release scope. After native qualification and original-key verification, add only the absent Mac pair from the exact tag with the documented `--publish --add-platform` route. Verify public assets, update ledgers, and explicitly edit to Latest only when the complete-platform gate is met.

## Compatibility and earlier exact-source records

Published Mac0.13.0 contains the accepted spatial desktop UI and host0.11 contracts (protocol3/archive3), without Reviews or full5/partial6. [Its ledger](releases/v0.13.0.md) preserves native mount/codesign/first/relaunch/PDF/tray and signed-asset evidence; [0.7.1](releases/v0.7.1.md) preserves earlier complete-platform evidence. A Windows client update cannot update the Mac host. Never open newer workspace databases or archives in an older host as rollback; preserve stopped-host private recovery data.

Earlier missing-platform records remain in their versioned release ledgers, including [0.8](releases/v0.8.0.md), [0.9](releases/v0.9.0.md), [0.10](releases/v0.10.0.md), [0.11](releases/v0.11.0.md), [0.12](releases/v0.12.0.md), [0.14](releases/v0.14.0.md), [0.15 candidate](releases/v0.15.0.md) and [0.16](releases/v0.16.0.md). They are compatibility/evidence records, not parallel active release queues. Backfilling any absent platform pair needs that exact clean immutable tag, original key and native qualification; a source fix always needs a higher version. The unpublished0.15 candidate is not a release tag to publish as an update. The0.16.1 editor security correction makes affected0.16.0 non-equivalent.

Real two-device acceptance, when arranged, must cover normal CA trust/code approval, workspace grants/revocation/generation, dirty-note conflicts, saved-change reconciliation, host shutdown/reconnect/sleep and source-bound transfers/Reviews. Loopback emulators or separate local hosts do not certify Wi-Fi/mDNS/firewall/OS behavior across actual Mac and Windows devices. Samsung/One UI/TalkBack/tactile/OEM acceptance remains user-owned; no agent phone access.


## 0.19.0 pending qualification

Windows0.19.0 is published from immutable ad10135a6defc11e4b1836f4f4223f05112f885f/v0.19.0 and adds owner-local linked folders; no Mac filesystem-writing support is claimed. Use exact immutable v0.19.0 after Windows publication, preserve version/lock and original signer, and build fresh UI/server/native arm64 runtime/DMG on Apple Silicon. Confirm Linked sources registration is unavailable and remote/portable references grant no filesystem authority. Run native-navigation, native-session, native-collection and owned first/save/PDF/restart checks, themes, mount/codesign and sidecar verification. Only then add the absent original-key DMG/sidecar with --add-platform and verify public pairs/updater before promoting Latest. No Windows evidence substitutes for native Mac checks. Never move the tag or repair code underneath it.

## 0.19.1 pending qualification

Published Windows-only linked admission/read-only preview patch. Use immutable v0.19.1/d7844c67c7632793c672c500cb434aa61c1cd1fe; retain0.19.1 package/lock and original signer. Native Apple Silicon build, mount/codesign, managed Save/PDF/restart/navigation/session checks, unsupported local-write refusal and signed DMG/sidecar public verification are required before adding the absent pair/promoting Latest. No native Mac access or Mac0.19.1 qualification is claimed. Do not move tags or replace Windows assets.

## Published 0.21.0 Windows/Mac release — acceptance status

Native APFS linked-folder engineering is implemented on master from fd66b28, including Windows0.20.0/e795b32914fddc107a9235373e527a1e8988f584. Package/lock are0.21.0. The exact release source is immutable `v0.21.0` / `2fdf2d116ff9e5ad773086e0b7074e614ad9d0d7`. The original-key Windows EXE/sidecar were added from this exact tag on2026-10-27; all four downloaded files verify and GitHub Latest is0.21.0. The user explicitly waived remaining Windows runtime checks and requested publication. Current master contains documentation-only publication updates; the immutable build source remains unchanged.

`native/linked-markdown/src/vaultor/linked` owns shared host/journal/publication/recovery. `platform/windows/vaultor/linked` retains the Windows primitives under the platform-selected `NativeFiles` name; `platform/macos` supplies the APFS Java adapter/ordinary metadata policy and compiled Darwin ABI helper. `desktop/scripts/build-linked-native.mjs` selects exactly one source set and packages the arm64 dylib with hashed bundle contents. Shared React/Tiptap, validation, registry, search, reference organization and Recovery UI are reused. See the [current Mac support contract](../workspace/LINKED-SOURCES.md#macos-filesystem-support), not historical NTFS probe reports, for authority and limitations.

Actual Mac checks:19 native APFS cases; three distinct APFS image carrier/detach/changed-mountpoint phases; desktop96 passed/two platform skips; production UI/server/native compilation; real DMG-installed native picker/rich edit/Command-S/exact disk bytes/restart/protected Recovery; managed Save/PDF/relaunch; original0.18.1 installed-updater signature/backup/manual DMG replacement/0.21.0 confirmation in isolated storage; strict app/helper signing, DMG and original-key sidecar verification. [The ledger](releases/v0.21.0.md) owns commands, artifact hash, initial harness problems, actual evidence and unperformed checks. External APFS hardware, physical unplug, power loss and Windows runtime were unavailable/unperformed.

Windows delivery: production UI/server/native Windows source set/x64 runtime and original-key EXE/sidecar built from the tag. Completed56 native and75 affected desktop/consent/updater cases passed. Packaged workflow and installed0.20.0→0.21.0 update/relaunch were not completed; actual second-volume checks were skipped. These gaps are explicitly disclosed in [the ledger](releases/v0.21.0.md) and public notes. Existing Mac qualification was reused, not repeated. All four public signatures/sizes/checksums verify and original Mac asset IDs/digests remain unchanged.

Future source corrections require a new version and affected native Mac/Windows acceptance. Never modify v0.21.0 or replace its assets. Documentation-only delivery records are committed separately from the immutable release source.

### Restored workspace switch / 0.32.3

For a separately authorized Mac companion, resolve the final Windows tag and record the Windows installer and feed digests. On an installed Mac build, restore a disposable backup, choose Open restored workspace in Activity, open a known note, then return and verify the previous workspace’s protected draft and external Markdown bytes. Check offline What's New. Mac packaging, signing, updater trust and native behavior require separate qualification.

### Editor color controls and Import / 0.32.4

For a separately authorized Mac build, resolve the Windows tag and record its digests. With a disposable managed note, verify keyboard access to text color and highlight palettes in contextual and docked formatting, Escape focus return with no edit, explicit color reuse, and a narrow split after layout settles. Verify that Import opens a menu and choosing an import option opens the picker. Check offline What's New. Native Mac input, packaging, signing and updater trust require separate qualification.

### Window toolbar / 0.32.5

For an authorized Mac companion, resolve the verified Windows v0.32.5 tag and use the native Apple Silicon procedure above. Verify window controls, Activity pointer and keyboard access, Escape focus return, and access to Highlights, Writing, and Note highlights through Application menu at tight widths. Check offline What's New. Mac packaging, signing, updater trust, and runtime behavior require separate qualification.

### Trash Restore and Library Search options / 0.32.6

For an authorized Mac companion, resolve the final Windows v0.32.6 tag. With disposable notes, verify keyboard focus after restoring a Trash row and the last row, then check the Search options dropdown cue, opening, and Escape focus at normal and compact widths. Verify offline What’s New. Native Mac input, packaging, signing, and updater trust need separate qualification.

### Library menus / 0.32.7

For an authorized Mac companion, resolve the final Windows v0.32.7 tag. In a disposable Library, verify the compact type chooser cue and focus return on Escape, then open a managed file from both row menus. Verify Open file and Open external copy are distinct, and check offline What’s New. Mac input, packaging, signing, and updater trust require separate qualification.

### Windows update recovery / 0.32.8

For an authorized Mac companion, resolve the final Windows v0.32.8 tag and follow the Apple Silicon procedure above. Confirm that the Windows updater and installer fallback remain unavailable on macOS. Check offline What’s New, saved notes, drafts and linked originals in a disposable profile. Mac packaging, signing and updater trust require separate qualification.

### Windows updater controls / 0.32.9

For a separately authorized Mac companion, resolve the final Windows v0.32.9 tag and follow the Apple Silicon procedure above. Verify the Windows download controls and installer fallback stay hidden on macOS. The Windows updater trust applies only to Windows.

### Synced Library / 0.33.0

Use the exact Windows 0.33.0 tag as the source reference after publication. The
native GitHub authorization and credential storage in this release target
Windows. Keep the feature out of a Mac installer until native
credential storage and grant validation are added and qualified there. Confirm
Help reflects the platform availability and preserve the existing Mac signing
and updater path.

## Windows 0.33.5 reconnect

The shared desktop Library places Reconnect account beside cached files and returns keyboard focus to the same note when the editor closes. Mac qualification should exercise reconnect, queued edits and explicit Sync using its existing native setup and signing lane. The Windows hosted result is platform-specific.
