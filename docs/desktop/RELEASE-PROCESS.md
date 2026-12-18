# Agent-owned release process

Reviewed 2026-12-07. This is the authoritative implementation-agent checklist. The user-facing steps are in [INSTALLATION-AND-UPDATES.md](INSTALLATION-AND-UPDATES.md); updater contracts/recovery are in [UPDATES.md](UPDATES.md). Agents must read this when making an installed-app change, and carry release preparation through to usable GitHub artifacts whenever access permits. Do not merely tell the user to rebuild.

## Scope and standing authorization

The user has authorized agents to own necessary version bumps, checks, packaging, Git commits/pushes, release tags, GitHub draft assets and publication for completed Vaultor updates. This does not authorize changing GitHub visibility, publishing user workspaces/credentials, replacing signing identity, disabling approval/TLS, paid services, installing on other devices, or declaring unverified platforms ready. Preserve unrelated changes. Never collect unrelated work into a release commit.

- UI, behavior, icons, bundled server, runtime/dependency or desktop configuration changes that affect installed apps require a higher stable `desktop/package.json` version and matching lockfile version. A build with no version bump is not a new update.
- Documentation-only changes and test-only changes with no shipped behavior do not need a new installer/tag. Commit/push their source and report that distinction.
- A development rebuild is only a local preview. Installers are snapshots; an old installer does not acquire new source changes.
- Use patch for compatible fixes/polish, minor for compatible new capabilities, and an explicitly reviewed major release for breaking contracts. Assess API protocol compatibility separately; do not increment protocol just because the app version changes.
- Release Windows x64 and Mac arm64 from the same source commit and version. Unsupported Linux/Mac Intel/Android packages are not promised. A partial platform release must be explicitly labeled and must not be advertised as a complete Windows/Mac release.

## Mandatory exact-source documentation gate

