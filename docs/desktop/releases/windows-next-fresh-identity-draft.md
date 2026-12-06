# Vaultor Next for Windows x64 — release notes draft

Internal review copy. Windows candidate version: **0.29.0**. The owner-approved Tauri public signer fingerprint is `60b70f1541031ea17bd4cff6dbdceb810b59aea226207b2f3eda369e41beac0b`. Record the exact candidate commit and installer digest in the private acceptance record before qualification. This baseline includes the filtered Library Rename fix and the installed fixture changes reviewed at `20bfda1550c938ec8e35527592b10e4a83e84a0a`. The historical [0.28.0 release notes](v0.28.0.md) cover the earlier Electron-to-Tauri transition.

## Release text

**A manual clean reinstall is required once.** This is the first Windows installer using the new Vaultor Next update signing key. Your current app cannot install it through its built-in updater. Before reinstalling, quit Vaultor and keep independent copies of your workspace or exports and any linked originals outside the app's managed storage. Keep your old profile and backups. Use the verified Windows x64 installer and the clean-install instructions that accompany this release. Keep the previous installer and backups until you have opened the new app and verified your workspace.

- **Linked Markdown.** When you save a linked note, Vaultor writes the draft it acknowledged for that Save. A newer protected draft can still be recovered after restarting and saved explicitly.
- **Backup restore.** Restoring as a new workspace requires an unused folder. Restored linked references stay inactive, and restoring a copy preserves the original workspace, its protected draft and the external file.
- **Editing and navigation.** Library search and pane arrangement preserve the identity of open editors. Escape returns focus to the editor when dismissing the side preview or PDF Find in the relevant editor flows.
- **Update notes.** For subsequent updates, Settings shows the offered version's release notes as plain text before you choose to install. GitHub Releases carries the same notes. Use its history to read earlier entries when skipping versions or when notes for the offered version are missing.

## Before publication

Replace the draft identity with the approved version and exact source, and add the tested end-user installation link. Review Help against the final build and use the same versioned release body on GitHub and in the updater. Confirm profile and backup handling on the exact candidate before finalizing the install instructions.

The [installed Windows fixture job](https://github.com/VaibhavPandit-09/vaultor-kb/actions/runs/47694928883/job/146225731066) passed with a disposable signer and loopback feed. It covered archive restore and return to the original draft, exact linked Save bytes across restart, missing feed and signature refusals, notes and fallback, and trusted update/restart with data preservation. Production signing, private candidate handoff and exact-asset acceptance remain open. Interactive Windows keyboard and pointer behavior and native motion or refresh-rate acceptance still need an interactive Windows desktop. Production update acceptance includes the old install refusing the fresh signer and direct, skipped-version and missing-notes checks from the new install.
