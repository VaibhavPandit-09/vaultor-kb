#!/usr/bin/env bash
set -euo pipefail
: "${ANDROID_SDK_ROOT:?}"
dir=${1:?candidate directory}
source=${2:?product commit}
digest=${3:?approved unsigned APK SHA-256}
[[ $source =~ ^[a-f0-9]{40}$ && $digest =~ ^[a-f0-9]{64}$ ]]
apk="$dir/unsigned.apk"
test -f "$apk" && test ! -L "$apk"
test "$(cat "$dir/source-sha.txt")" = "$source"
test "$(cat "$dir/unsigned-sha256.txt")" = "$digest"
actual=$(sha256sum "$apk")
test "${actual%% *}" = "$digest"
tools="$ANDROID_SDK_ROOT/build-tools/36.0.0"
"$tools/zipalign" -c -P 16 4 "$apk"
if "$tools/apksigner" verify "$apk" >/dev/null 2>&1; then
    echo 'Expected an unsigned APK' >&2
    exit 1
fi
package=$("$tools/aapt" dump badging "$apk")
grep -Eq "^package: name='com[.]vaultor[.]app[.]next' versionCode='52' versionName='0[.]2[.]10' " <<< "$package"
grep -Fx "sdkVersion:'36'" <<< "$package"
grep -Fx "native-code: 'arm64-v8a'" <<< "$package"
if grep -Fq application-debuggable <<< "$package"; then exit 1; fi
printf 'Verified unsigned Android candidate source=%s sha256=%s version=0.2.10 versionCode=52 abi=arm64-v8a bytes=%s\n' \
    "$source" "$digest" "$(stat -c %s "$apk")"
