# Vaultor for Android

Reviewed 2026-11-24. The [Android alpha.29 prerelease](releases/0.1.0-alpha.29.md) uses `com.vaultor.app`, versionCode 36, the original signer, minimum API 36, target 37, protocol 3 and production diagnostics disabled. Install over alpha.28/code 32. Windows 0.27.0 retains the original Java host route and its existing approvals. The same APK can separately pair with a compatible [Next engineering host](../development/NEXT-HOST.md#android-m24-c-projection). Keep pending work tied to its original host and generation. Never uninstall or clear data as an upgrade or repair procedure.

## Mandatory documentation reconciliation

Before any Android publication, follow [the exact-source documentation gate](../development/HELP-DOCUMENTATION.md#exact-source-release-reconciliation-mandatory): review the Android platform delta, reconcile relevant user Help/catalogue/platform versions/What’s New and developer contracts, validate applicable documentation and record the outcome in release qualification. Do not imply Android in-app Help or desktop editing exists. No-user-change releases may record unchanged Help after explicit review.

## Responsibilities and authority

The published app uses the Java protocol 3 host. The separate Next test APK also accepts the [Vaultor Next HTTPS host](../development/NEXT-HOST.md) with mobile projection v1. Use the [same-Wi-Fi instructions](../help/next-foundation.md#connect-android-on-the-same-wi-fi) with the matching Windows candidate. Scan the host QR or manually enter the verified CA fingerprint. Compare the six-digit code, then approve and grant the workspace on Windows. The candidate retains Android 16 (API 36) as its minimum and targets API 37. On API 37, LAN access needs the Local network permission. Camera access is requested when opening the scanner.

The candidate uses `com.vaultor.app.next`, `0.1.0-m24c.1`, versionCode 33, Android API 36 minimum and target 37, and arm64-v8a/x86_64. It uses the original Android signing identity and its own sandbox. Existing Vaultor approvals, queued Reviews and downloads stay with the published app. Build with `mobile/scripts/build-release.ps1 -NextCandidate`. Install `mobile/releases/0.1.0-m24c.1/Vaultor-Next-Android-0.1.0-m24c.1.apk` directly from Files. Accept local-network permission when requested. Internet and network-state permissions support connections and download policies; vibration supports the existing semantic feedback. The candidate uses manual APK installation.

Android is a source-bound reader and collecting/Review companion, without a local Java host or independently writable workspace. React Native0.87.1/React19.2.3 owns product UI/motion; thin Kotlin owns pinned transport, protected credentials, stores, platform files/updates and semantic haptics. Restricted reader/media WebViews construct safe DOM from structured documents; no editable Tiptap engine mounts. build:editor is a compatibility command for generating reader assets. Unknown nodes retain original JSON and show a fallback; CSP/navigation restrictions prevent arbitrary scripts, HTML, styles, credential access and remote image fetching.

The general native apiFor boundary permits GET plus bodyless recency POST only. Separate narrowly scoped adapters admit checkpoint preparation, immutable Review delivery and confirmed collected imports/exports. They never grant original note/title/image-placement/organization/lifecycle writes or desktop Review status changes. Imports create new host resources through exact intent/receipt contracts; Share does not insert into a focused note. Native identity is host/workspace/generation/resource, never a name/address. JSON, files, SSE and asynchronous jobs retain their captured scope/epoch. Pinned TLS and workspace grants apply throughout; no redirects or approval bypass.

## Workflow ownership

- [Shell/source navigation](SHELL-NAVIGATION.md): Home/Library/Review, quick Sources separate from management, contextual Aa/settings, retained browsing/reader and centralized Back/focus.
- [Reader and legacy recovery](READER.md), [reader context](READER-CONTEXT.md), [media](MEDIA.md): safe saved-document rendering, journeys/anchors/find, temporary viewers and original-file output.
- [Offline reading](OFFLINE.md): hash-verified atomic checkpoints, native search, budgets and persistent source locks.
- [Review capture](REVIEW-CAPTURE.md) and [delivery/status](REVIEW-SYNC.md): protected drafts, frozen queued bodies, durable exact-source retries and desktop triage reconciliation.
- [Collected imports](IMPORTS.md): cold/warm Share and pickers, owned encrypted bytes, explicit destination, independent native queue, host conversion/provenance and owner-approved ZIP import-as-new.
- [Exports/connections/updates](EXPORTS-AND-CONNECTIONS.md): connected-only host full ZIP, partial6/offline Markdown with honest coverage, SAF/Share consent, discovery candidates and cryptographically verified APK updates.
- [Interaction foundations](INTERACTION-FOUNDATIONS.md): hybrid motion/theme/haptic implementation; [Android UI philosophy](../design/ANDROID_UI_PHILOSOPHY.md) is the design contract. [Capture trace](HAPTIC-CAPTURE-TRACE.md) is a build-gated diagnostic procedure.

## Storage and upgrade invariants

The evictable saved-note cache (12notes/8MiB,32sessions), retained companion SQLite/files, encrypted legacy recovery, protected Review AtomicFile, collected-import SQLite/encrypted originals, export derivatives and updater staging are separate owners. Evicting downloads/temporary previews cannot acknowledge or delete pending Reviews/imports/legacy bytes. Reading files/local indexes rely on Android sandbox/device encryption; protected journals/credentials use Keystore encryption. Unsupported/corrupt stores fail visibly without clearing data. Key loss is not fixed by resetting journals.

Legacy recovery retains all draft versions, exact uncertain sent bodies/base revisions, pending creation/organization/lifecycle UUIDs and encrypted media-input originals. It never replays writes on reconnect/source change or acknowledges recovery on export. Its private plaintext ZIP contains readable Markdown, exact JSON/identities and retained original bytes, excluding credentials/profiles/CA/device tokens. An uploaded resource ID does not prove a note placement succeeded. Compare host state before manual recovery on desktop; never overwrite originals automatically. Removed hosts/old generations remain recoverable. See [READER.md](READER.md) for formats and meaning.

Production diagnostics default off; explicit -Diagnostics builds alone expose bounded native probes. API36/37 emulator evidence cannot certify Samsung motion/haptics, One UI/keyboard/providers, TalkBack speech, OEM background behavior, real Wi-Fi/LAN or Mac. Those remain user-owned/native-platform checks. Agents must never access or ADB-pair the user's phone.

## Windows development

Agents must never access, USB/wireless ADB-pair or install to the user's phone. Use explicit emulator serials on every ADB operation. Samsung/One UI results are user-only; stock Android tests do not certify Samsung Keyboard, actual Wi-Fi, gestures or hardware OLED.

Local isolated toolchain: `%LOCALAPPDATA%/VaultorAndroidDev`, SDK under `sdk`, Temurin JDK 17.0.20.1+1 under `java`, Gradle 9.4.1 under `gradle`. Desktop Java 25 is untouched. SDK command-line tools 15859902, build-tools 37.0.0, platforms android-36/android-37.0, NDK 27.1.12297006 and CMake 3.22.1. Android Studio GUI is not required or installed by this setup. Wrapper distribution SHA-256 is checked in. SDK licenses were accepted; WHPX acceleration is usable without OS/security changes.

AVDs: Vaultor_API36 (`android-36;google_apis;x86_64`) and Vaultor_API37 (`android-37.0;google_apis_ps16k;x86_64`). Run one at a time with 2 GiB RAM initially; use an explicit emulator port. Keep build logs/fixtures/screenshots outside Git.

```powershell
$dev = Join-Path $env:LOCALAPPDATA VaultorAndroidDev
$env:JAVA_HOME = "$dev/java/jdk-17.0.20.1+1"
$env:ANDROID_HOME = "$dev/sdk"
npm --prefix mobile ci
npm --prefix mobile run build:editor
npm --prefix mobile run check
npm --prefix mobile test -- --runInBand
npm --prefix mobile run test:editor
```

`mobile/android/local.properties` contains the local SDK path and is ignored. Gradle's preBuild task builds the reader from declared source/lock inputs: generated HTML/JS assets are intentionally ignored. `build-release.ps1` resolves Windows Store filesystem virtualization, isolates React Native plugin outputs from automatic IDE imports and uses in-process Kotlin compilation and a non-reused Gradle daemon. Do not stop unrelated IDE daemons or change editor settings to solve tool-path collisions. It privately reads the original Android signer, builds release/application-test APKs, and stages verified public artifacts under ignored `mobile/releases/<version>/`.

```powershell
. mobile/scripts/android-env.ps1
& mobile/scripts/build-release.ps1
# Start exactly one AVD; all subsequent ADB commands need its explicit serial.
Start-Process "$env:ANDROID_HOME/emulator/emulator.exe" -WindowStyle Hidden -ArgumentList '-avd','Vaultor_API36','-port','5554','-no-window','-no-audio','-no-snapshot','-gpu','swiftshader','-memory','2048'
& "$env:ANDROID_HOME/platform-tools/adb.exe" -s emulator-5554 install -r mobile/releases/0.1.0-alpha.29/Vaultor-Android-0.1.0-alpha.29.apk
```

The dot-sourced environment includes signing credentials: never print environment variables. The build helper removes its password variable afterward. Configure ignored local.properties for a different machine's SDK; the checked-in wrapper pins Gradle distribution/checksum. Android 17 uses AVD Vaultor_API37 and explicit port 5556/serial emulator-5556, after stopping the other emulator. Its image has 16 KiB pages. API36/37 emulator WebViews were 133.0.6943.137/145.0.7632.218.

`mobile/scripts/fixture-host.mjs` starts only an isolated disposable protected host using a freshly prepared compatible bundled runtime (VAULTOR_BUILD_BUNDLE overrides the fixture bundle). It creates two notes and a private temporary data directory. Run with an interactive stdin, read its public address/port, and reverse that port with `adb -s emulator-5554 reverse tcp:<port> tcp:<port>`. Install `mobile/android/app/build/outputs/apk/androidTest/release/app-release-androidTest.apk`; run `adb -s emulator-5554 shell am instrument -w -e fixtureAddress https://127.0.0.1:<port> com.vaultor.app.test/androidx.test.runner.AndroidJUnitRunner` against a clean **disposable** app profile. The test emits only a public comparison code in logcat tag VaultorPrototypeTest. Match it before sending `{"approve":"<six digits>"}` to the fixture helper. This is actual host approval, not a TLS/access bypass. `{"readNote":true}` reports only this fixture's saved body/revision; `{"stop":true}` gracefully stops its owned host. Storage tests temporarily replace/restore the fixture app's encrypted local state; do not run against real data.

R1 checks use explicit ReaderUpgradeTest methods (seed against the previous APK before install-over; verify against the new APK) and ReaderUiTest after matching-code pairing. Older Prototype/Organization/Media editing instrumentation remains historical; do not run it as the reader acceptance suite. Always use disposable emulator state and explicit serials.

## Signing and future updates

Release signing is independent of desktop signing. Public certificate SHA-256: `af1123bd0be38ee48ce61b4f40f3667c4fe740910b64005d3d21dacd83de2567`; policy is in `mobile/release-trust.json`. The keystore and password are outside Git under the local toolchain's owner-restricted `signing` directory. An owner-restricted, byte-verified private backup exists at `C:\Users\Vaibhav\.vaultor-private\android-signing`; it is a separate path on the same laptop, **not** an off-device disaster backup. Loss of both copies prevents compatible upgrades. Never log/upload private files, replace the key or use template debug signing for published APKs. The checked-in template debug key is public development-only; debug uses a different application ID.

Release builds use VAULTOR_ANDROID_KEYSTORE and VAULTOR_ANDROID_KEY_PASSWORD environment values, read privately by Gradle. Increment versionCode for every new shipped APK; keep versionName/package/lock/Gradle consistent. Verify APK signature, package, version, minimum API and SHA-256 before publication. Publish an Android-only GitHub prerelease from a clean pushed immutable source tag, with verified APK/checksum and bounded compatibility notes. A source push, debug APK or draft release is not completed delivery.

Agents own each Android release. Complete the authorized sprint's installed-APK checks and update this guide, CODEBASE and `docs/android/releases/<version>.md`; commit/push the intended source and immutable `android/v<version>` tag. Build fresh from that tagged source, run `node mobile/scripts/verify-apk.mjs`, install the exact staged bytes in both emulator generations, then run `node mobile/scripts/publish-apk.mjs` for read-only preflight and again with `--publish`. It requires clean tagged/pushed source, original public signer/package policy and checksum, creates a prerelease draft, uploads APK/SHA256SUMS.txt/android-release.json, downloads and compares all assets, then publishes. Staged assets are downloaded independently to avoid the observed bulk-transfer stall; exact-byte checks remain mandatory. Existing assets are immutable: identical retries are accepted, differing bytes refused. Never move a published tag. Record actual final checksum/URL/results in a documentation-only follow-up. Desktop stable updater ignores this Android prerelease; no desktop installer is rebuilt for mobile-only changes.

The implemented updater uses credential-free official GitHub metadata, bounded private staging, apksig verification of the original signer/package/increasing versionCode and signed compatibility, followed by explicit Android installation permission and consent. Metadata/checksums alone never authorize installation. See [exports/connections](EXPORTS-AND-CONNECTIONS.md). Manual fallback: download the published APK and install over the existing app without uninstall/clear-data. Android16/API36+ is required.


## Focused verification

Use current reader/Review/import/export/source-boundary/update tests against disposable hosts and explicit emulator serials. Retired editing Prototype/Organization/Media instrumentation is historical and must not be used as current reader acceptance or weakened to permit old writes. Install-over checks seed nonempty protected state before upgrade and verify exact identities/bytes afterward. Test ordinary pinned approval, grant loss/replacement, uncertain delivery/process death and recovery independently of UI animation.

For the M26-C alpha.28 → alpha.29 transition, use `mobile/scripts/test-production-upgrade.mjs` with the exact published predecessor APK, the production APK, its instrumentation APK and a new emulator serial. Set `ANDROID_HOME` and `VAULTOR_BUILD_BUNDLE` to the SDK and verified original 0.27.0 Java host bundle. The script creates a disposable host and workspace, verifies the candidate through the predecessor app, and checks protected state after install-over and restart. Run on both API 36 and API 37. [M26-C qualification](../plans/VAULTOR-NEXT-M26-C.md).

test-reading.ps1 supports explicit emulator-5554/5556 and the disposable HTTPS reader fixture; -Install installs staged release/test APKs without clearing data, and -Stage all runs services, reading/media/journeys/cold restore/OS/reduced motion/legacy recovery. Build-release.ps1 checks TypeScript before original-key compilation and staged APK verification. [R6](../development/qualification/R6.md), [R7–R9](../development/qualification/R7-R9.md) and [R10](../development/qualification/R10.md) retain actual installed results and corrected failures. Versioned ledgers under releases/ describe that release or candidate only; old stop gates and editing UI are not current instructions.


### Synced Library release-mode qualification

Vaultor Android Next uses the same compile-time deployment pins as the [Windows setup contract](https://github.com/VaibhavPandit-09/vaultor-kb/blob/3ba5de6e873313c730710798999f31c8fb136693/docs/architecture/SYNCED-LIBRARY.md#setup-contract-for-android).

| Pin | Exact value required for an approved deployment |
| --- | --- |
| `VAULTOR_SYNC_GITHUB_CLIENT_ID` | Public client identifier of the dedicated GitHub App with device flow enabled |
| `VAULTOR_SYNC_GITHUB_ACCOUNT_ID` | Numeric GitHub user ID the grant must verify |
| `VAULTOR_SYNC_GITHUB_APP_ID` | Numeric ID of the dedicated GitHub App |
| `VAULTOR_SYNC_GITHUB_INSTALLATION_ID` | Numeric ID of the installation scoped to the selected public or private repository |
| `VAULTOR_SYNC_GITHUB_REPOSITORY_ID` | Immutable numeric repository ID |
| `VAULTOR_SYNC_GITHUB_REPOSITORY_NODE_ID` | GraphQL node ID of that same repository |

Build the ARM64 JNI library for `aarch64-linux-android` with Cargo `--locked --release --features github-sync`, then package `android-next` with `-PabiFilters=arm64-v8a -PvaultorSyncedLibraryFixture=false :app:assembleRelease`. Compile pins at the native Cargo step. Setup stays hidden and refuses to start unless all six pins are valid, the feature is compiled in and a local workspace lease is active. The native fixture feature explicitly disables live setup. The renderer cannot override the deployment or read a device code, access token or refresh token. The visible user code is distinct from the native device code. The GitHub App requires no reusable client secret on either client.

Owner-independent checks use `build_synced_library_release_gate.sh` with `arm64-v8a unconfigured` and `arm64-v8a configured`; the configured profile accepts only built-in compile-only identifiers. Both outputs are ordinary unsigned release-mode APKs. Package inspection checks the production application ID, ABI, JNI gate and configured write provider, and scans for known fixture-only endpoint and token literals. The installed guard test uses only the unconfigured APK and an ephemeral signer. The runner records the guest ABI list and native bridge before picking an installable ABI. ARM64 package inspection, any translated or x86_64 emulator launch, and a physical ARM64 launch are distinct evidence. Keep qualification APKs in the runner or private scratch space.

Before enabling live setup, coordinate one separately approved, disposable GitHub App installation and private Markdown repository with Windows. Use selected-repository access, Contents read/write and Metadata read. With the approved pins, test real device approval, account and installation binding, branch enumeration and ref revalidation, refresh rotation and grant revocation on both platforms. Exercise Android-to-Windows and Windows-to-Android edits against the same repository, verifying exact Markdown bytes, offline recovery, explicit Sync, no writes during Pull or reconnect, and visible conflicts under concurrent edits. Verify the Android production path on a physical ARM64 phone. The earlier disposable offline/restart and collision results remain evidence for those scenarios with synthetic GitHub replies.

### Scoped Synced Library preview

The Android implementation follows the Windows handoff at 3ba5de6e873313c730710798999f31c8fb136693. The metadata database retains root snapshots and records an exact folder per workspace, immutable repository and branch. Folder database names include SHA-256 of the UTF-8 path. The existing scope key isolates branches and repositories inside each file. Folder selection verifies the directory at the authorized head without fetching bodies. Search prefers protected drafts, then pending bytes, then the cached note. Only Sync publishes.

The native editor binds a random handle to the selected scope, local operation and reviewed snapshot. Resolving refreshes the branch before transactional comparison. A changed review is refused and reloaded. Discarding local bytes requires confirmation. Public and private repositories both require the same installation, immutable ID and write grant. The production destination remains controlled by the shared GitHub App contract. Disposable transport and pins remain qualification-only. Real cross-platform grants and packaged production acceptance are pending.
