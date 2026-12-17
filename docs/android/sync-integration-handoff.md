# Android Synced Library integration handoff

This is a development record. It assigns no release number. Preserve the Android application ID, original signing certificate, minimum API 36, ARM64 and canonical Android-only update channel.

## Coverage boundary

The operator qualified Android f16e7b9510ba61640d44e950282abcacc4377911 with Windows 9a030f30a63897bec9d521f2765812886148565c on a selected repository. Android ran through ARM64 translation on API 36. The live run passed both directions, offline search and draft restart, explicit publication, competing-edit resolution and cached/queued recovery after a failed Pull. Sign-in required changing OLED to Light. A lost response after a successful remote write was **not tested live**. A failed read cannot establish that case. Keep the repository, live commit evidence and sign-in data private.

Android b010f4cb04d41dcea0bc93ffe2f26ed7eba9ffde changes only the approval UI, its surrounding text and surface colors, and documentation relative to that Android pin. The prior live run remains evidence for the unchanged sync engine. Record the two source pins separately. Never claim the production App or final package was used in that run.

## Inputs to review before dispatch

1. Coordinate the final source and unused version with the Android appearance lane. Read back the then-current public Android feed, tag, stock APK hash and certificate. Reconcile the version guards, What’s New, draft and baseline together. The existing code 45 review renderer has fixed earlier pins and must not be run unchanged.
2. One authorized administrator must provision or confirm a dedicated production GitHub App for both clients. Enable device flow and expiring user tokens. Grant only Contents read/write and Metadata read, with installations restricted to selected repositories. The confined build takes only VAULTOR_SYNC_GITHUB_PUBLIC_CLIENT_ID and VAULTOR_SYNC_GITHUB_PUBLIC_APP_ID. Keep the qualification installation separate. No client secret, installation token or private key is needed in Vaultor.
3. Independently review the private live receipt, its actual tested identities and the diff to the final source. Bind the final source, production public App pair, tested source, approval-screen evidence and actual scope of coverage in the reviewed integration record. Do not substitute the production App identity for the tested one. Verify the new deployment separately before promotion. Retain the approved digest of that exact evidence and the draft notes digest separately.
4. The corrected inactive manual schema uses source_sha for the final reviewed source and live_receipt_sha256 for the exact independently approved evidence. Leave both unset until reconciled. No historical or disposable APK hash is a dispatch input. Match the reviewed schema on registration and protected refs before dispatch.

## Staging and public verification

Build once in confinement. Verify the unsigned package and its configured provider. Qualify a disposable-signed copy. Check source, metadata and the retained unsigned bytes against the original SHA-256 after qualification and immediately before protected signing. Use only the same job’s qualified digest for signing.

Install the unmodified current public stock APK on a clean emulator. Seed disposable notes, settings and linked content. Upgrade in place to the exact held signed bytes. Check the certificate, version, restart, saved content, blank-title autosave, navigation, sign-in readability and selected accent. Verify draft privacy and exact readback. After separate publication authorization, verify the public APK anonymously against those bytes and the original signer. Switch the Android feed last. Reinstall the original stock APK on a fresh guest and use Settings through installer consent and restart. Recheck data and current-version behavior. Keep Windows Latest untouched.

## Installed approval checks

[Android 36 sign-in screen](https://github.com/VaibhavPandit-09/vaultor-kb/actions/runs/49987520120/job/154083015310) passed at 823568d84b0a05955da79ed319708c1dda9dcf4d. [Accent compatibility](https://github.com/VaibhavPandit-09/vaultor-kb/actions/runs/49987619884/job/154083336267) passed at b07aacc5f6a48e5a5b54730c3c2eede4b0894290 with the UI-only changes from 5b1c0caed7d4c8c5e169ff9e3f94e683d2513e81. Keep this overlay out of release inputs.

Both tests used the installed debug app on an x86_64 emulator with a synthetic approval response. They opened the normal Library route, measured code glyphs against the panel, checked that a long press offered Copy and cancelled authorization. Light measured 16.30 to 1, Dark 14.71 to 1 and OLED 17.91 to 1. Results held for Blue, Teal and Violet. These measurements cover rendered pixels and selection, not a physical panel or production login.
