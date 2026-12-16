# Operator checklist for the private cross-device run

Use the existing one-repository QA App and the approved private fixture. The
Windows package must be from the exact folder/grant-capable source and use
`synced-library-pinned-qualification`. Use a separately coordinated Android
package with matching folder, save and conflict behavior. Record both package
digests and source pins. Use isolated profiles on approved test hosts. The
operator installs both packages and performs the app checks.

## Hold before browser approval

1. Verify both apps start and show the normal Synced Library entry point in a
   disposable workspace. Confirm the package provenance specifies the approved
   QA identity and the setup screen is disconnected. Leave
   **Connect GitHub** untouched while preparing the hosts and approval surface.
2. The Windows host must remain available through an app restart and scoped
   network isolation. The operator needs an independent read-only GitHub
   session for the receipts. Use the first-party shared browser viewer's
   **Take over** and **Return control** for consent when available on the
   approved surface. The operator pauses input during the handoff. A Linux
   browser viewer on its own cannot host the Windows qualification app.
3. When that handoff is ready, disable capture of the device screen, debug
   traffic, browser traffic and terminal output around approval. Start **Connect
   GitHub** on one app. Use the code on the isolated screen only in the official
   GitHub form. The owner approves the named QA App in GitHub. Repeat for the
   second app. The owner does not install, test, or send a code. Cancel and
   discard the attempt if the approval surface is unavailable. No device code or
   token belongs in transcripts, screenshots, workflow output, or receipts.

The existing GitHub-hosted Windows route is suitable for building and for
pre-authorization smoke checks. No retained interactive Windows host or
secure owner browser handoff was available to this task. Do not bridge that
gap by forwarding the runner desktop, copying codes to a log, or deploying an
external service. The connected GitHub integration denied read access to the
self-hosted runner inventory. GitHub Codespaces provides a Linux container, so
it cannot supply the native Windows runtime.
[Hosted runners](https://docs.github.com/en/actions/concepts/runners/github-hosted-runners) ·
[Codespaces runtime](https://docs.github.com/en/codespaces/about-codespaces/what-are-codespaces)

## Verify the repository independently

Use `live-receipt.mjs` from an authorized inspection machine with separate
read access to the pinned private fixture. Pass the already approved repository
and numeric ID as `$repo` and `$repoId`. The helper reads both exact branch
heads, one pinned commit and its complete tree. It accepts only that private
repository identity and records object IDs and paths without downloading note
contents. Keep the receipts privately on the inspection machine.

```sh
node live-receipt.mjs capture "$repo" "$repoId" baseline.json
node live-receipt.mjs capture "$repo" "$repoId" after-pull.json
node live-receipt.mjs hold baseline.json after-pull.json

# Compute expected bytes from the exact synthetic text outside the app.
expected="$(git hash-object -- path-to-local-synthetic-markdown.md)"
node live-receipt.mjs capture "$repo" "$repoId" after-sync.json
node live-receipt.mjs advance after-pull.json after-sync.json notes/nested/shared.md "$expected"
```

Use a new receipt filename at every checkpoint. `hold` requires both heads
to match. `advance` requires one commit directly above the previous
qualification head, the exact blob ID at the expected tracked Markdown path,
and an unchanged control branch and sibling files.

## Run order after consent

| Stage | Operator actions | Required evidence |
|---|---|---|
| Common baseline | In both apps load the approved repo, select `qualification`, choose `notes/nested`, and Pull. Locate the synthetic shared Markdown through the cache. | Both caches show the baseline. The sibling outside the folder is absent from the scoped cache. Receipt `hold`. |
| Windows to Android | Isolate only the disposable Windows guest/app from the network. Open the cached note, enter known synthetic bytes, select **Save locally**, quit through the app and relaunch offline. Read back the queued draft. Restore connectivity and Pull, then select **Sync this note** explicitly. On Android, Pull and reopen. | Offline Save, restart, reconnect and Pull each preserve both heads. Windows Sync produces one expected commit, and Android reads its exact bytes. |
| Android to Windows | Repeat with the Android test profile offline first. Explicitly Sync the recovered Android edit, then Pull on Windows. | Same receipts in reverse. A restart must preserve the queued Android edit. |
| Concurrent edit | Start both profiles at one head. Save two different synthetic edits locally. Sync one, then attempt the other. Inspect the review in the losing app. | Losing Sync makes no commit. The local draft and remote copy both match the expected bytes. Review or resolve locally, then prove any later explicit Sync against the newly reviewed head. |
| Finish | Re-read the sibling tree record and control head. Record source and package digests, platform, receipts, and the exact behavior seen. | Existing private fixture, App settings, and control branch stay in place. Record any unexercised platforms or cases separately. |

Use reversible network isolation confined to the test guest or its disposable
app. Keep the independent receipt observer online. A hosted synthetic run or
an installed screen smoke test establishes its recorded software behavior only.
