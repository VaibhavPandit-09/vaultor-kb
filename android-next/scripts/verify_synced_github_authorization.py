"""Exercise the installed Library's mock device flow and real Android Keystore vault."""
import hashlib
import json
import os
import re
import subprocess
import sys

from verify_synced_fixture_process import PACKAGE, click, device, wait_for
from verify_synced_github_fixture import state

DATABASE = "no_backup/synced-github-auth-fixture.sqlite"
VAULT = "no_backup/synced-github-auth-fixture-grants"
MARKER = "AndroidDeviceAuthorizationFixture"


def cache():
    return state(DATABASE)


def grant():
    names = device.adb("shell", "run-as", PACKAGE, "ls", "-1", VAULT + "/").splitlines()
    assert len(names) == 1 and re.fullmatch(r"[0-9a-f]{64}\.sealed", names[0]), names
    contents = subprocess.check_output(
        ["adb", "exec-out", "run-as", PACKAGE, "cat", f"{VAULT}/{names[0]}"], timeout=15
    )
    assert len(contents) > 28
    assert all(value not in contents for value in (b"ghu_disposable", b"ghr_disposable", b"synthetic_device"))
    return names[0], hashlib.sha256(contents).hexdigest()


def no_grant():
    names = device.adb(
        "shell", f"run-as {PACKAGE} ls -1 {VAULT}/ 2>/dev/null || true"
    ).splitlines()
    assert not names, "A sealed grant file remains"


def open_fixture():
    device.launch()
    device.tap(wait_for("content-desc", "Library options", enabled=True))
    click("Synced Library GitHub authorization")


def begin():
    click("Connect GitHub fixture")
    wait_for("text", "DEMO-CODE")
    wait_for("text", "https://github.com/login/device")


def authorize():
    begin()
    click("Simulate device approval")
    wait_for("text", "GitHub fixture connected")


def restart():
    before = device.adb("shell", "pidof", PACKAGE)
    assert before.isdigit(), before
    device.adb("shell", "am", "force-stop", PACKAGE)
    assert not device.adb("shell", f"pidof {PACKAGE} || true")
    open_fixture()
    after = device.adb("shell", "pidof", PACKAGE)
    assert after.isdigit() and before != after, (before, after)
    return [int(before), int(after)]


def main(apk):
    assert os.environ.get("RUNNER_ENVIRONMENT") == "github-hosted"
    attached = [line.split() for line in device.adb("devices").splitlines()[1:] if line.strip()]
    assert len(attached) == 1 and attached[0][0].startswith("emulator-") and attached[0][1] == "device"
    os.environ["ANDROID_SERIAL"] = attached[0][0]
    assert f"package:{PACKAGE}" not in device.adb("shell", "pm", "list", "packages", PACKAGE).splitlines()
    device.PACKAGE = PACKAGE
    device.ACTIVITY = f"{PACKAGE}/com.vaultor.next.ui.MainActivity"
    device.install(apk)
    device.adb("shell", "wm", "size", "480x1800")
    device.adb("shell", "wm", "density", "160")
    open_fixture()

    begin()
    click("Cancel authorization")
    wait_for("text", "Authorization cancelled")
    no_grant()
    begin()
    click("Simulate device-code expiry")
    wait_for("text", "Device code expired")
    no_grant()
    print("Cancelled and expired attempts left no durable grant.", flush=True)

    authorize()
    wait_for("text", "Cached Markdown")
    original = cache()
    assert original[0]["revision"] == 1
    initial_grant = grant()
    device.tap(wait_for("class", "android.widget.EditText", enabled=True))
    device.adb("shell", "input", "text", MARKER)
    wait_for("text", "Unsaved editor changes")
    click("Save Markdown")
    wait_for("text", "Saved on this device · Pending sync")
    queued = cache()
    assert queued[:2] == original[:2] and len(queued[2]) == 1
    _, edit = queued[2][0]
    assert MARKER.encode() in edit

    first_restart = restart()
    wait_for("text", "GitHub fixture connected")
    wait_for("text", MARKER, contains=True)
    assert cache() == queued and grant() == initial_grant
    click("Refresh fixture grant")
    wait_for("text", "Grant refreshed")
    rotated = grant()
    assert rotated[0] == initial_grant[0] and rotated[1] != initial_grant[1]
    assert cache() == queued
    print("Actual process restart restored the sealed grant. Successful refresh replaced it without publishing.", flush=True)

    click("Simulate interrupted refresh")
    wait_for("text", "GitHub reconnect required")
    no_grant()
    assert cache() == queued
    second_restart = restart()
    wait_for("text", "GitHub reconnect required")
    wait_for("text", MARKER, contains=True)
    assert cache() == queued
    no_grant()

    authorize()
    assert cache() == queued
    click("Simulate grant revocation")
    wait_for("text", "GitHub access revoked")
    wait_for("text", MARKER, contains=True)
    no_grant()
    assert cache() == queued

    authorize()
    assert cache() == queued
    click("Sync sample")
    wait_for("text", "Sync confirmed")
    confirmed = cache()
    assert confirmed[0]["revision"] == 2
    assert confirmed[0]["notes"]["plan.md"].encode() == confirmed[1] == edit
    assert not confirmed[2] and confirmed[3] == 0
    print(json.dumps({
        "provider": "shared GitHub authorization state machine with synthetic OAuth and API replies",
        "credential_store": "Android Keystore backed app-private sealed store",
        "process_restarts": [first_restart, second_restart],
        "cancel_and_expiry_left_no_grant": True,
        "sealed_grant_restored_and_rotated": True,
        "interrupted_refresh_and_revocation_removed_grant_and_retained_exact_queue": True,
        "remote_revisions_after_reconnect_then_explicit_sync": [1, 2],
        "exact_markdown_confirmed": True,
    }))


if __name__ == "__main__":
    main(sys.argv[1])
