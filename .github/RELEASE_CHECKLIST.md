# Release discovery for agents

Read [the agent-owned release process](../docs/desktop/RELEASE-PROCESS.md) before preparing an installed-app change. [Installation and updates](../docs/desktop/INSTALLATION-AND-UPDATES.md) is the user procedure.

- Exact-source user Help AND developer documentation reconciled against the preceding relevant platform release; catalogue, availability, What’s New, links and bundled hashes verified and recorded under [the documentation gate](../docs/development/HELP-DOCUMENTATION.md). No materially misleading/missing Help.
- Version and lockfile agree; UI and bundled server rebuilt from the intended release commit.
- Original release key preserved; only public trust and signed artifact metadata published.
- Focused checks/native platform results recorded honestly, with disposable storage.
- Source commit pushed and immutable version tag matches it.
- Draft assets verified by `npm --prefix desktop run publish:release`; no overwrites.
- Both Windows x64 and Mac arm64 pairs ready for a complete release; partial platforms explicitly labeled.
- Windows Next candidate source and version match independently approved values in the offline source preflight. The stage record, manifest version and exact installer SHA-256 agree with the installed-asset qualification receipt.
- Run the offline Windows Next candidate verifier against the approved signer fingerprint and installer hash. Use the receipt to confirm equality at the approved private handoff before exact-installer qualification.
- Read the actual GitHub release body against the approved version and exact source delta. For a fresh updater identity, confirm the plain-English manual clean reinstall notice, installation steps, and directions for preserving profiles, linked originals and independent backups.
- Windows Next shows the target version’s plain-English GitHub release body before installation. Check exact-asset direct and skipped-version offers, missing-note fallback, required-action notices in GitHub history, and separate installer signature enforcement.
- Published release notes and URL provided to the user; current guides and release ledgers reflect actual results.

No CI auto-publishing or paid signing is configured. Built-in GitHub discovery permits bounded credential-free asset redirects and verifies original-key platform pairs; custom feeds reject redirects. Installed Windows uses Update and restart; manual pair import is Advanced. Missing native access/signing identity is a blocker, never a reason to fabricate artifacts or bypass verification.
