# Android Next test distribution

The Android Next testing identity is `com.vaultor.app.next`, with a minimum Android API of 36. The legacy companion identity `com.vaultor.app` has its own updater and is outside this test channel. Version 41 is reserved for the first UI-R2 candidate. Increment the code for each distributed APK and record the source revision and full APK digest.

## Signing and recovery

The release task emits an unsigned APK. The workflow uses a temporary PKCS12 signer only for its disposable proof and removes the proof APKs and credentials when it finishes. The emulator install uses `adb install -r` and checks a Library note created through the normal app UI. The separate ARM64 build is checked with Android SDK package, alignment, and signature tools. These checks exercise the mechanics of Android signing and upgrade eligibility.

Before creating the dedicated distribution key, establish an owner-controlled vault for an encrypted, exportable backup and a verified independent restore route. Use a dedicated protected Android signing environment with access limited to the authorized Android release workflow. Keep the signing password and backup in the authorized secret system. Pin only the public certificate SHA-256 digest in release provenance. Verify that a recovered backup produces that same digest before relying on it for updates. The current GitHub integration can inspect environment names but cannot list protected repository signing secrets. The only visible protected environment at the qualification checkpoint belongs to Windows.

## First install and later updates

The owner approved one clean first install for the dedicated identity. An update after that point uses the same Android package and signing certificate, a greater versionCode, and Android's normal install prompt. Provisioning the private HTTPS endpoint and qualifying the in-app path against it remain open. Before distributing a first build, demonstrate an in-app update to a second build on the same signer and assert that the first build's workspace survives the update. Keep the disposable install-over evidence separate from that qualification.

A private test channel needs an authenticated delivery endpoint whose readers are the authorized test audience and whose publication credentials stay outside the APK. Keep package, version, ABI, source SHA, digest and signer pin together in the update manifest. Verify HTTPS metadata, the APK digest and Android signature, and the installed package/certificate and version before launching the system installer.

The separate protected signing workflow is restricted to the Android development branch and uses `Vaultor_Android_Release`. Configure its branch policy before the workflow is approved. The PKCS#12 bytes go in `VAULTOR_ANDROID_KEYSTORE_B64` as single-line standard base64. Set `VAULTOR_ANDROID_KEYSTORE_PASSWORD` to the matching store/key password. The exact alias is `vaultor-android-release` and can be set as `VAULTOR_ANDROID_KEY_ALIAS`. Set `VAULTOR_ANDROID_SIGNER_SHA256` to the public certificate digest without colons. These values belong to the Android environment. Once recovery is confirmed, a branch push with `[android-test-sign]` explicitly requests the protected job. This also works while the workflow exists only on the Android branch. The workflow outputs provenance and discards its APK. Leave publication pending until the private destination and in-app update flow have been qualified.

## Disposable proof result

[Job 151098014254](https://github.com/VaibhavPandit-09/vaultor-kb/actions/runs/49118185483/job/151098014254) passed all 11 focused Android regressions at `7504ccecc4ebc332fcfe25fca84fef6771d7e3b6`. It manually installed the version 40 x86_64 release fixture, created Note 1 through the normal Library action, installed version 41 over it with the same disposable signer, and reopened the retained note. The same job built a non-debuggable, ARM64-only version 41 APK and verified its signature and alignment. Its SHA-256 was `fd72ee2833a036ac51b6f7cc80ca66db9e98b86af1962eddcf55fa9800ad7677`. The disposable certificate digest was `2164da26bb3929569ca5101ecf88bb45a75381967aec033598d4d2be23e8e2a8`. The [evidence archive](https://github.com/VaibhavPandit-09/vaultor-kb/actions/runs/49118185483/artifacts/16679737469) contains public package and certificate reports, APK digests, Android test XML and the retained-note check. The APKs were discarded with their temporary signing key. This establishes emulator install-over and ARM64 package verification. Private delivery, in-app update and ARM64 device installation remain open.

## In-app updater qualification

Configure the manifest address at build time with `-PvaultorTestUpdateManifest=https://…/manifest.json`. Android Next expects `applicationId`, `signerSha256`, `versionCode`, `versionName`, `minimumApi`, `abi`, `apk`, `size` and `sha256`. The APK must have a simple filename in the manifest's directory. The client uses HTTPS and rejects redirects. It verifies the staged APK's identity, installed signer, version, and supported JNI ABI before requesting Android's permission and installer consent. The host CI fixture exercises Settings, three refusal paths, and an update from version 40 to 41 with a disposable cert and signer. An opt-in `[android-updater-proof]` commit runs that scenario.

A separately controlled private HTTPS origin can serve both files behind a user-specific authentication system. The app currently supports a direct HTTPS endpoint without embedded credentials. An authenticated production feed requires an explicit choice of access mechanism and integration testing. No hosted delivery endpoint or credentials are assumed.


## Private delivery decision

A private HTTPS host reachable only through an authorized network is compatible with the current client using Android's system TLS trust. It can serve the small manifest and signed APK from the same directory without an app credential. A service reachable from the public internet needs explicit tester authentication and download authorization. That route requires a scoped sign-in integration. Use a new Android-only test origin within the chosen authorized service and keep the existing release feeds separate.

Set the Android protected environment variable `VAULTOR_ANDROID_TEST_UPDATE_MANIFEST_URL` to the approved manifest address before running the protected build. The workflow requires this variable and bakes the address into the app. The protected signer produces the update manifest and checks the package and signer, but publishes only provenance. Private distribution remains pending until a destination and its authorized publication path are established.

## In-app proof result

[Job 151130099661](https://github.com/VaibhavPandit-09/vaultor-kb/actions/runs/49129839498/job/151130099661) passed at `c201b88bc7d09a1cc4b2e512464cbcbf197b0603` on the hosted API 36 x86_64 emulator. The fixture manually installed version 40 and created Note 1 in Personal. From Settings → Test updates, Vaultor refused an older release, a mismatched APK digest and a different APK signer. It discovered and downloaded version 41 from a disposable HTTPS loopback origin, verified it, and opened Android’s standard installer. The test tapped Update, confirmed the installed package version was 41, opened the app from the installer’s completion screen, and reopened the seeded note in Personal.

The [raw artifact](https://github.com/VaibhavPandit-09/vaultor-kb/actions/runs/49129839498/artifacts/16682669890) includes both APK SHA-256 checksums, HTTP request results, consent and completion hierarchies, the retained-note hierarchy, and 11 passing Android regression cases. The disposable candidate SHA-256 was `280d999c3494daa4c589e1af22c04a28eb923e1326d018da23a87f3839758648`. This result qualifies the Settings → HTTPS → Android installer path for the disposable fixture. It leaves the owner’s protected signing setup, approved private delivery origin, signed phone APK and physical-device validation open.

## Android-only public release proposal

Use immutable tags named `android-next-v<major>.<minor>.<patch>`; the proposed first public build is `android-next-v0.2.0` with Android versionCode 42. The disposable 40/41 fixtures retain their existing version codes. Publish an Android release as non-latest and leave Windows tags, latest-release selection and update assets alone.

The Android channel manifest is proposed at `https://raw.githubusercontent.com/VaibhavPandit-09/vaultor-kb/refs/heads/release/android-next/android-update.json`. Publish the verified APK to its immutable Android tag before changing the Android manifest. The client derives the tagged APK URL from the manifest's stable Android version name. It allows one HTTPS redirect from that exact release route to GitHub's release asset CDN for the same repository ID. The manifest and private/loopback downloads do not follow redirects. Normal version, package, signer, size and digest checks still apply. No Android channel manifest, tag or APK is published by this change.
