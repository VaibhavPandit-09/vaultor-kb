# Synced Library stable delivery gates

Windows product checkpoint: `ffac0bf8992fb7089aacf13d7a2d34bcf4f7fb8d`. The isolated folder/search workflow uses only a synthetic GitHub response boundary and an unsigned disposable installer. It verifies selection, scoped Pull, local search and Save after disconnect, restart, root-cache isolation, explicit one-file Sync, and preservation of the sibling file and the other branch. It does not create or approve GitHub grants. The earlier installed conflict and interrupted-write proofs remain separate evidence. [Windows conflict and replay](https://github.com/VaibhavPandit-09/vaultor-kb/actions/runs/49553215636/job/152572778276)

The installed Windows fixture passed at QA checkout `11018f0f003d68db5ba148f99f1994f8c469fac7`. The unsigned installer SHA-256 was `a335b1b10c2968533f5012cdd0a1bd096ea5b023cc553abe8b6746cbd1b40292`. Hosted WebView2 exercised the visible Library setup, a simulated grant, folder Pull, offline body search and Save, normal Quit and restart, root outbox isolation, no write on reconnect or Pull, one explicit Sync, and unchanged sibling and control branch. [Installed Windows job](https://github.com/VaibhavPandit-09/vaultor-kb/actions/runs/49845617990/job/153590674550)

The first installed [repository-picker job](https://github.com/VaibhavPandit-09/vaultor-kb/actions/runs/49852668644/job/153615936462)
built source `5025cadb52b3a8b2f4e84ce5423ae9ce79b25694` and reached repository
and branch selection. It timed out on the first folder state. The scoped test
path plus SQLite's journal suffix can exceed the Windows legacy path limit.
Controlled native-module coverage passed the same folder operation on Linux.
The Windows cache now uses extended-length paths without changing the cache
layout. The [targeted installed retry](https://github.com/VaibhavPandit-09/vaultor-kb/actions/runs/49857153890/job/153631838856)
passed on source `3a6e36dad75f01284756797b50f556b90c6348ec` with an unsigned
installer SHA-256 of
`45ff581939a121d09114c05bbf8f3625c827dccdb00d94a298fd4de42892fe7b`.
It exercised a 280-character cache path, refused forged and stale repository
choices and revoked writes, recovered the queued draft after restart, and
confirmed one explicit scoped write after reconnect. Pull, reconnect, the
sibling note and the other branch stayed unchanged. This was installed
Windows with controlled GitHub replies and hosted WebView2 input.


## Android handoff

Android release-mode package inspection and the synthetic conflict and restart workflow already passed on the isolated Android development line. Use the [shared folder API and invariants](../../architecture/SYNCED-LIBRARY.md#selected-folders-and-offline-search) to wire the existing native lease, editor and outbox to selected folders and offline search. Preserve Android's existing ABI and signing separation. Test restart with a queued folder edit, selecting a sibling or another branch, and syncing exactly one unchanged path. Existing Android evidence is for its pinned pre-folder builds. [Package gates](https://github.com/VaibhavPandit-09/vaultor-kb/actions/runs/49557165539) · [Synthetic conflict and restart](https://github.com/VaibhavPandit-09/vaultor-kb/actions/runs/49552965643)

## Operator-run live qualification

The separately approved private qualification repository, GitHub App installation and retained Windows and Android builds are test resources. The existing App remains assigned to the single disposable private repository. The retained builds precede the folder checkpoint. Use retained builds for baseline live authentication and cross-device scenarios if their original provenance, expiry and isolated host are verified. Build the pinned folder-enabled pair for final acceptance. Use an approved isolated Windows user/profile and an isolated Android qualification package/profile. Ordinary hosted CI runs the synthetic suites. Use persistent managed test hosts for live approval and restart, keeping device codes off job logs.

Use the [operator checklist and receipt tool](OPERATOR-LIVE.md) to prepare exact installer/APK digests, private transfers, both running Library setup screens, clean disposable workspaces, the pinned repository and untouched control branch. Once those prerequisites are present, the designated test user visits GitHub's browser approval page once per client and approves only the dedicated App. The operator drives the clients and checks the Git refs. Keep the native access and refresh tokens on each device. Run the same approved scope on both platforms. Test offline save and restart in both directions, save/pull/reconnect without a write, explicit Sync, conflict recovery that preserves both versions, exact path and bytes, the untouched sibling and control branch, refresh and revocation. Use the reviewed Windows fault injection seam only for that disposable case and verify the accepted head before retry. [Joint live runbook](https://github.com/VaibhavPandit-09/vaultor-kb/blob/111f6d9fd777d86eee3f78d5598c242cb36d6ea3/docs/desktop/synced-library-qualification/LIVE-HANDOFF.md)

The fresh private Windows package attempt at the folder/grant-capable pin
`3a6e36dad75f01284756797b50f556b90c6348ec` completed Rust release compilation
in 40m32s. Its 43-minute build step expired as NSIS was bundling. GitHub
skipped the installed pre-authorization smoke and artifact upload. That run
supplies compile evidence only. The timeout correction is staged locally
without starting another hosted run. The prior Windows folder/grant evidence
above remains valid for its simulated package.

## Production configuration and release

Windows now selects a public or private repository only from its GitHub App user grant. The native picker revalidates the exact account, installation, repository identifiers, owner, name and visibility before online access. App, account, installation and repository scopes keep separate caches and queues. See the [shared repository grant contract](REPOSITORY-GRANT-CONTRACT.md) for the cross-platform API and permission requirements.

An approved production GitHub App registration still needs a public Client ID and numeric App ID. Ordinary Windows builds expect those identifiers only. The dedicated pinned qualification profile is separate from ordinary builds and the simulated transport. Never pair production registration with the existing private fixture. Android must finish parity independently. The retained private builds predate these changes, and no isolated interactive host pair is available through this task. Live authorization, real repository policy, and cross-device synchronization remain open.

1. Integrate qualified Windows and Android source onto the current trunk through review, preserving changes shipped since the feature fork. Include keyboard-accessible folder selection and offline search on both platforms. Verify any managed collection and global search integration explicitly.
2. Pass the private joint acceptance above on exact configured builds. Run production configuration and isolation checks with release-mode binaries. Verify the mock transport is absent and unconfigured builds do not expose the feature.
3. Choose unused platform versions under the normal release process. Build the exact approved source on each platform's existing protected workflow. Verify the original signing identities, provenance and digests, with only authorized private retention.
4. Qualify signed Windows installer and the installed stable Settings upgrade, plus Android ARM64 install-over and supported stock updater with app ID, version code and workspace/credential-store preservation. Check rollback and denial states. Keep protected refs and feeds outside the qualification lane.
5. After required gates pass, promote exact retained bytes as the normal stable release through the established platform paths. Verify public assets, feeds and stock upgrades. [Windows release workflow](../RELEASE-PROCESS.md) · [Android release guide](../../android/ANDROID.md)
