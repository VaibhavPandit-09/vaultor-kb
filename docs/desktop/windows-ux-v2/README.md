# Windows workspace and editor UX v2

## Source and ownership

The feature branch is `codex/vaultor-windows-ux-v2`, based on the released Windows source `dc7e8ed8001abdf3a3099a0d1d22eaab1b1c7b85`. The 0.29.4 installer SHA-256 is `5a9ab5d10660fee74bace90e83eb853740ff373f330d6f41c14b49b64c8e7f1f`. The release orchestration branch was `9578e49713e8ccff5a1c06bc70eebfbfadae0f83`. Its merge base with the tag is `38b81e5fee668e707f2dc9dfef524b67410724f3`. Neither tip contains the other. The branch inherits shipped app behavior from the tag. Any release orchestration is integrated separately under the Windows release process.

The prior frontend was `d95929008d392cf5c83442238df1c23f1a38c448`. The WH-BE-004 handoff is `3f7776a9cb005cea9cac5dc99ee2e40cd0516878`, backed by `785b924faf35a1adc8599ee0e1d874867b1fce29`. Antigravity owns Android and shared Rust and host changes. Use the confirmed coordination scope until a pinned Android handoff is available. Standalone Android hosting, offline connected edits, explicit linked-source grants and Android-only fresh-start consent have their own qualification. W0–W6 do not require those APIs.

## W0 surface inventory

| ID | Released surface and component | Observed ownership and design question |
| --- | --- | --- |
| W0-A | `NextApp`, `DesktopToolbar`, `CompanionNavigator`, `NavigatorFrame` | App chrome owns Library navigation, open-note switching and settings. Workspace history and active pane remain owned by pane navigation. Add a labeled note tool alongside app navigation without duplicating Library sections. |
| W0-B | `WorkspacePaneLayout`, `WorkspacePaneDividers`, `JourneyViewport` | The existing measured layout owns pane capacity, mounted slots, reading anchors and dividers. Inspector docking must yield to these thresholds. |
| W0-C | `NextEditor`, `EditorControls`, `editorColors` | A selection toolbar and Note formatting disclosure expose color and review operations. Font and mark color reuse already maintain separate last-color identities. Preserve selection and Undo; W4 reconciles duplicate controls. |
| W0-D | `LiveWriting`, `WritingReview`, `WritingSettings` | Live findings and full review open centered surfaces. The mode gates manual review. The shared queue and revision/IME guards already exist. Move ongoing review into the workspace first; W2 revisits ownership, mode, correction UI and continuation. |
| W0-E | `HighlightsBrowser`, `highlights.rs` | Paging, exact occurrence identity and dirty refusal already exist. The modal owns filter state and closes on successful jump. Saved indexes and the editor selection remain distinct. |
| W0-F | `LibraryList`, `LibraryPopover`, `AppModal`, `DesktopSettings` | Group primary actions visibly, reserve popovers for simple choices and modals for genuine decisions. Preserve import, recovery and confirmation semantics. |
| W0-G | `next.css`, theme controller and Escape manager | Use existing surface, border, density, text and motion tokens. One scroll area per surface, visible keyboard focus, no new global composition or selection listeners. |

## W1 interaction specification

The workspace owns whether the inspector was requested, its active pane and focus restoration. The editor owns the document, selection, history and writing client. A portal mounts the existing review content inside one contextual shell, while editor views retain their positions and keys. Open from the workspace toolbar, the associated command, or the existing review action. The first view keeps shipped managed-note eligibility; W2 adds independent manual access. Opening alone requests no review. Switching eligible notes retains the shell and retires the old review. No worker remains owned by a closed inspector. An ineligible note or Focus mode suspends the view.

The right panel takes a bounded width when the existing number of visible editors fits. When docking would hide an editor, the same surface becomes a bounded nonmodal drawer. W1 remembers width locally. There is one view until another is real, so no unused tabs or stored view keys. Escape dismisses the inspector from within it, after higher-priority popovers, and restores the opening control or appropriate editor. Width settles independently of document editing and reduced motion removes the entrance transition.

## Milestone ledger

| ID | Exit evidence |
| --- | --- |
| W0 | Exact release installer and refs; audit above; installed WebView2 screenshot captures and limits below. |
| W1 | Closed by default; contextual toolbar, keyboard and existing command entry points; dock/drawer across one to three panes; resize, close, focus, navigation, no remount, draft or Undo loss. |
| W2 | Independent live preference, on-demand review even when live is Off, precise corrections and recheck; native composition, worker ownership, no stale apply. |
| W3 | Persistent Highlights browse and resource-scoped inspector; exact occurrences, saved/dirty behavior, paging, color and state retention. |
| W4 | Optional docked format toolbar with shared actions and accessible palettes; selection and serialized marks unchanged. |
| W5 | Cross-surface visual and interaction review with before/after evidence. |
| W6 | Exact signed candidate, stock/public updater, native WebView2 and disposable preservation; separate physical acceptance record. |
| W7 | Pinned host/catalog/grants and Android-hosted editing interoperability handoffs. |
| W8 | Pinned linked-source grants and exact external-byte/conflict qualification. |

