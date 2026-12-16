"""Exercise native OAuth, grant verification and paginated setup using only fixture responses."""
import hashlib
import json
import os
import re
import subprocess
import sys

from verify_synced_fixture_process import PACKAGE, click, device, wait_for

VAULT = "no_backup/github-setup-test-grants"


def sealed_records():
    names = device.adb("shell", "run-as", PACKAGE, "ls", "-1", VAULT + "/").splitlines()
    records = {}
    for name in names:
        assert re.fullmatch(r"[0-9a-f]{64}\.sealed", name)
        data = subprocess.check_output(
            ["adb", "exec-out", "run-as", PACKAGE, "cat", f"{VAULT}/{name}"], timeout=15
        )
        assert len(data) > 28
        assert all(item not in data for item in (
            b"ghu_setup", b"ghr_setup", b"fixture_setup_device", b"fixture-owner", b"R_vaultor_"
        ))
        records[name] = hashlib.sha256(data).digest()
    return records


def verify_discovery():
    click("Connect GitHub")
    wait_for("text", "GitHub connected")
    first = sealed_records()
    assert len(first) == 1
    click("Load repositories")
    wait_for("text", "fixture-owner/public-notes · Public")
    rotated = sealed_records()
    assert first.keys() == rotated.keys() and first != rotated
    click("Remove write access")
    click("fixture-owner/private-notes · Private")
    wait_for("text", "Repository access changed. Reload repositories. Local edits are retained.")
    assert sealed_records() == rotated
    click("Restore write access")
    return next(iter(rotated))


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
    device.launch()
    device.tap(wait_for("content-desc", "Library options", enabled=True))
    click("GitHub Synced Library")
    credential = verify_discovery()
    click("Load repositories")
    click("fixture-owner/private-notes · Private")
    wait_for("text", "Repository selected")
    selected = sealed_records()
    assert len(selected) == 2 and credential in selected
    click("Load branches")
    wait_for("text", "fixture-owner/private-notes")
    wait_for("text", "main (default)", enabled=True)
    wait_for("text", "review", enabled=True)

    click("main (default)")
    wait_for("text", "Selected branch · main")
    click("Connection and branches")
    click("Simulate deleted review branch")
    click("review")
    wait_for("text", "The selected branch is no longer available.")
    wait_for("text", "Selected branch · main")
    click("Restore fixture branch")
    click("review")
    wait_for("text", "Selected branch · review")

    files = device.adb("shell", f"run-as {PACKAGE} ls -1 no_backup")
    assert "github-library-fixture-remote.sqlite" not in files.splitlines()
    click("Disconnect GitHub")
    wait_for("text", "Connect GitHub", enabled=True)
    del selected[credential]
    assert sealed_records() == selected
    print(json.dumps({
        "stale_choice_did_not_create_a_selection": True,
        "native_oauth_refresh_replaced_keystore_grant": True,
        "selected_account_and_private_repository_verified": True,
        "second_page_branch_visible": True,
        "deleted_branch_refused_and_previous_selection_preserved": True,
        "setup_initialized_no_remote_fixture_and_made_no_write": True,
        "disconnect_removed_credentials_only": True,
        "network": "deterministic debug interceptor on the Android HTTPS request path",
    }))


if __name__ == "__main__":
    main(sys.argv[1])
