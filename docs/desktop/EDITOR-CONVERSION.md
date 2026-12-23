# Windows editor conversion

The feature branch starts at the exact published Windows 0.30.0 source, `1743d0d2b52aa923983c531bfa05961fbd13575a`. This milestone changes existing managed-note selections. W7 and W8 remain parked.

| Acceptance | Scope |
| --- | --- |
| Existing prose to numbered, bulleted or checklist items | Explicit breaks and paragraph boundaries make one item per non-empty selected line. Visual wrapping does not make an item. Leading and trailing unselected prose stay in their original block types. Supported inline marks and resource links are copied as nodes. |
| Existing lists | A change of type applies to touched items in the common list. Untouched items keep their list and numbering. Affected items keep multiline contents and nested lists. Converting to paragraphs lifts the selected items' blocks. Confirm before losing checked state or a custom start. |
| Block and line changes | Heading and Quote explicitly apply to whole eligible prose blocks. The installed schema has no callout node. Split uses explicit breaks in one text block. Join crosses sibling prose with the same block style. Selections spanning separate containers or unrelated block types refuse unsafe conversions. |
| Menus and persistence | The docked and selection toolbars and editor context menu use the same planner. Shift+F10 opens the menu and Escape restores editor focus. The conversion preserves editable selection and uses one shared Undo step. Locked, composing and stale selections cannot apply a conversion. Rich conversion is scoped to managed notes in this milestone. |
| Native verification | Disposable hosted Windows must open the packaged editor, exercise toolbar and context selection, preserve marks and surroundings, verify Undo/Redo and visual wraps, and compare the saved note after restarting. Physical input and assistive technology are separate. |

## Local checkpoint evidence

The original numbered-list toolbar action failed with an existing hard-break selection. It left both selected lines in one list item and included the surrounding text. The same renderer regression passes with the shared conversion. Tests cover partial selections, literal line endings, paragraph boundaries, marked spans, nested and multiline items, checked-state and custom-number confirmation, stale confirmation, keyboard dismissal, Undo/Redo and remount from saved JSON. The installed probe was also replayed through the real editor in Linux Chromium with mocked persistence, including a pointer menu and a measurable visual wrap.

## Second-stage scope and acceptance

- **Code conversion.** Selected sibling prose becomes code with deliberate spaces, tabs, and explicit line breaks intact. A warning covers formatting, link and highlight loss. Embedded non-text objects are refused. Undo restores exact rich content.
- **Text to table.** Preview selected top-level CSV/TSV text. Choose automatic detection, comma, tab or semicolon. Headers are opt-in and padding uneven rows requires confirmation. Quoted delimiters and multiline fields are preserved. The preview is bounded and stale reviews cannot write into a changed selection.
- **Table to TSV.** Explicitly replaces the whole top-level table, including filtered-out rows. Quoted values preserve tabs, quotes and newlines. Merged cells and non-text objects must be removed or split first. Confirm the loss of cell styling, structure and table-source links. Original source files stay intact.
- **Transform text.** Case conversion preserves text marks and remaps selection when characters expand. Trim removes horizontal whitespace at the selected edges. Remove formatting clears styling while preserving links and saved highlight marks. Scope is contiguous eligible prose in managed notes.
- **Regression gate.** Use the installed toolbar and right-click separately on a partly selected rich paragraph with an explicit break and two identical non-BMP highlights sharing one ID. Each conversion must Undo in one step. Saved content after restart must keep marks and select the exact second occurrence from Highlights.
- **Release.** Review the complete slice and update versioned What's New. Qualify the exact production-signed Windows installer, preservation and stock same-key update before stable publication.

## Verified Windows checkpoint

At `c449dec9f22e82a7ac060254093e66dca11516a3`, 260 renderer tests across 34 files passed, as did TypeScript, Help, harness syntax and Actions validation. The full fixture replay also passed in Chromium with mocked persistence. A boundary-only Join regression first failed with the action disabled. The fixed command inserts a separating space when needed and keeps both outside marks. A separate regression exposed focus returning to the toolbar after a checked-state confirmation. The fixed dialog releases its focus trap before returning focus to the editor and applying the selection edit.

