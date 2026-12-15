# Synced Library live qualification handoff

Windows source: [103bfad866f4888e88b9e877354df30d5e528f39](https://github.com/VaibhavPandit-09/vaultor-kb/commit/103bfad866f4888e88b9e877354df30d5e528f39). Pin the matching Android source separately before a joint run.

| Windows compile-time pin | Required value |
|---|---|
| `VAULTOR_SYNC_GITHUB_CLIENT_ID` | Public GitHub App OAuth client ID |
| `VAULTOR_SYNC_GITHUB_ACCOUNT_ID` | Numeric ID of the authorizing GitHub user |
| `VAULTOR_SYNC_GITHUB_APP_ID` | Numeric App ID |
| `VAULTOR_SYNC_GITHUB_INSTALLATION_ID` | Numeric installation ID for the selected repository |
| `VAULTOR_SYNC_GITHUB_REPOSITORY_ID` | Numeric repository ID used in the device token exchange |
| `VAULTOR_SYNC_GITHUB_REPOSITORY_NODE_ID` | Immutable GraphQL repository node ID |

Use a dedicated GitHub App with device flow, expiring user tokens, Contents read/write and Metadata read, installed on exactly one initialized private test repository. Use a native-only deployment configuration with all six verified identifiers and no App secret, private key or PAT. Confirm the configured user authorizes on both devices and the repository grants that user write access. Missing pins keep the feature hidden. The unsigned mock runs carry no real deployment pins. [GitHub device authorization](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-a-user-access-token-for-a-github-app#using-the-device-flow-to-generate-a-user-access-token)

**Before involving the owner.** An operator can prepare the fixture, exact-source builds, and run script offline. With separate authorization and the relevant GitHub access, an operator can seed a disposable repository, record the IDs, and manage an App registration they are permitted to administer. A repository admin can install a repository-scoped App where organization policy permits. A delegated App manager can configure the App registration. Installation on an owner's personal account requires its account holder, and each test user completes their own device approval. [App manager permissions](https://docs.github.com/en/organizations/managing-programmatic-access-to-your-organization/adding-and-removing-github-app-managers-in-your-organization) · [Installation permissions](https://docs.github.com/en/apps/using-github-apps/installing-a-github-app-from-a-third-party#requirements-to-install-a-github-app)

**Live gate.** Verify the real grant, refresh and revocation. On the same exact branch, save offline on Windows and Android separately, restart, reopen, and write in both directions with explicit Sync. Verify nested Markdown and sibling bytes against Git object IDs, compare both conflict copies after independent remote edits, and interrupt a real accepted reply before restart and retry. Record exact builds, repository and branch identities, and Git heads. Keep credentials and device codes out of evidence. See the [shared acceptance plan](../../architecture/SYNCED-LIBRARY.md#live-windows-and-android-acceptance).
