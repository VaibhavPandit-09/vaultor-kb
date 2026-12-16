#!/usr/bin/env bash
# Build a pinned release-mode qualification APK. This script only accepts disposable test pins.
set -euo pipefail

output_dir=${1:?output directory required}
abi=${2:?ABI required}
profile=${3:?profile required}
case "$abi" in
  arm64-v8a) target=aarch64-linux-android ;;
  x86_64) target=x86_64-linux-android ;;
  *) echo "Unsupported qualification ABI"; exit 1 ;;
esac

pins=(
  VAULTOR_SYNC_GITHUB_PUBLIC_CLIENT_ID
  VAULTOR_SYNC_GITHUB_PUBLIC_APP_ID
  VAULTOR_SYNC_GITHUB_CLIENT_ID
  VAULTOR_SYNC_GITHUB_ACCOUNT_ID
  VAULTOR_SYNC_GITHUB_APP_ID
  VAULTOR_SYNC_GITHUB_INSTALLATION_ID
  VAULTOR_SYNC_GITHUB_REPOSITORY_ID
  VAULTOR_SYNC_GITHUB_REPOSITORY_NODE_ID
)
unset "${pins[@]}"
case "$profile" in
  unconfigured)
    # Legacy private qualification pins alone must leave production disabled.
    export VAULTOR_SYNC_GITHUB_CLIENT_ID=VaultorCompileOnlyAndroid
    export VAULTOR_SYNC_GITHUB_ACCOUNT_ID=99100001
    export VAULTOR_SYNC_GITHUB_APP_ID=99100002
    export VAULTOR_SYNC_GITHUB_INSTALLATION_ID=99100003
    export VAULTOR_SYNC_GITHUB_REPOSITORY_ID=99100004
    export VAULTOR_SYNC_GITHUB_REPOSITORY_NODE_ID=R_CompileOnlyAndroid
    ;;
  configured)
    [[ "$abi" == arm64-v8a ]]
    export VAULTOR_SYNC_GITHUB_PUBLIC_CLIENT_ID=Iv23.syntheticAndroidPackage
    export VAULTOR_SYNC_GITHUB_PUBLIC_APP_ID=99100005
    ;;
  *) echo "Unsupported qualification profile"; exit 1 ;;
esac

ndk_bin="${ANDROID_SDK_ROOT:?}/ndk/${NDK_VERSION:-27.1.12297006}/toolchains/llvm/prebuilt/linux-x86_64/bin"
target_key=${target//-/_}
linker="$ndk_bin/${target}35-clang"
export "CARGO_TARGET_${target_key^^}_LINKER=$linker"
export "CC_${target_key}=$linker"
export "AR_${target_key}=$ndk_bin/llvm-ar"
export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-next/vaultor-android-jni/target}"

cargo +"${RUST_VERSION:-1.99.1}" build --locked --manifest-path next/vaultor-android-jni/Cargo.toml \
  --target "$target" --release --features github-sync
install -D "$CARGO_TARGET_DIR/$target/release/libvaultor_android.so" \
  "android-next/app/src/main/jniLibs/$abi/libvaultor_android.so"

"${VAULTOR_QUALIFICATION_GRADLE:-mobile/android/gradlew}" -p android-next --no-daemon \
  "-PabiFilters=$abi" -PvaultorSyncedLibraryFixture=false :app:assembleRelease
mkdir -p "$output_dir"
apk="$output_dir/$abi-$profile-unsigned.apk"
cp android-next/app/build/outputs/apk/release/app-release-unsigned.apk "$apk"
python3 android-next/scripts/inspect_synced_library_release.py "$apk" "$abi" "$profile" "$ndk_bin" \
  "$ANDROID_SDK_ROOT/build-tools/36.0.0"
