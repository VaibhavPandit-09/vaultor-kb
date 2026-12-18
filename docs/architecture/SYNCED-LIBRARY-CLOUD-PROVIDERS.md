# Drive and OneDrive for Synced Library

Synced Library has one setup, folder view, editor, offline search and conflict workflow. Provider differences stay in sign-in, choosing storage and Connection settings. Persist the shared `LibraryScope` by provider, account, drive and folder identifiers. Its serialized fields are `provider`, `accountId`, `driveId` and `folderId`. Android and Windows keep the display name separate so a rename cannot redirect pending edits.

## Disposable client walkthrough

Windows enables the example only with both the `cloud-provider-qualification` build feature and `VAULTOR_NEXT_CLOUD_PROVIDER_TEST=1`. Android requires a debug APK built with the existing Synced Library fixture plus `-PvaultorCloudProviderFixture=true`. In either app, open Library → Synced Library → OneDrive. The destination is the visible personal app folder. Open Journal, read the externally supplied Markdown, save a local edit, and reopen or search it offline. The fixture uses the same Graph response parser and on-device SQLite session on both platforms. Nothing is sent to a real provider in this walkthrough.

The Windows HTTPS transport keeps bearer tokens on the Graph origin and never forwards them to download hosts. For content, the reader checks the listed item and its parent before and after a bounded download. This metadata check does not establish atomic publication. The real reader exposes no existing-file writes until a service-side conditional write and its stale rejection are proven. The Drive prototype accepts only individually authorized Markdown file IDs. It checks `isAppAuthorized`, type, trash state, size and revision, and rejects a folder or a changed file. Drive has no available picker in this build.

## Initial adapter checkpoint

The shared Rust adapters construct the folder listing request and decode bounded Google Drive and Microsoft Graph pages into the same folder-entry shape. They validate parent IDs and scope pagination to the same endpoint. The folder reader rejects repeated continuations and duplicate names or IDs across pages. It returns entries only after the final page and bounds the number of requests. The listing does not pin file bytes. A complete cache projection must still detect files that move or change while bytes are being read. Lost acknowledgements are classified only after reading exact bytes from the same file. Provider capabilities remain unavailable in installed builds.

The shared cloud reader stages supported Markdown through Vaultor's existing SQLite library, search, editor and outbox. It checks each fetched file's expected parent, ID and revision, then compares a second complete inventory before replacing the cache. Both synthetic providers passed a persistence test in which a nested Markdown note was edited offline, the database reopened, and a changed listing could not replace either the saved cache or the pending edit. Folder identity survives a display rename and the cache is isolated by workspace. This layer conveys verified revisions supplied by its transport. A real provider still needs to prove that content reads are bound to the stated revisions. The cached tree currently derives its entries from Markdown paths, so empty folders are visible only in the provider picker.

The existing GitHub provider uses an expected branch head for a compare-and-commit. Drive providers need a file-level compare-and-write contract based on immutable item ID and a previously read revision or validator. The adapter must also verify the parent and reconcile ambiguous acknowledgements before retry. A list version or a GET immediately before an unconditional update does not prevent concurrent overwrites. Store the expected file ID, parent and revision with the pending change. Never substitute an item found by name. Exact content, alongside verified identity, can acknowledge a lost response. A changed or missing item must keep both sides available for conflict recovery.

The shared write path accepts an explicit request to synchronize an existing Markdown file. It uses the durable outbox's plan and the freshly verified file ID, parent and revision. A rejected or interrupted response leaves the outbox intact. A later refresh must observe the exact intended bytes before acknowledging the operation. Synthetic Drive and OneDrive acceptance tests cover a lost success reply after restart, a concurrent change, and keeping an unsupported new file queued without a write. Uploading new files and binding either real content endpoint to this conditional contract are separate integration tasks.

## Google Drive

Start with the non-sensitive `drive.file` scope and the system browser flow. Use Google's picker for explicit file or folder selection. The create planner uses the folder MIME type and a pre-generated ID. Persist that ID before sending the request. After an interrupted response, only the exact reserved ID with the expected parent, type and name can confirm creation. Before exposing existing folders, qualify their descendant visibility and new sibling behavior under `drive.file`; folder selection alone is insufficient evidence that every child can be read. Use ordinary Markdown files and immutable file IDs, not Google Docs conversions. Drive's upload docs describe media and resumable uploads. A stale-write fixture must establish that the production media route enforces a strong conditional write before enabling publication of pending changes.

