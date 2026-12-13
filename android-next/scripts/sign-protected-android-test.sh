#!/usr/bin/env bash
# Protected environment only. The signed APK and keystore are never uploaded by this verifier.
set -euo pipefail
: "${RUNNER_TEMP:?}" "${GITHUB_SHA:?}"
: "${VAULTOR_ANDROID_KEYSTORE_B64:?Missing Android environment secret}"
: "${VAULTOR_ANDROID_KEYSTORE_PASSWORD:?Missing Android environment secret}"
: "${VAULTOR_ANDROID_KEY_ALIAS:?Missing Android key alias}"
: "${VAULTOR_ANDROID_SIGNER_SHA256:?Missing public Android certificate digest}"
test "${RUNNER_ENVIRONMENT:-}" = github-hosted
test "${GITHUB_REF:-}" = refs/heads/codex/vaultor-android-next
test "$VAULTOR_ANDROID_KEY_ALIAS" = vaultor-android-release
expected_fingerprint=${VAULTOR_ANDROID_SIGNER_SHA256,,}
[[ "$expected_fingerprint" =~ ^[a-f0-9]{64}$ ]]
test "$(cat "$RUNNER_TEMP/signing-input/source-sha.txt")" = "$GITHUB_SHA"

umask 077
signing_dir=$(mktemp -d "$RUNNER_TEMP/vaultor-android-protected.XXXXXXXX")
trap 'rm -rf -- "$signing_dir"' EXIT
printf '%s' "$VAULTOR_ANDROID_KEYSTORE_B64" | base64 --decode > "$signing_dir/key.p12"
unset VAULTOR_ANDROID_KEYSTORE_B64
cert=$(keytool -exportcert -storetype PKCS12 -keystore "$signing_dir/key.p12"   -alias "$VAULTOR_ANDROID_KEY_ALIAS" -storepass:env VAULTOR_ANDROID_KEYSTORE_PASSWORD | sha256sum)
test "${cert%% *}" = "$expected_fingerprint"

tools="$RUNNER_TEMP/vaultor-android-sdk/build-tools/36.0.0"
apk="$signing_dir/vaultor-android-next.apk"
"$tools/apksigner" sign --ks "$signing_dir/key.p12" --ks-type PKCS12   --ks-key-alias "$VAULTOR_ANDROID_KEY_ALIAS" --ks-pass env:VAULTOR_ANDROID_KEYSTORE_PASSWORD   --key-pass env:VAULTOR_ANDROID_KEYSTORE_PASSWORD --out "$apk"   "$RUNNER_TEMP/signing-input/unsigned.apk"

provenance="$RUNNER_TEMP/android-provenance"
mkdir -p "$provenance"
"$tools/apksigner" verify --verbose --print-certs "$apk" > "$signing_dir/certificate.txt"
mapfile -t signers < <(sed -n 's/^Signer #[0-9]* certificate SHA-256 digest: //p' "$signing_dir/certificate.txt")
test "${#signers[@]}" -eq 1
test "${signers[0]}" = "$expected_fingerprint"
printf '%s\n' "$expected_fingerprint" > "$provenance/signer-sha256.txt"
"$tools/aapt" dump badging "$apk" > "$provenance/package.txt"
"$tools/zipalign" -c -P 16 4 "$apk"
python3 - "$provenance/package.txt" "$apk" "$expected_fingerprint" "$GITHUB_SHA" <<'PY' > "$provenance/manifest.json"
import hashlib, json, re, sys
from pathlib import Path

info, apk, signer, source = sys.argv[1:]
badging = Path(info).read_text()
match = re.search(r"package: name='com\.vaultor\.app\.next' versionCode='(\d+)' versionName='([^']+)'", badging)
assert match and int(match[1]) >= 41
assert "application-debuggable" not in badging
assert "sdkVersion:'36'" in badging
assert "native-code: 'arm64-v8a'" in badging.splitlines()
with open(apk, 'rb') as binary:
    checksum = hashlib.file_digest(binary, 'sha256').hexdigest()
print(json.dumps({
    'applicationId': 'com.vaultor.app.next',
    'versionCode': int(match[1]),
    'versionName': match[2],
    'minimumApi': 36,
    'abi': 'arm64-v8a',
    'sourceSha': source,
    'apk': Path(apk).name,
    'sha256': checksum,
    'size': Path(apk).stat().st_size,
    'signerSha256': signer,
    'distribution': 'withheld',
}, indent=2))
PY