[Windows job 151024464650](https://github.com/VaibhavPandit-09/vaultor-kb/actions/runs/49096424283/job/151024464650) passed at the exact pushed source above. The workflow built disposable source `e5d153e0e11e8de4aaff79495cb5b05ae84af56d` and installer SHA-256 `72ffa591f5d839bc974f19f6209b1dcaf5198d9fce5084292f3340555dac7d75`. The job matched the installed image, disposable pin, detached signature and version. It exercised the visible Convert to button and a pointer context menu, existing hard-break lines, one visibly wrapped item, preserved marks and surrounding prose, one Undo/Redo, autosave and exact JSON after restart, joining a selected boundary, and editor focus after a checked-state confirmation. Offline What's New, cold readback, reinstall preservation and ordinary uninstall preservation also passed. Two earlier disposable builds were superseded before they reached the installed checks as the boundary and confirmation regressions were corrected.

This is hosted Windows WebView2 evidence with synthetic workspaces and DevTools input. Physical input and assistive technology, production signing and the stock updater remain open. Stable 0.30.0 is unchanged.

## Verified second-stage Windows checkpoint

The product commit is `1e7833cb1212561280e8da42043d4a83d3c55217`. Desktop TypeScript and Help passed. The exact product and initial fixture checkpoint `5e8c6196d7232ca4d05731c48eebf797f4680734` passed 279 renderer tests across 36 files on a sequential rerun. Seven interaction cases had failed or timed out in the earlier broad pass, then passed when rerun separately as well. The full conversion probe also passed through the Chromium renderer with simulated persistence and revisioned Highlights resolution.

The [first second-stage Windows job](https://github.com/VaibhavPandit-09/vaultor-kb/actions/runs/49099717642/job/151034807671) verified the installer signature and stopped at the narrow-editor Checklist pointer action, before the rich Highlights scenario began. The corrected fixture chooses an on-screen point that hits the selected text after toolbar placement, then checks that the editor's pointer menu actually opens. It keeps the same conversion and state assertions. Product code is unchanged.

The [corrected Windows job](https://github.com/VaibhavPandit-09/vaultor-kb/actions/runs/49102121014/job/151042423477) passed from `49120068389ea99afac55922866949883e441093`, disposable build source `ab70a1f6d4111ff5350400070e2447f193de8b95`. Installer SHA-256 was `f9616c39235f1b40963584d06759c2f5693c8414df811346b91c73299603fa27`. Windows verified the installed image, disposable pin, detached signature and version. The package converted the partly selected highlighted paragraph through the toolbar and pointer menu separately, checked one Undo per action, preserved the exact saved marks after restart, and selected the second occurrence of identical non-BMP text sharing a highlight ID. Marked Unicode case conversion, code whitespace and confirmation, explicit table preview and padding, quoted whole-table TSV and one Undo also passed. Offline What's New, cold readback, reinstall and ordinary uninstall preservation passed again.

The installed job used DevTools input and synthetic Windows workspaces. Physical input and assistive technology remain unverified. Stable 0.30.0 is unchanged. Production signing and the stock updater are future release checks.

## Stable Windows 0.31.0 qualification

[Windows 0.31.0](https://github.com/VaibhavPandit-09/vaultor-kb/releases/tag/v0.31.0) is the stable release from `3faf9e396a1454c77596fe249c3db8c3a6214aba`. Its [canonical changelog](releases/v0.31.0.md), bundled What's New, and GitHub release body share SHA-256 `28d1058be7f7dc7c1f2e2866d22f244fccdbf8ae2507f6aaa2751b42439dc743`. The release checkpoint passed 24 focused renderer tests and the Help catalogue check. The [Mac handoff](MAC-HANDOFF.md#managed-note-conversion--0310) records the separate qualification required for a companion build.

| Gate | Evidence |
| --- | --- |
| Exact production-signed installer | [Windows job 151049824788](https://github.com/VaibhavPandit-09/vaultor-kb/actions/runs/49104477911/job/151049824788) verified the signed version, detached signature, installed executable and embedded updater pin. The partial highlighted selection converted via toolbar and context menu, with one Undo each. Saved marks survived restart and the exact second shared-ID UTF-16 occurrence opened. Code whitespace, Unicode case, table preview and padding, quoted TSV, offline What's New, cold readback, reinstall and ordinary uninstall preservation passed. |
| Stock 0.30.0, staged feed | [Windows job 151055898087](https://github.com/VaibhavPandit-09/vaultor-kb/actions/runs/49106397080/job/151055898087) refused changed installer bytes and then upgraded through stock Settings to the exact signed image. The pre-install notes matched. The app relaunched with the saved note, protected draft, settings, linked original and backup bytes intact. |
| Feed and public upgrade | [Attachment job 151056278882](https://github.com/VaibhavPandit-09/vaultor-kb/actions/runs/49106516590/job/151056278882) attached the exact staged feed bytes. [Windows job 151056552491](https://github.com/VaibhavPandit-09/vaultor-kb/actions/runs/49106600218/job/151056552491) fetched all five public assets and checked their digests and lengths, matched the feed signature to the detached signature, and repeated the stock in-app upgrade and preservation checks over the ordinary public route. |

| Public file | Bytes | SHA-256 |
| --- | ---: | --- |
| Vaultor-Next-0.31.0-windows-x64-setup.exe | 22150623 | `a33055644480a44715b6bf388aaa26fdc4fe10344dcb7855fd0474d6d0fde944` |
| Vaultor-Next-0.31.0-windows-x64-setup.exe.sig | 444 | `7af1504c39bd25cf256bd37975261ea32193d0574c02fdcd259cad03d8fd58b1` |
| vaultor-next-windows-update.json | 636 | `0469103cc29b125fe812e044e2477658ac8816afd515c61186df480f5a11217f` |

Conversions apply to managed notes. Callouts are unavailable. Hosted WebView2 checks used disposable data and DevTools input. Physical keyboard, pointer and IME, assistive technology, display motion and macOS remain unqualified. The 0.30.0 tag, signed installer and feed were preserved.

## Paragraphs round trip

The shared Convert to menu offers Paragraphs for list items, headings and selected prose blocks inside a quote. Unselected quoted blocks stay quoted. Converted blocks keep their inline marks and explicit line breaks. The editor retains the exact character range and direction for heading and quote changes, and one Undo restores the original structure.