Follow [Help documentation reconciliation](../development/HELP-DOCUMENTATION.md#exact-source-release-reconciliation-mandatory) for every publication. Review the actual delta since each platform's preceding release; reconcile catalogue, Help, availability/version metadata, What's New, CODEBASE and engineering guides. Validate links/metadata and source-to-bundle hashes, confirm release notes and record results in qualification. Documentation commits alone are not evidence of reconciliation. Do not publish user-facing changes with materially missing/outdated/misleading Help. A no-user-change release may record unchanged Help after explicit review.

The Electron-to-Next release uses manual Windows x64 install-over with a one-time Electron data reset. Keep the Next installer outside the canonical Electron asset pair. A later Next installer must preserve the independent Next profile. The [transition record](../plans/VAULTOR-NEXT-M26-C.md#windows-release-gate) records the disposable native tests required before publication.

For Windows Next, build from the exact clean source with `next/scripts/build-windows.ps1` and the matching private Tauri updater key supplied privately through `TAURI_SIGNING_PRIVATE_KEY`. Run `node next/scripts/stage-windows-release.mjs <approved-source-commit> <approved-version>` to stage its setup executable, detached signature, `vaultor-next-windows-update.json`, source provenance and checksums. Verify the signed update round trip in isolated fixtures and the exact production binary in disposable installs. Keep production bytes in approved private storage during qualification. The historical 0.28.0 release used `--latest=false`. For the current hosted path, see the procedure below. [0.28.0 release record](releases/v0.28.0.md).

For a normal Windows build targeting `com.vaultor.next` with Synced Library,
supply the approved GitHub App's public Client ID, numeric App ID, and public
installation slug through `VAULTOR_SYNC_GITHUB_PUBLIC_CLIENT_ID`,
`VAULTOR_SYNC_GITHUB_PUBLIC_APP_ID`, and `VAULTOR_SYNC_GITHUB_PUBLIC_APP_SLUG`.
Verify that all three identify the same Vaultor-owned App.
The Windows Cargo build gate rejects missing or malformed identifiers and any
qualification credentials, fixture settings or features. Use a separate app
identifier for disposable builds. The build only needs these three public values.
Each installed client must verify its own exact GitHub repository grant before
online access. See the [repository grant contract](synced-library-qualification/REPOSITORY-GRANT-CONTRACT.md).

For 0.33.0, review the exact approved production App identity before the protected
build. Inject only these public values into the clean Windows package step
through reviewed release configuration, after checking the App registration
and its installation policy. A syntactically valid ID is not proof of either.
Use the existing Windows release environment and signer. Keep qualification
pins, device grants, tokens and any client secret out of the workflow and
installer.

Before staging, complete the [joint operator runbook](synced-library-qualification/OPERATOR-LIVE.md)
in the approved disposable repository. Record the exact package and receipts
for offline Save/restart, explicit Sync both ways, conflict, and unchanged
sibling and control. For the exact signed Windows 0.33.0 package, check
disconnected Library setup, verify the configured App identity, and stage a
stock 0.32.9 Settings download, verification and explicit install/restart that
preserves note, recovery and settings state. Confirm bundled offline What's
New against the release body. Promote only the retained signed bytes, verify
public digests and keep feed activation separate. Recheck the stock Settings
upgrade via the actual public feed after activation.


### Vaultor Next Windows-first release and fresh updater identity

Windows x64 is the routine Vaultor Next release gate. Prioritize reliable daily editing, recovery and transfers, and verify smooth Windows interaction. Android is an optional sideloaded APK. macOS is built only on request using the [versioned Next handoff](MAC-HANDOFF.md#vaultor-next-on-request). The owner approved the fresh updater identity and clean reinstall used for 0.29.0. The first installer for the fresh identity is a manual install. Follow-up updates use the fresh key. The plan requires neither recovery of the old private key nor a Windows Authenticode publisher certificate. Keep the old release assets, feed evidence, and user data available. Treat the newly signed installer and the Tauri detached updater signature as distinct from Authenticode.

1. Confirm through authorized read-only access that `Vaultor_windows_release` exists, restrict its deployments to `codex/vaultor-next-m1`, and verify the current environment protection policy. If that setup is absent, the repository owner or an authorized administrator must separately authorize and provision it. A normal branch push grants no authority to configure the environment.
2. Have the owner authorize durable, recoverable custody and a protected generation session for the new Tauri key and its password, when used. Verify owner recovery of the key before relying on it. Keep material in owner-controlled custody and the protected build environment. Never generate production keys on a disposable runner. Use the existing Tauri signing input names `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` when applicable.
3. Separately approve the exact source and new public-key fingerprint before changing the production pin. Keep publication authority separate from qualification and draft attachment. Retain only the installer, detached signature, digests and exact source provenance for qualification. Verify the clean install and confirm that an installation pinned to the previous identity refuses the fresh signature. Rehearse the subsequent signed update from the new installation, including changed-byte and wrong-key refusal. Use disposable workspaces and compare saved notes, recovery evidence, linked originals and independent backups.
4. Before any separately authorized publication, record the exact installer and manifest digests, tested source SHA and tag, manual reinstall instructions, and current Windows acceptance gaps. A clean reinstall does not authorize deleting a real profile, linked source or backup. Keep the previous downloads immutable and publish only after exact-source qualification.

#### Hosted Windows publication after 0.29.0

Use a separately approved release activation against a clean, immutable app source and synchronized version. Record the source SHA, version, approved signer fingerprint, existing draft ID and exact target before activation. Prepare the release notes and reconcile bundled Help. Keep release execution off ordinary development pushes. The 0.29.0 one-off guards used the exact repository, authorized release branch, workflow path, predecessor SHA and first run attempt. For each later release, review and renew those guards, or explicitly approve a reusable trigger with equivalent source and authorization checks. A new `workflow_dispatch` definition requires default-branch availability.

1. Rehearse the draft attachment logic on hosted Windows with disposable data, no signing inputs and no release mutations. The real job uses the existing protected environment and honors its actual gates. Pin reviewed action SHAs, check out the approved app source and reviewed tooling separately, and disable credential persistence. Give only the candidate job `contents: write`. Expose `GH_TOKEN` explicitly to the final attachment shell step. GitHub scopes that token to the job, and earlier Actions can access it through `github.token`. Review every earlier action and command accordingly. Supply the existing signing inputs only to the signing step.
2. Build from locked dependencies and record the NSIS digest before detached signing. Independently match the signer fingerprint, signature, signed version, exact installer bytes, installed executable and embedded pin. Exercise exact install, reinstall and cleanup in a disposable Windows workspace. Recheck the staged bytes afterward. Keep plaintext on the same runner until qualification passes, then attach only the installer, matching signature, `SHA256SUMS` and public verification manifest to the approved draft. Generate fresh digests and sizes on each build. Refuse any unexpected or mismatching existing asset and preserve matching assets. Verify all four GitHub digests and sizes before any publication.
3. Keep attachment separate from publication. Using the separately authorized metadata path, verify the same draft ID, notes, version and target. If the tag exists, dereference it to the exact approved SHA. Publish that draft as stable/latest only after the release gates pass. Verify the public latest release, tag commit, four asset records and a fresh anonymous installer download against the qualified digest. A GitHub job token cannot satisfy a workflow-write requirement on a release operation. If metadata authorization fails, preserve the verified draft.
4. Hosted qualification establishes automated exact-byte installation and signer evidence. Hands-on Windows keyboard and pointer behavior, motion and refresh rate, and production updater delivery require separate evidence. The 0.29.0 manual transition included no updater feed manifest. Preserve the one-time clean manual install and backup instructions for that release.

**Proven 0.29.0 execution.** [Disposable rehearsal](https://github.com/VaibhavPandit-09/vaultor-kb/actions/runs/47760616960) passed. [Production job](https://github.com/VaibhavPandit-09/vaultor-kb/actions/runs/47760712225/job/146434256564) at activation `b7be70943b929a98ac5444c9b5badb6e5197578b` built source `38b81e5fee668e707f2dc9dfef524b67410724f3` and attached to draft `471839172`. The separate metadata update published [v0.29.0](https://github.com/VaibhavPandit-09/vaultor-kb/releases/tag/v0.29.0) as stable/latest. The public installer was 18,895,373 bytes with SHA-256 `e897a7c08c852d6154d6c6ffb46de0fd2653dbc44ab263a4c11535efb5330a3a`.

#### Candidate execution handoff

The [protected Windows candidate build template](WINDOWS-CANDIDATE-BUILD-TEMPLATE.md) provides a manual build sequence and an inert same-runner hosted Windows draft. The hosted draft completes exact-byte qualification in the protected job and has no artifact transfer. Its retention route requires separate approval.

The independent disposable qualification workflow builds on hosted Windows with disposable keys and the qualification feed, then restores those same fixture files in its install job. It accepts only its own fixture assets. Use the hosted publication procedure above for production signing and attachment.

- A repository administrator should confirm the environment name, branch deployment rule and required reviewers using a read-only view of the settings. The owner should designate the protected key generation host and owner-controlled backup and recovery location. A future custody check can record successful recovery and the derived public fingerprint without sharing secret material.
- After source and fingerprint approval, use a clean checkout on the authorized Windows x64 build host. Run `node next/scripts/stage-windows-release.mjs --check-source <approved-source-commit> <approved-version>` before building. Supply both independently from the approval record. The offline check verifies the clean checkout and the Next package, lockfile and effective Windows Tauri version without reading installer files. Install locked dependencies, build with the default production configuration from a fresh output directory, then run the staging command with the same two approvals. Retain the executable, detached signature, feed manifest, source record and SHA-256 checksums in private candidate storage. Staging checks signature encoding and records digests. The recorded source identity relies on the controlled build and fresh output directory. Verify the detached signature against the approved public key as a separate check.
- Deliver the exact installer and its staged `windows-release-source.json` through a reviewed private artifact handoff. Copy the verified installer as `first.exe` into the disposable runner's fixture directory. Invoke `node next/scripts/qualify-windows.mjs fresh <fixture-directory> <expected-installer-sha256> <expected-version> <expected-source-commit>` from a checkout containing the approved source commit. Supply the expected values independently from the approval record. The harness matches the metadata and installer bytes before installation, checks the expected Windows and app version, and reads the expected bundled Help version from the approved source. The two-argument workflow invocation still uses disposable fixtures. This harness does not verify the private handoff or the production signer. The hosted fixture has no verified interactive Windows input path. Run the [native input recipe](../plans/VAULTOR-NEXT-QUALITY-DOSSIER.md#native-windows-library-menu-acceptance) on a separate interactive Windows desktop with the candidate digest recorded.

#### Offline verification before private handoff

Run from the clean approved checkout with a trusted Minisign executable on PATH:

```text
node next/scripts/verify-windows-candidate.mjs <staged-directory> <approved-source-commit> <approved-version> <approved-installer-sha256> <approved-signer-sha256>
```

Use the independently approved public signer fingerprint, a lowercase SHA-256 of the decoded 42-byte Minisign public key packet. The packet is the base64 key line of the Minisign public key document inside the Tauri base64 wrapper. The verifier compares that fingerprint to the pin in the approved Windows configuration, checks the staged provenance and installer digest, checks that the feed matches the detached signature and intended asset, and verifies the prehashed signature with Minisign. It prints a receipt with source, version and digests. The check runs locally and uses no private key or network.

Keep the staged installer, detached signature, manifest, source record, checksums, and verification receipt in the approved private location with access limited to the named qualification recipients. The existing public fixture workflow has no private candidate intake. Keep real candidates out of public Actions logs, caches, artifacts, and pre-qualification release assets. Transfer the exact verified installer and source record through the approved private route and compare the receiver's digest with the receipt before running exact-installer qualification.

#### Versioned Windows changelog

Keep Settings → Application and Storage → What's New available without an update offer. Before building, bundle the reviewed user-facing release body as plain text in `frontend/src/next/installed-release-notes/<version>.txt`. Use the exact packaged version as the filename. Reconcile it with the GitHub release body, then verify the installed view offline and its fixed release-history link. A build without reviewed bundled notes shows an explicit fallback for its own version.

See the [Windows fresh-identity notes draft](releases/windows-next-fresh-identity-draft.md) for the manual install notice and candidate review gaps.

Every Windows release must have a plain-English changelog tied to its version and exact release source. Show it in the Windows updater before the user chooses to install, and publish the same versioned notes on GitHub. Explain what changed, how it affects everyday use, and any user action or material limitation. The signing-identity transition must say clearly that the first release needs a manual clean reinstall, link the installation steps, and explain how to preserve profiles, linked originals, and independent backups. Include that notice on GitHub and in any applicable updater notice without offering automatic installation across signing identities.

Use the GitHub release body as the canonical updater text and write it as plain English with simple line breaks. The app displays the body as text when the release tag and both asset paths match the staged version. The installer signature covers the installer bytes. The current updater identifies its view as target-only and points to the fixed GitHub Releases history for the installed-to-target range. Keep intervening entries and required-action notices under their version headings in that history. Verify the pre-install view for a direct update, skipped-version update and missing-notes fallback on the exact Windows asset before publication.

The existing [Windows fixture workflow](../../.github/workflows/vaultor-next-windows.yml) builds disposable keys and updater artifacts on GitHub-hosted Windows. Fixture binaries require a loopback feed. Routine runs use the clean profile, and historical migration fixtures remain optional. This workflow does not authenticate a production signer.

#### First automatic update from stable 0.29.0

**Verified baseline.** [Published Windows 0.29.0](https://github.com/VaibhavPandit-09/vaultor-kb/releases/tag/v0.29.0) is a manual install and has no `vaultor-next-windows-update.json` asset. Its production updater requests the first page of up to 30 GitHub releases for this repository, skips drafts and prereleases, and selects the first entry with an eligible Windows manifest asset. It does not resolve GitHub’s “Latest” badge or search for an alternate manifest after the selected one fails. The staging path validates the installer URL and signature, then offers the verified target version. It uses the GitHub body only when the tag and both download paths match `v<target-version>`, and the body is nonempty and within the size limit. See [published updater source](https://github.com/VaibhavPandit-09/vaultor-kb/blob/38b81e5fee668e707f2dc9dfef524b67410724f3/next/src-tauri/src/windows_update.rs).

**Verified disposable evidence.** The [hosted Windows Settings fixture](https://github.com/VaibhavPandit-09/vaultor-kb/actions/runs/47664091569/job/146134252055) installed the app and verified a missing-port refusal, changed-byte and unrelated-key refusals, inert target notes and history fallback, a trusted update and restart, and data preservation. The [follow-on Windows fixture](https://github.com/VaibhavPandit-09/vaultor-kb/actions/runs/47694928883/job/146225731066) also verified linked Markdown Save/restart and archive recovery. These Windows builds used a disposable signer and a loopback feed. Their fixture path reads manifest notes. The published binary instead uses the GitHub release body. The disposable jobs leave exact 0.29.0 production discovery, its pinned signer, and live delivery to the next candidate gate.

**Required for the first same-key candidate:**

1. Install the exact public 0.29.0 NSIS file in a disposable Windows profile. Verify installer SHA-256 `e897a7c08c852d6154d6c6ffb46de0fd2653dbc44ab263a4c11535efb5330a3a`, installed version, and approved updater pin. Create a saved managed note, protected draft, nondefault setting, linked Markdown original and independent backup. Record the expected contents and hash external files and backup before updating.
2. Qualify the higher-version candidate’s exact installer and detached signature with the existing approved identity. Record the source, version, pinned fingerprint and installer digest. Check that the fresh manifest points to that same official versioned asset and carries its matching signature. Keep feed activation reserved for the authorized release decision. A draft, prerelease or privately staged installer cannot exercise stock stable discovery. If an independently approved representative endpoint is unavailable, keep the exact-stock production discovery check open.
3. In **Settings → Application and Storage**, check for updates. Confirm the expected version and plain-text target notes before selecting Install. Compare the notes with the GitHub release body. For skipped versions, require an explicit target-only label and a working release-history link covering the installed-to-target range. Check that absent or mismatched notes show a history fallback without treating the signature as authentication of the notes. Rehearse missing feed, wrong key and changed bytes in isolation. Expect refusal without an installable offer or changed app/data. Never publish intentionally invalid manifests or payloads for those checks.
4. Install the verified update explicitly. On restart, confirm target version, saved note, protected draft and settings. Compare linked originals and independent backup byte-for-byte with their recorded hashes. Verify startup and ordinary uninstall on the exact candidate with disposable data. Record automated and hands-on platform evidence separately.
5. Publish a complete manifest only after approval, exact installer qualification and notes review. If the exact-stock discovery check requires public visibility, treat adding the manifest as exposing the update to eligible installs. Authorize that exposure separately and verify actual discovery, notes, download digest and install immediately on the disposable profile. Do not present a public stable feed as a private canary. A manual-only release remains available if that gate cannot be accepted.
6. If a release has a defect, stop offering the affected feed through authorized metadata handling where possible. Previously staged or installed copies may remain, and an older eligible manifest can become visible when one is removed. Recheck what older and newer installs are offered. Keep release history and preserve user data. Qualify a strictly higher fixed version signed by the same key, with clear recovery instructions. Refuse downgrades, do not replace bytes under an existing version, and do not reset profiles or weaken signature validation to recover.

## Before building

1. Read relevant CODEBASE sections, inspect `git status`, current version, original public key, latest GitHub release/tag and local artifacts. Review the actual requested change and docs. Never overwrite unrelated work or recreate the original private key.
2. Record intended version, source commit, supported targets, actual checks and blockers in release notes using [RELEASE-NOTES-TEMPLATE.md](RELEASE-NOTES-TEMPLATE.md). Keep notes under `docs/desktop/releases/vVERSION.md`; this is public metadata only.
3. Obtain native Windows and Apple Silicon build access. The Mac mini is available when arranged; if access is absent, prepare an exact [MAC-HANDOFF.md](MAC-HANDOFF.md) addition, and state that Mac artifact publication is blocked. Do not claim a Windows-produced DMG is verified.
4. Original private key normally lives in ignored `desktop/cache/release-signing/private.pem`, or at `VAULTOR_RELEASE_KEY`. The checked-in `desktop/release-trust.json` must remain unchanged. Transfer the key to the Mac privately only when authorized, outside Git with owner-only permissions. Never put it in release assets, logs, issues, chat, renderer state, portable archives or ordinary docs. Do not configure CI key storage implicitly. No key means no signed release for that machine.

## Version and build commands

From repository root, bump both package and lock versions once:

```text
npm --prefix desktop version patch --no-git-tag-version
npm --prefix frontend ci
npm --prefix desktop ci
```

For a planned minor/major, substitute the deliberately chosen version. Confirm package/lock agree. Do not bump independently on Mac; it checks out the agreed source version.

Windows PowerShell, from repository root:

```powershell
$releaseVersion = (Get-Content desktop/package.json | ConvertFrom-Json).version
$env:VITE_BUILD_VERSION = $releaseVersion
$env:BUILD_VERSION = $releaseVersion
npm --prefix desktop run build
npm --prefix desktop run prepare-server
npm --prefix desktop run package:release
npm --prefix desktop run publish:release
```

Apple Silicon macOS shell, from repository root, with Node, Java 25 and free Apple command-line developer tools:

```sh
npm --prefix frontend ci
npm --prefix desktop ci
export VITE_BUILD_VERSION="$(node -p "require('./desktop/package.json').version")"
export BUILD_VERSION="$VITE_BUILD_VERSION"
npm --prefix desktop run build
npm --prefix desktop run prepare-server
npm --prefix desktop run package:release
npm --prefix desktop run publish:release
```

`build` stages a clean UI directory and retains the previous copy under ignored desktop/cache, preventing accumulated obsolete asset hashes in installers. `prepare-server` follows `build`: the backend JAR embeds browser assets, so UI-only app releases still need a fresh JAR. The script uses pinned, checksum-verified platform Java runtimes. Installed apps need no system Java or Docker. If a running unpacked app locks the usual output, set VAULTOR_BUILD_OUTPUT to a dedicated absolute directory inside desktop/cache for package:release, qualify that package, then copy only its verified installer/sidecar into desktop/releases for publication. This leaves the active app running. `package:release` verifies the original signing identity and writes installers plus signed sidecars under ignored `desktop/releases/`; it never publishes automatically. `publish:release` without flags is a local signature/size/checksum/version preflight, not a GitHub mutation.

Follow the risk-based verification and evidence-reuse policy in [AI_DEVELOPMENT_WORKFLOW](../development/AI_DEVELOPMENT_WORKFLOW.md#efficient-exploration-and-verification). Run compilation and focused checks for the changed failure-prone behavior, plus package verification. Complete relevant broader regressions once at final integration; reuse unchanged passing results through publication. Use native build/install checks on each target as appropriate; don't repeat broad API/Docker suites by default. Actual installation/native validation is separate from artifact-byte validation. Read the Mac handoff and existing installer/native scripts before invoking anything that affects the OS; use disposable storage. Never uninstall the user's real installation as a test.

## Commit, tag and draft publication

1. Finish tests and public release notes. Commit only intended changes, including docs/version/lockfile. Push the release commit to the intended branch; record its hash. GitHub login with repo access is required.
2. Ensure the final commit is checked out on both build machines. Rebuild if a post-build code/version change means artifacts no longer describe that commit. Preserve exact artifact pairs and actual native results. Signing and hash checks cannot prove source provenance, so the agent owns this correspondence.
3. Create and push an immutable version tag from the release commit (replace VERSION and BRANCH):

```text
git push origin BRANCH
git tag -a vVERSION -m "Vaultor VERSION"
git push origin vVERSION
```

Do not move an existing tag or overwrite any existing release asset. A correction gets a new version. The sole same-version exception is adding a previously absent, verified platform pair from the exact existing tag with --add-platform; byte-identical retries are allowed.

4. From repository root, stage the local target into a draft using reviewed notes:

```text
npm --prefix desktop run publish:release -- --publish --notes docs/desktop/releases/vVERSION.md
```

The helper verifies original-key signatures, exact size/checksum, package version, clean tree and remote tag pointing to HEAD; it discovers the repository through `gh`. It creates a draft and uploads only the installer and its `.vaultor.json`. It reuses identical existing draft assets on retry and rejects different bytes. Published releases require explicit --add-platform for missing-platform delivery or identical retries; normal upload refuses them. It never uploads application storage, host backups or private keys. GitHub availability/permissions failures leave publication incomplete and must be reported.

5. On the other native machine, check out the same tagged commit, build/verify, and run the same publisher to add that platform pair to the existing draft. If transferring already verified artifacts to one publishing machine, use `--platform darwin` or `--platform win32` to preflight/upload that target; this is not native validation.
6. Inspect the draft and its downloaded pairs. Require four assets for a complete release: Windows EXE + sidecar and Mac DMG + sidecar. Confirm version, commit, source trust, actual platform checks, compatibility, warnings and recovery directions. Update draft notes if necessary using `gh release edit vVERSION --notes-file docs/desktop/releases/vVERSION.md`.
7. When the supported-platform release gate is met, publish from the checked-out root:

```text
gh release edit vVERSION --draft=false --latest
```

If only one target can ship, explicitly name it in notes, describe the missing target and choose a non-latest partial release with `--latest=false`; never imply it updates the other platform. Publication is authorized for complete requested releases; stop only for real missing access/keys/validation, not a routine new permission request. Record a blocker and a concrete handoff instead of silently publishing an incomplete release as complete.

## Handoff to the user

Return the published GitHub release URL, new app version, exact available platform files, meaningful validation results and remaining limitations. From installed Windows 0.4.1+, the user's normal work is Updates → Update and restart; the app discovers/fetches the published signed platform pair. Earlier apps need one manual transition (EXE with app fully quit, or signed pair import for its backup flow). Mac/portable automatic replacement remains gated; describe its actual installer-opening flow. Windows completes its installer; Mac manually replaces the app from the DMG. If no artifact was published, say so plainly. A source push, draft, stale artifact or successful development launch is not a released update.

The 0.4.1 updater discovers stable public GitHub platform pairs regardless of the global latest flag, supports bounded allowlisted asset redirects and never sends workspace credentials. Publishing the correct original-key pair enables discovery without another custom feed file; finish checking its public asset metadata after publication. Custom HTTPS feeds still reject redirects. There is one normal-startup check and checks on opening Updates, no repeating polling, continuous deployment or silent Mac installation. No GitHub Actions workflow or hosted private signing key is configured by this process.

## After release

Preserve the original private key and prior artifact pairs privately for recovery; don't erase the build output before retaining the previous version. Keep CODEBASE, UPDATES, installation guide and release ledgers synchronized with actual publication and platform state. Reconnect/host instructions must maintain revision/TLS/pairing checks. Do not mutate user data or roll back a database blindly. If a release is broken, stop recommending it, publish a new fixed version and document recovery; do not replace bytes under its existing signed version/tag.


## Add a missing platform after Windows-first publication

On the native Mac, check out the immutable vVERSION source and retain its package/lock versions. Obtain the matching original private key privately, build fresh UI/server and DMG, then perform the required native checks. Read the versioned notes and handoff, preflight, and upload:

```text
npm --prefix desktop run publish:release
npm --prefix desktop run publish:release -- --publish --add-platform --notes docs/desktop/releases/vVERSION.md
```

The helper requires the existing release, clean tree, remote tag at HEAD and original-key verified pair. It adds only absent installer/sidecar assets; existing assets are downloaded and checked for identical SHA-256 before retry reuse. It never overwrites existing bytes, moves the tag or changes release notes/publication status. After successful Mac verification/upload, update public release notes with actual results through GitHub; maintain living documentation in a subsequent documentation-only commit. Do not commit code repairs under the immutable tag: repairs need a new version for both platforms.

If the development app locks desktop/bundle on Windows, set VAULTOR_BUILD_BUNDLE to an absolute new directory inside desktop/cache before prepare-server and package:release. Both scripts use that verified directory; the installed app still receives resources/bundle normally. Existing bundles are retained instead of deleted, and no user process needs to be terminated.
