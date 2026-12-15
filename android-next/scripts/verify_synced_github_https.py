"""Exercise Android's native HTTPS failure handling from the installed Library fixture."""
import json
import os
import sys

from verify_synced_fixture_process import PACKAGE, click, device, wait_for
from verify_synced_github_fixture import state

MARKER = "AndroidHttpsBoundaryFixture"


def main(apk):
    assert os.environ.get("RUNNER_ENVIRONMENT") == "github-hosted"
    connected = [line.split() for line in device.adb("devices").splitlines()[1:] if line.strip()]
    assert len(connected) == 1 and connected[0][0].startswith("emulator-"), connected
    assert connected[0][1] == "device", connected
    os.environ["ANDROID_SERIAL"] = connected[0][0]
    assert f"package:{PACKAGE}" not in device.adb("shell", "pm", "list", "packages", PACKAGE).splitlines()
    device.PACKAGE = PACKAGE
    device.ACTIVITY = f"{PACKAGE}/com.vaultor.next.ui.MainActivity"
    device.install(apk)
    device.adb("shell", "wm", "size", "480x1800")
    device.adb("shell", "wm", "density", "160")
    device.launch()
    device.tap(wait_for("content-desc", "Library options", enabled=True))
    click("Synced Library GitHub fixture")
    wait_for("text", "Cached Markdown")

    original = state()
    assert original[0]["revision"] == 1
    device.tap(wait_for("class", "android.widget.EditText", enabled=True))
    device.adb("shell", "input", "text", MARKER)
    wait_for("text", "Unsaved editor changes")
    click("Save Markdown")
    wait_for("text", "Saved on this device · Pending sync")
    pending = state()
    assert pending[:2] == original[:2] and len(pending[2]) == 1
    _, edit = pending[2][0]
    assert MARKER.encode() in edit

    click("Simulate HTTPS interruption")
    wait_for("text", "Offline")
    wait_for("text", "Sync needs a retry")
    assert state() == pending
    click("Simulate reconnect")
    wait_for("text", "Online")

    click("Simulate HTTPS access denial")
    wait_for("text", "Reconnect required · Access revoked")
    wait_for("text", "Sync needs a retry")
    assert state() == pending
    click("Simulate reconnect")
    wait_for("text", "Online")

    failure = "The local fixture operation failed. Your saved content remains protected."
    click("Simulate HTTPS redirect")
    wait_for("text", failure)
    assert state() == pending
    click("Simulate oversized HTTPS response")
    wait_for("text", failure)
    assert state() == pending
    wait_for("text", MARKER, contains=True)
    click("Sync sample")
    wait_for("text", "Sync confirmed")
    confirmed = state()
    assert confirmed[0]["revision"] == 2
    assert confirmed[0]["notes"]["plan.md"].encode() == confirmed[1] == edit
    assert not confirmed[2] and confirmed[3] == 0
    print(json.dumps({
        "transport_interruption_preserved_cache_and_outbox": True,
        "http_401_preserved_cache_and_outbox": True,
        "redirect_response_refused": True,
        "unknown_length_over_limit_refused": True,
        "explicit_sync_after_faults_confirmed_exact_bytes": True,
        "fault_transport": "native HTTPS request and response handling with a debug-only interceptor",
    }))


if __name__ == "__main__":
    main(sys.argv[1])
