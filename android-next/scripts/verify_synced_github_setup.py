"""Exercise native OAuth, grant verification and paginated setup using only fixture responses."""
import hashlib
import json
import os
import re
import subprocess
import sys

from verify_synced_fixture_process import PACKAGE, click, device, wait_for

VAULT = "no_backup/github-setup-test-grants"


def grant():
    names = device.adb("shell", "run-as", PACKAGE, "ls", "-1", VAULT + "/").splitlines()
    assert len(names) == 1 and re.fullmatch(r"[0-9a-f]{64}\.sealed", names[0]), names
    data = subprocess.check_output(
        ["adb", "exec-out", "run-as", PACKAGE, "cat", f"{VAULT}/{names[0]}"], timeout=15
    )
    assert len(data) > 28
    assert all(item not in data for item in (b"ghu_setup", b"ghr_setup", b"fixture_setup_device"))
    return names[0], hashlib.sha256(data).hexdigest()


def no_grant():
    names = device.adb("shell", f"run-as {PACKAGE} ls -1 {VAULT}/ 2>/dev/null || true")
    assert not names, "A sealed grant remains"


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
    wait_for("text", "GitHub setup fixture", enabled=True)
    screen = device.read_screen()
    assert not any(node.get("text") == "GitHub Synced Library" for node in screen.iter("node"))
    click("GitHub setup fixture")
    click("Simulate wrong repository")
    click("Connect GitHub")
    wait_for("text", "GitHub did not grant access to the configured private repository.")
    no_grant()
    print("A mismatched repository failed before the grant was written.", flush=True)

    click("Restore fixture repository")
    click("Connect GitHub")
    wait_for("text", "GitHub connected")
    first = grant()
    click("Load branches")
    wait_for("text", "fixture-account/private-notes")
    wait_for("text", "main (default)", enabled=True)
    wait_for("text", "review", enabled=True)
    rotated = grant()
    assert rotated[0] == first[0] and rotated[1] != first[1]
    print("Loading the two-page catalog used the rotated, repository-verified grant.", flush=True)

    click("main (default)")
    wait_for("text", "Selected branch · main")
    click("Simulate deleted review branch")
    click("review")
    wait_for("text", "The selected branch is no longer available.")
    wait_for("text", "Selected branch · main")
    click("Restore fixture branch")
    click("review")
    wait_for("text", "Selected branch · review")

    files = device.adb("shell", f"run-as {PACKAGE} ls -1 no_backup")
    assert not any(line.startswith("synced-") and line.endswith(".sqlite") for line in files.splitlines())
    click("Disconnect GitHub")
    wait_for("text", "Connect GitHub", enabled=True)
    no_grant()
    print(json.dumps({
        "production_setup_hidden_without_native_pins": True,
        "wrong_repository_did_not_create_a_grant": True,
        "native_oauth_refresh_replaced_keystore_grant": True,
        "selected_account_and_private_repository_verified": True,
        "second_page_branch_visible": True,
        "deleted_branch_refused_and_previous_selection_preserved": True,
        "setup_created_no_synced_note_database_or_write": True,
        "disconnect_removed_grant": True,
        "network": "deterministic debug interceptor on the Android HTTPS request path",
    }))


if __name__ == "__main__":
    main(sys.argv[1])
