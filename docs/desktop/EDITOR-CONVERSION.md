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

## Next acceptance stages

- **Code conversion.** Inspect supported schema targets, language and line handling. Warn before losing marks, links, structure or check state. Check cancel, exact selection, Undo and persisted code text.
- **CSV/TSV to table.** Preview a selected fragment with explicit or detected delimiter, optional headers and a visible policy for uneven rows. Cover quoted delimiters and line endings. Confirm only the selected fragment is replaced.
- **Table to TSV.** Preview selected cells or the explicit table scope, with header handling and escaped tab/newline rules. Test merged-cell refusal or a documented loss warning, exact output, Undo and reopen.
- **Transform text.** Keep case changes, trim and clear formatting separate from structural conversions. Preserve outside content, marks where applicable, Unicode behavior, selection and Undo.
- **Release.** Review the complete slice and update Help and versioned What's New. Qualify the exact signed Windows installer, preservation and stock same-key update before stable publication.

## Verified Windows checkpoint

At `c449dec9f22e82a7ac060254093e66dca11516a3`, 260 renderer tests across 34 files passed, as did TypeScript, Help, harness syntax and Actions validation. The full fixture replay also passed in Chromium with mocked persistence. A boundary-only Join regression first failed with the action disabled. The fixed command inserts a separating space when needed and keeps both outside marks. A separate regression exposed focus returning to the toolbar after a checked-state confirmation. The fixed dialog releases its focus trap before returning focus to the editor and applying the selection edit.

[Windows job 151024464650](https://github.com/VaibhavPandit-09/vaultor-kb/actions/runs/49096424283/job/151024464650) passed at the exact pushed source above. The workflow built disposable source `e5d153e0e11e8de4aaff79495cb5b05ae84af56d` and installer SHA-256 `72ffa591f5d839bc974f19f6209b1dcaf5198d9fce5084292f3340555dac7d75`. The job matched the installed image, disposable pin, detached signature and version. It exercised the visible Convert to button and a pointer context menu, existing hard-break lines, one visibly wrapped item, preserved marks and surrounding prose, one Undo/Redo, autosave and exact JSON after restart, joining a selected boundary, and editor focus after a checked-state confirmation. Offline What's New, cold readback, reinstall preservation and ordinary uninstall preservation also passed. Two earlier disposable builds were superseded before they reached the installed checks as the boundary and confirmation regressions were corrected.

This is hosted Windows WebView2 evidence with synthetic workspaces and DevTools input. Physical input and assistive technology, production signing and the stock updater remain open. Stable 0.30.0 is unchanged.