## Backend evidence

W1 requires no Rust changes. The Highlight list already accepts a resource scope and the existing resolution contract has revision-scoped occurrence IDs. W3 can start with those; any proposed grouping or facets should be measured against paging first. The Desktop preferences contract accepts the current writing mode and a bounded shortcut map. W2 must verify its mapping, arbitration and shared semantics against the pinned contract before requesting changes.

## Baseline screenshots

The feature branch has a read-only hosted Windows capture workflow using the exact public installer. It records WebView pixels and geometry from synthetic data. Emulated device scale factors characterize the WebView only. Physical monitor DPI, refresh, keyboard feel and screen-reader behavior are separate acceptance work.

[W0 baseline Windows job](https://github.com/VaibhavPandit-09/vaultor-kb/actions/runs/49015960716/job/150766023205) passed at test source `7b440e8`. The [ten screenshots and geometry](https://github.com/VaibhavPandit-09/vaultor-kb/actions/runs/49015960716/artifacts/16634517218) have archive SHA-256 `9d9a4e65726187d80999232499ca805213bf649d1fea315bf3be8902b38061ec`. Review of the captures confirmed that Note formatting occupies a separate floating surface, manual review darkens the workspace and captures focus, and Highlights takes focus in its own centered dialog. The Library Import and More captures have distinct menu footprints. The 1540-pixel wide OLED capture showed two visible editors. The 780-pixel narrow OLED capture kept the active editor visible while retaining the split in Open Notes. Light, Dark and OLED and 1x, 1.25x and 1.5x WebView scaling were captured. A third installed pane, physical DPI/input, screen readers and performance limits remain open.

The Android v2 companion was reviewed. Its host and editor portability proposals remain design input until the numbered code handoffs arrive. Shared preference semantics, document fixtures and exact target locators can be coordinated without a common platform UI.

## W1 checkpoint

TypeScript, 101 renderer tests across the inspector, editor, live and manual writing, and app interactions, and 17 Help tests passed locally. The renderer exercises one-to-three-pane placement logic, the toolbar and keyboard entry, resizing, Escape and focus return, active-note changes, preservation of mounted editor identity, unchanged selection, and Undo. These tests exercise the app and editor code with disposable renderer fixtures. The allowlisted feature-branch fixture job uses a disposable updater signer and exercises the installed Windows entry point independently. The installer does not carry a new release version.

[Android handoff AN-BE-001](https://github.com/VaibhavPandit-09/vaultor-kb/blob/c361e5292e00fcbd370422c2340245dccb57d2ac/docs/handoffs/vaultor-android-next/001-baseline-adr-and-portability.md) is available and requests no Windows frontend change. Its pinned corpus passed two local renderer probes on both 0.29.4 and W1. The managed editor preserved the listed block types and highlight IDs, added its normal empty paragraph after the final divider without reporting a write on open, and refused editing the unknown-node note without reporting a write. This checks editor opening and identity, not Android or the complete export round trip.

A focused Chromium CDP proof opened the actual inspector component with the workspace layout. It verified keyboard and pointer width changes, Escape, focus, reduced motion, saved width, and one- and three-pane dock/drawer placement without replacing the first mounted editor. It also reproduced a CDP fixture issue: a synthetic mouse move must carry the pressed mouse button for Chromium to route it to the captured pointer. The Windows fixture sends that explicit button.


### Installed Windows evidence

[Disposable Windows job 150778136805](https://github.com/VaibhavPandit-09/vaultor-kb/actions/runs/49019708192/job/150778136805) passed from pushed source `64efa6b6e810740e9c626646a45ce6a8628664db`. The installer SHA-256 was `13029b07eb9c30fb638064aa759d62d517aee1c3167be4931cf9abf446404d94`. The runner installed the exact package and matched its installed executable, embedded disposable pin, detached signature and signed version. It opened Writing through the toolbar and Note formatting, kept the worker stopped before a requested check, exercised dock and drawer placement, keyboard and pointer resizing, reduced motion, Escape and focus return, and retained the same mounted editor. Manual and live writing, WebView2 composition fencing, Undo, worker exit, offline notes, cold readback and ordinary reinstall/uninstall preservation passed. The two preceding disposable attempts exposed fixture issues with DevTools object serialization and pressed-button metadata; the latter run was cancelled after Chromium reproduced the fixture issue. Product source did not change across those fixture corrections.

The installed layout test covered one editor. Two-pane navigation and editor retention were exercised in the renderer, and the three-pane dock/drawer was exercised in Chromium. Physical Windows input, DPI, refresh, screen reader use and a long performance soak remain open. W2 can start by separating manual review availability from live opt-in with the verified existing mode values. W3 can start with the implemented resource-scoped Highlights list and WH-BE-004 occurrence resolution.

## W2 writing interaction checkpoint

Manual Writing review is available for eligible managed notes while live feedback is Off. The initial `off` and historical `reviewOnly` values are both live Off. Active Essential, Spelling only and Enhanced modes remain opted in. The UI keeps the existing mode schema and dictionaries. Enabling live feedback from Off starts with Essential.

Click a verified underline or press Alt+Enter at its caret location to open an anchored correction. The panel presents multiple findings when their ranges overlap, uses the existing exact UTF-16 and snapshot guards, closes for stale results, and leaves the underlying editor mounted. Review stays in the inspector and refreshes the same checked section after an applied correction. Category and note context stay in the panel, and Previous/Next or a finding button brings the matching paragraph into view without moving the caret. Live analysis pauses while manual review is open. No changes to the Rust, IPC, portable note or worker contracts were needed.

TypeScript and 106 renderer tests across inspector layout, live writing, review, settings, editor and app interactions passed at `2d108aa1fe396e020193b7e7ab1cb2f3dd4bbdfa`. The complete Next renderer group (`npm test -- src/next`) also passed all 216 tests across 31 files at `87885d7f6bbd69ca7adb9049e78cb7ef164d0221`. All 17 Help tests and Help catalogue validation passed. A local Chromium DevTools check with disposable mocked writing responses exercised a pointer click on a rendered underline, nonmodal correction, editor focus return, one Undo, and composition while findings were visible. A second probe checked overlapping findings and stale correction dismissal when composition started. The disposable packaged Windows check runs from this feature branch with a disposable signer and synthetic data. It covers manual use with live feedback Off, inspector layout, the automatic refresh, live opt-in, WebView2 composition, an actual DevTools pointer click on the underline, editing and Undo, worker exit, and preservation checks. Physical IME, display timing, screen readers, a long resource soak and exact production release qualification remain separate. Editor-span emphasis and direct dictionary/ignore actions inside the small inline panel remain future refinements. Existing dictionary settings and manual Ignore remain available.

[First installed W2 check](https://github.com/VaibhavPandit-09/vaultor-kb/actions/runs/49041449555/job/150848583188) verified the disposable installer signature and ran from pushed source `021750497e3b23c4f9565e68fcd84125bde45afe`. Installer SHA-256 was `806fcc1cae88a26f619253a8249f1a34267e619d658642060e384157dfca4245`. Manual review with live Off, automatic refresh, inspector dock/drawer, focus and editor retention, offline review, scoped dictionaries, exact Undo and worker exit across three cycles passed. Live opt-in produced an underline, then the worker exited on idle and stayed off during DevTools composition. The fixture stopped before clicking the correction: it previously accepted any spelling underline as readiness, then immediately required the exact `teh` anchor. It now waits for that exact hit-testable underline outside composition. The correction, active opt-out and remaining exact installer preservation assertions from this run are unverified.

[Corrected installed W2 check](https://github.com/VaibhavPandit-09/vaultor-kb/actions/runs/49043953137/job/150856695821) passed from pushed source `87885d7f6bbd69ca7adb9049e78cb7ef164d0221`. The workflow generated disposable build source `d18673cd2bfb772d36077a58b635c85e42b67830` with the disposable signer. Installer SHA-256 was `34439254fd512fdf618b6786070cd4c7f630da8112069941a1bda064777c4bd3`. It matched the installed executable, embedded pin, detached signature and signed version. Offline What's New, cold readback, reinstall preservation and ordinary uninstall preservation passed.

The installed app opened the Writing inspector with live feedback Off and no worker. Manual paragraph and note checks, both dictionary scopes, note ignores, automatic refresh and three repeated review cycles passed. The worker exited each time. The measured private memory of the active worker was about 219–221 MiB, flat within each of the three short cycles. Live opt-in produced scoped findings after typing and released the worker on idle. WebView2 DevTools composition hid old underlines, committed Japanese text and produced a new exact spelling target. A pointer click on that target opened the anchored nonmodal panel, applied the correction, restored editor focus and let one Undo restore the original text. Switching live feedback Off stopped the active worker and cleared the findings. A separate local Chromium check with mocked Harper responses verified the exact-target wait and click across composition. Physical input, display timing, accessibility hardware, longer resource checks and production installer/updater qualification remain open.
