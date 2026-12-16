"""Inspect the actual unsigned APK for the gated live JNI entry points and fixture isolation."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import subprocess
import tempfile
from zipfile import ZipFile

LIVE_JNI = b"Java_com_vaultor_next_nativebridge_VaultorRust_"
FIXTURE_MARKERS = (
    b"VaultorCompileOnlyAndroid", b"R_CompileOnlyAndroid", b"R_vaultor_public_notes",
    b"vaultor-fixture",
    b"VaultorSetupFixture",
    b"fixture_setup_device",
    b"ghu_setup_first",
    b"ghr_setup_first",
    b"ghu_disposable",
    b"ghr_disposable",
    b"R_vaultor_disposable_notes",
    b"https://example.invalid/graphql",
    b"github-library-fixture-remote.sqlite",
)
COMPILE_ONLY_PINS = (b"Iv23.syntheticAndroidPackage",)
GITHUB_URLS = (
    b"https://github.com/login/device/code",
    b"https://github.com/login/oauth/access_token",
    b"https://api.github.com/graphql",
)


def inspect(apk, abi, profile, ndk_bin, build_tools):
    with ZipFile(apk) as archive:
        names = archive.namelist()
        libraries = [name for name in names if name.startswith("lib/") and name.endswith(".so")]
        assert libraries and all(name.split("/")[1] == abi for name in libraries), libraries
        assert not any(re.match(r"META-INF/[^/]+\.(SF|RSA|DSA|EC)$", name, re.I) for name in names)
        with apk.open("rb") as stream:
            stream.seek(archive.start_dir - 16)
            assert stream.read(16) != b"APK Sig Block 42", "APK has a v2/v3 signing block"
        native = archive.read(f"lib/{abi}/libvaultor_android.so")
        dex = [archive.read(name) for name in names if re.fullmatch(r"classes\d*\.dex", name)]
        assert dex, "Missing executable DEX"
        for marker in FIXTURE_MARKERS:
            assert marker not in native and all(marker not in item for item in dex), marker
        for marker in COMPILE_ONLY_PINS:
            assert (marker in native) == (profile == "configured"), marker
            assert all(marker not in item for item in dex), "Deployment identifiers belong to native setup"
        for url in (*GITHUB_URLS, b"Load repositories", b"Search offline"):
            assert any(url in item for item in dex), url
        if profile == "configured":
            for marker in (b"createCommitOnBranch", b"selected-repository-v1", b"android_synced_folder"):
                assert marker in native, marker
        with tempfile.TemporaryDirectory() as work:
            binary = Path(work) / "libvaultor_android.so"
            binary.write_bytes(native)
            header = subprocess.check_output([ndk_bin / "llvm-readelf", "-h", binary])
            machine = b"AArch64" if abi == "arm64-v8a" else b"X86-64"
            assert machine in header, header
            exports = subprocess.check_output([ndk_bin / "llvm-nm", "-D", "--defined-only", binary])
            entry_points = {line.split()[-1] for line in exports.splitlines() if line.split()}
            for live in (b"nativeGitHubSetup", b"nativeGitHubSetupAvailable"):
                assert LIVE_JNI + live in entry_points, live
            for entry in (b"nativeGitHubSetupFixture", b"nativeGitHubAuthorizationFixture", b"nativeSyncedFixture"):
                assert LIVE_JNI + entry not in entry_points, entry

    badging = subprocess.check_output([build_tools / "aapt", "dump", "badging", apk], text=True)
    assert "package: name='com.vaultor.app.next'" in badging, badging.splitlines()[0]
    assert "application-debuggable" not in badging
    verify = subprocess.run([build_tools / "apksigner", "verify", apk], capture_output=True)
    assert verify.returncode != 0 and b"DOES NOT VERIFY" in verify.stderr + verify.stdout

    with apk.open("rb") as stream:
        digest = hashlib.file_digest(stream, "sha256").hexdigest()
    print(json.dumps({
        "abi": abi,
        "profile": profile,
        "application_id": "com.vaultor.app.next",
        "apk_sha256": digest,
        "unsigned": True,
        "debuggable": False,
        "native_setup_gate_present": True,
        "configured_native_write_provider_verified": profile == "configured",
        "native_fixture_exports_absent": True,
        "known_fixture_origins_and_credential_literals_absent": True,
        "compile_only_public_identifiers_present": profile == "configured",
    }))


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("apk", type=Path)
    parser.add_argument("abi", choices=("arm64-v8a", "x86_64"))
    parser.add_argument("profile", choices=("unconfigured", "configured"))
    parser.add_argument("ndk_bin", type=Path)
    parser.add_argument("build_tools", type=Path)
    inspect(**vars(parser.parse_args()))
