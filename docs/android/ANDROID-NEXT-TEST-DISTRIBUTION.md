# Android Next test distribution

The Android Next testing identity is `com.vaultor.app.next`, with a minimum Android API of 36. The legacy companion identity `com.vaultor.app` has its own updater and is outside this test channel. Version 41 is reserved for the first UI-R2 candidate. Increment the code for each distributed APK and record the source revision and full APK digest.

## Signing and recovery

The release task emits an unsigned APK. The workflow uses a temporary PKCS12 signer only for its disposable proof and removes the proof APKs and credentials when it finishes. The emulator install uses `adb install -r` and checks a Library note created through the normal app UI. The separate ARM64 build is checked with Android SDK package, alignment, and signature tools. These checks exercise the mechanics of Android signing and upgrade eligibility.

Before creating the dedicated distribution key, establish an owner-controlled vault for an encrypted, exportable backup and a verified independent restore route. Use a dedicated protected Android signing environment with access limited to the authorized Android release workflow. Keep the signing password and backup in the authorized secret system. Pin only the public certificate SHA-256 digest in release provenance. Verify that a recovered backup produces that same digest before relying on it for updates. The current GitHub integration can inspect environment names but cannot list protected repository signing secrets. The only visible protected environment at the qualification checkpoint belongs to Windows.

## First install and later updates

The owner approved one clean first install for the dedicated identity. An update after that point uses the same Android package and signing certificate, a greater versionCode, and Android's normal install prompt. The private HTTPS test endpoint and the in-app discovery, verified download, and installer flow remain to be provisioned and qualified. Before distributing a first build, demonstrate an in-app update to a second build on the same signer and assert that the first build's workspace survives the update. Keep the disposable install-over evidence separate from that qualification.

A private test channel needs an authenticated delivery endpoint whose readers are the authorized test audience and whose publication credentials stay outside the APK. Keep package, version, ABI, source SHA, digest and signer pin together in the update manifest. Verify HTTPS metadata, the APK digest and Android signature, and the installed package/certificate and version before launching the system installer.