Production setup eventually needs an authorized Google Cloud project with Drive and Picker enabled, desktop and Android OAuth clients, Android signing identity and registered return paths, and a production consent screen where required. Windows uses the documented native desktop browser flow. Android requires the supported Android identity integration, independent of the Windows loopback. Use native app storage for grants.

[Drive scopes](https://developers.google.com/workspace/drive/api/guides/api-specific-auth)
· [Drive Picker for desktop and mobile](https://developers.google.com/workspace/drive/picker/guides/desktop-mobile-picker)
· [Pre-generated Drive IDs](https://developers.google.com/workspace/drive/api/guides/create-file#generate_ids_to_use_with_your_files)
· [Drive files.update](https://developers.google.com/workspace/drive/api/reference/rest/v3/files/update)
· [Google desktop OAuth](https://developers.google.com/identity/protocols/oauth2/native-app)

## OneDrive

Start with delegated `Files.ReadWrite.AppFolder` and the user's own `/me/drive/special/approot` drive item. The app root supplies the drive ID and personal drive type, and the native grant supplies the account subject. The reader skips the separate Get Drive endpoint, whose documented personal-account permission is Files.Read. It supports folders inside the app root. Selecting arbitrary existing folders would need a genuinely narrower supported grant, or a separate explicit permission decision. The versioned Graph adapter uses drive and item IDs. Its create planner explicitly fails on a naming conflict. If Graph might have created a folder but the reply was lost, ask the user to review the folder picker instead of automatically adopting a namesake or issuing a second create. Before enabling writeback, prove stale content is refused at publication time, including a competing write after upload-session creation. The supported conditional metadata endpoint by itself does not qualify content replacement.

Production setup eventually needs an authorized Microsoft Entra public client registration with Microsoft account audience, Android and Windows redirect details and delegated consent. Use authorization code flow with PKCE, the system browser and native grant storage.

[OneDrive app folder](https://learn.microsoft.com/en-us/graph/onedrive-sharepoint-appfolder)
· [Graph folder creation](https://learn.microsoft.com/en-us/graph/api/driveitem-post-children?view=graph-rest-1.0)
· [Graph upload session](https://learn.microsoft.com/en-us/graph/api/driveitem-createuploadsession?view=graph-rest-1.0)
· [Microsoft authorization code flow](https://learn.microsoft.com/en-us/entra/identity-platform/v2-oauth2-auth-code-flow)

## Cross-device acceptance for externally added notes

For each provider, use a disposable granted location and pin the exact Windows and Android builds. Put an ordinary nested Markdown note in the location before setup, plus a control file outside the selected folder. Use the provider or an external tool to add a second nested Markdown note after the initial sync. Refresh in both apps. Restart each app offline and confirm search opens both exact notes. Edit the new note on one offline device, restart to confirm the pending edit, reconnect and select Sync now. Check the provider changed only the intended file. Refresh the other app, restart offline, and verify the new bytes and the untouched pre-existing file. Record the UI path, exact bytes and build evidence for each platform.

Two-client synthetic fixtures for GitHub, Drive and OneDrive exercise this sequence through Vaultor's shared cache and outbox. The GitHub fixture uses the existing GraphQL adapter and checks an untouched sibling outside the chosen folder. Actual provider visibility and installed Windows and Android UI coverage remain future checks for this scenario. The previous live GitHub round trip covers offline updates and conflict recovery.

- **Google Drive.** Under `drive.file`, explicitly check a pre-existing descendant and an externally added descendant of a picked folder. A listing can succeed while files outside the grant remain invisible. Until both are proven, existing-folder support stays unavailable. The hidden app-data space does not meet the ordinary, externally editable folder requirement.
- **OneDrive.** Start qualification with Create library under the visible personal app folder, expected as Apps/Vaultor when registered as Vaultor. A result there does not establish arbitrary-folder or work/school support. The setup only offers choices with proven access and write behavior.
- **GitHub.** Keep the documented device code copy, verification page and automatic resumption. Approval and selected repository access are separate from files becoming available offline.

No live resources, production registrations, or real account data are part of this checkpoint.
