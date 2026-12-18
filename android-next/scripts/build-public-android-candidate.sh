#!/usr/bin/env bash
# Run on the hosted runner, before injecting any production credentials.
set -euo pipefail
: "${RUNNER_TEMP:?}" "${ANDROID_SDK_ROOT:?}" "${JAVA_HOME:?}"
# Only the reviewed public App configuration enters the no-credentials build.
: "${VAULTOR_SYNC_GITHUB_PUBLIC_CLIENT_ID:?public GitHub App client ID required}"
: "${VAULTOR_SYNC_GITHUB_PUBLIC_APP_ID:?numeric GitHub App ID required}"
: "${VAULTOR_SYNC_GITHUB_PUBLIC_APP_SLUG:?public GitHub App installation slug required}"
[[ $VAULTOR_SYNC_GITHUB_PUBLIC_CLIENT_ID =~ ^[a-zA-Z0-9._-]{1,128}$ ]]
[[ $VAULTOR_SYNC_GITHUB_PUBLIC_APP_ID =~ ^[1-9][0-9]{0,17}$ ]]
[[ $VAULTOR_SYNC_GITHUB_PUBLIC_APP_SLUG =~ ^[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?$ ]]
source_sha=${1:?exact source SHA}
out=${2:?private host output directory}
[[ $source_sha =~ ^[a-f0-9]{40}$ ]]
test "$(git rev-parse HEAD)" = "$source_sha"
test ! -e "$out"
umask 077
mkdir "$out"
work=$(mktemp -d "$RUNNER_TEMP/android-build.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
git archive --format=tar "$source_sha" > "$work/source.tar"
chmod 444 "$work/source.tar"

# Build the tooling image without product source, runner mounts or credentials.
docker build --tag vaultor-android-candidate - <<'DOCKERFILE'
FROM ubuntu@sha256:b7521181b30c566b297c6b60a0a59124213353c05552c67c76285ffef2866486
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
    ca-certificates clang libclang-dev cmake curl git make pkg-config python3 unzip zip libssl-dev zlib1g-dev \
    && rm -rf /var/lib/apt/lists/*
DOCKERFILE

java_cacerts=$(readlink -f "$JAVA_HOME/lib/security/cacerts")
test -s "$java_cacerts"
node_home=$(dirname "$(dirname "$(readlink -f "$(command -v node)")")")
rustup_home=${RUSTUP_HOME:-$HOME/.rustup}
cargo_home=${CARGO_HOME:-$HOME/.cargo}
mkdir "$work/output"
docker run --rm -i --cap-drop ALL --security-opt no-new-privileges \
    --env VAULTOR_SYNC_GITHUB_PUBLIC_CLIENT_ID --env VAULTOR_SYNC_GITHUB_PUBLIC_APP_ID --env VAULTOR_SYNC_GITHUB_PUBLIC_APP_SLUG \
    --user "$(id -u):$(id -g)" \
    --mount "type=bind,src=$work/source.tar,dst=/source.tar,readonly" \
    --mount "type=bind,src=$work/output,dst=/output" \
    --mount "type=bind,src=$ANDROID_SDK_ROOT,dst=/tools/android,readonly" \
    --mount "type=bind,src=$JAVA_HOME,dst=/tools/java,readonly" \
    --mount "type=bind,src=$java_cacerts,dst=/tools/cacerts,readonly" \
    --mount "type=bind,src=$node_home,dst=/tools/node,readonly" \
    --mount "type=bind,src=$rustup_home,dst=/tools/rustup,readonly" \
    --mount "type=bind,src=$cargo_home/bin,dst=/tools/rust-bin,readonly" \
    vaultor-android-candidate bash -seuo pipefail <<'BUILD'
export HOME=/tmp/vaultor-home
export JAVA_TOOL_OPTIONS=-Djavax.net.ssl.trustStore=/tools/cacerts
export JAVA_HOME=/tools/java ANDROID_HOME=/tools/android ANDROID_SDK_ROOT=/tools/android
export RUSTUP_HOME=/tools/rustup CARGO_HOME="$HOME/.cargo" GRADLE_USER_HOME="$HOME/.gradle"
export PATH="$JAVA_HOME/bin:/tools/node/bin:/tools/rust-bin:$PATH"
mkdir -p "$HOME" /tmp/vaultor-source
cd /tmp/vaultor-source
tar xf /source.tar
bash mobile/android/gradlew --version
npm ci --prefix mobile --no-audit --no-fund
node android-next/editor/test-editor.mjs
ndk_bin="$ANDROID_SDK_ROOT/ndk/27.1.12297006/toolchains/llvm/prebuilt/linux-x86_64/bin"
export CARGO_TARGET_AARCH64_LINUX_ANDROID_LINKER="$ndk_bin/aarch64-linux-android35-clang"
export CC_aarch64_linux_android="$CARGO_TARGET_AARCH64_LINUX_ANDROID_LINKER"
export AR_aarch64_linux_android="$ndk_bin/llvm-ar"
cargo +1.99.1 build --locked --manifest-path next/vaultor-android-jni/Cargo.toml --target aarch64-linux-android --release --features github-sync
install -D next/vaultor-android-jni/target/aarch64-linux-android/release/libvaultor_android.so \
    android-next/app/src/main/jniLibs/arm64-v8a/libvaultor_android.so
bash mobile/android/gradlew -p android-next --no-daemon -PabiFilters=arm64-v8a -PvaultorAndroidRelease=true -PvaultorSyncedLibraryFixture=false \
    -PvaultorTestUpdateManifest=https://raw.githubusercontent.com/VaibhavPandit-09/vaultor-kb/refs/heads/release/android-next/android-update.json \
    :app:assembleRelease
install -m 600 android-next/app/build/outputs/apk/release/app-release-unsigned.apk /output/unsigned.apk
BUILD

candidate="$work/output/unsigned.apk"
test -f "$candidate" && test ! -L "$candidate"
test "$(stat -c %h "$candidate")" = 1
test "$(stat -c %s "$candidate")" -le 268435456
# Ensure the release JNI, rather than a stub or qualification provider, was packaged.
python3 - "$candidate" <<'CHECK'
from zipfile import ZipFile
import os, sys
with ZipFile(sys.argv[1]) as apk:
    native = apk.read("lib/arm64-v8a/libvaultor_android.so")
    for required in (os.environ["VAULTOR_SYNC_GITHUB_PUBLIC_CLIENT_ID"].encode(),
                     os.environ["VAULTOR_SYNC_GITHUB_PUBLIC_APP_SLUG"].encode(),
                     b"nativeGitHubSetupAvailable", b"selected-repository-v1", b"createCommitOnBranch"):
        if required not in native:
            sys.exit("Missing release GitHub configuration or provider")
    for denied in (b"nativeGitHubSetupFixture", b"nativeSyncedFixture", b"nativeGitHubAuthorizationFixture"):
        if denied in native:
            sys.exit("Unexpected qualification export")
CHECK
install -m 600 "$candidate" "$out/unsigned.apk"
printf '%s\n' "$source_sha" > "$out/source-sha.txt"
sha256sum "$out/unsigned.apk" | cut -d ' ' -f 1 > "$out/unsigned-sha256.txt"
