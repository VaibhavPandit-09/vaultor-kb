#!/usr/bin/env bash
# Run only on the disposable CI runner. APKs and credentials stay in RUNNER_TEMP.
set -euo pipefail
: "${RUNNER_TEMP:?}" "${ANDROID_SDK_ROOT:?}" "${GITHUB_SHA:?}"
test "${RUNNER_ENVIRONMENT:-}" = github-hosted
test "$(git rev-parse HEAD)" = "$GITHUB_SHA"

proof=$(mktemp -d "$RUNNER_TEMP/vaultor-next-signing.XXXXXXXX")
trap 'rm -rf -- "$proof"' EXIT
umask 077
export VAULTOR_APK_PROOF_PASSWORD
VAULTOR_APK_PROOF_PASSWORD=$(openssl rand -hex 32)
keytool -genkeypair -alias qualification-only -keyalg RSA -keysize 3072 -validity 3   -dname 'CN=Vaultor Next disposable qualification' -storetype PKCS12   -storepass:env VAULTOR_APK_PROOF_PASSWORD -keystore "$proof/disposable.p12" >/dev/null 2>&1

tools="$ANDROID_SDK_ROOT/build-tools/36.0.0"
release=android-next/app/build/outputs/apk/release/app-release-unsigned.apk

build_and_check() {
  local abi=$1 code=$2 label=$3
  shift 3
  mobile/android/gradlew -p android-next --no-daemon -PabiFilters="$abi" "$@" :app:assembleRelease
  local apk="$proof/$label.apk"
  "$tools/apksigner" sign --ks "$proof/disposable.p12" --ks-key-alias qualification-only     --ks-pass env:VAULTOR_APK_PROOF_PASSWORD --out "$apk" "$release"
  "$tools/apksigner" verify --verbose --print-certs "$apk" > "qualification/upgrade/$label-certificate.txt"
  local signer
  signer=$(sed -n 's/^Signer #1 certificate SHA-256 digest: //p' "qualification/upgrade/$label-certificate.txt")
  test "${#signer}" -eq 64
  "$tools/aapt" dump badging "$apk" > "qualification/upgrade/$label-package.txt"
  local package_info="qualification/upgrade/$label-package.txt"
  grep -F "package: name='com.vaultor.app.next' versionCode='$code'" "$package_info"
  grep -Fx "native-code: '$abi'" "$package_info"
  if grep -Fq application-debuggable "$package_info"; then
    echo 'Release proof unexpectedly built a debuggable APK' >&2
    exit 1
  fi
  "$tools/zipalign" -c -P 16 4 "$apk"
  (cd "$proof" && sha256sum "$label.apk") >> qualification/upgrade/apk-sha256.txt
  printf '%s\n' "$signer" > "$proof/$label.fingerprint"
}

mkdir -p qualification/upgrade
git rev-parse HEAD > qualification/upgrade/source-sha.txt
printf '%s\n' 'Disposable signer. APKs are not retained or distributed.' > qualification/upgrade/scope.txt
if [[ "${VAULTOR_UPDATE_UI_PROOF:-}" == true ]]; then
  openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj '/CN=127.0.0.1'     -addext 'subjectAltName = IP:127.0.0.1' -keyout "$proof/tls.key" -out "$proof/tls.crt" >/dev/null 2>&1
  fixture_ca=$(openssl x509 -in "$proof/tls.crt" -outform DER | base64 -w0)
  fixture=("-PvaultorTestUpdateManifest=https://127.0.0.1:38443/manifest.json" "-PvaultorDisposableUpdaterCa=$fixture_ca")
  build_and_check x86_64 40 baseline -PvaultorDisposableBaseline=true "${fixture[@]}"
  build_and_check x86_64 41 candidate "${fixture[@]}"
  cmp "$proof/baseline.fingerprint" "$proof/candidate.fingerprint"
  keytool -genkeypair -alias wrong-signer -keyalg RSA -keysize 3072 -validity 1     -dname 'CN=Wrong disposable signer fixture' -storetype PKCS12     -storepass:env VAULTOR_APK_PROOF_PASSWORD -keystore "$proof/wrong.p12" >/dev/null 2>&1
  "$tools/apksigner" sign --ks "$proof/wrong.p12" --ks-key-alias wrong-signer     --ks-pass env:VAULTOR_APK_PROOF_PASSWORD --out "$proof/wrong-signer.apk" "$release"
  python3 android-next/scripts/verify-in-app-update.py "$proof" | tee qualification/upgrade/in-app-console.txt
  exit
fi

build_and_check x86_64 40 baseline -PvaultorDisposableBaseline=true
build_and_check x86_64 41 candidate
cmp "$proof/baseline.fingerprint" "$proof/candidate.fingerprint"
python3 android-next/scripts/verify-disposable-upgrade.py "$proof/baseline.apk" "$proof/candidate.apk" | tee qualification/upgrade/in-place-result.json

rustup target add --toolchain "$RUST_VERSION" aarch64-linux-android
ndk_bin="$ANDROID_SDK_ROOT/ndk/$NDK_VERSION/toolchains/llvm/prebuilt/linux-x86_64/bin"
export CARGO_TARGET_AARCH64_LINUX_ANDROID_LINKER="$ndk_bin/aarch64-linux-android35-clang"
export CC_aarch64_linux_android="$CARGO_TARGET_AARCH64_LINUX_ANDROID_LINKER"
export AR_aarch64_linux_android="$ndk_bin/llvm-ar"
cargo +"$RUST_VERSION" build --locked --manifest-path next/vaultor-android-jni/Cargo.toml --target aarch64-linux-android --release 2>&1 | tee qualification/upgrade/arm64-jni-build.txt
install -D next/vaultor-android-jni/target/aarch64-linux-android/release/libvaultor_android.so android-next/app/src/main/jniLibs/arm64-v8a/libvaultor_android.so
build_and_check arm64-v8a 41 phone-candidate
cmp "$proof/candidate.fingerprint" "$proof/phone-candidate.fingerprint"
