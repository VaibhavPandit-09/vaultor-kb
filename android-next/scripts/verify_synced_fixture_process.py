"""Exercise process death and idempotent replay through the disposable Android UI."""
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
import time
import xml.etree.ElementTree as ET

import verify_disposable_upgrade as device

PACKAGE = "com.vaultor.app.next.dev"
MARKER = "AndroidProcessReplayFixture"


def wait_for(attribute, value, *, enabled=False, contains=False):
    deadline = time.monotonic() + 45
    while time.monotonic() < deadline:
        try:
            screen = device.read_screen()
        except (subprocess.SubprocessError, ET.ParseError):
            time.sleep(0.5)
            continue
        for node in screen.iter("node"):
            actual = node.get(attribute, "")
            if node.get("package") != PACKAGE or (enabled and node.get("enabled") != "true"):
                continue
            if (value in actual if contains else value == actual):
                return node
        time.sleep(0.5)
    raise AssertionError(f"Missing Android fixture control: {value}")


def click(label):
    device.tap(wait_for("text", label, enabled=True))


def open_fixture():
    device.launch()
    device.tap(wait_for("content-desc", "Library options", enabled=True))
    click("Synced Library fixture")


def stop_and_reopen():
    before = device.adb("shell", "pidof", PACKAGE)
    assert before.isdigit(), before
    device.adb("shell", "am", "force-stop", PACKAGE)
    assert not device.adb("shell", f"pidof {PACKAGE} || true"), "Original process did not exit"
    open_fixture()
    after = device.adb("shell", "pidof", PACKAGE)
    assert after.isdigit() and after != before, (before, after)
    return [int(before), int(after)]


def state():
    # Only the opt-in fixture database is read. Fixture connections close after each UI command.
    data = subprocess.check_output([
        "adb", "exec-out", "run-as", PACKAGE, "cat", "no_backup/synced-library-fixture.sqlite",
    ], timeout=15)
    with tempfile.TemporaryDirectory() as directory:
        snapshot = Path(directory) / "fixture.sqlite"
        snapshot.write_bytes(data)
        with sqlite3.connect(snapshot.as_uri() + "?mode=ro", uri=True) as db:
            remote, = db.execute("SELECT snapshot FROM fixture_remote").fetchall()
            cached, = db.execute("SELECT markdown FROM sync_library_notes WHERE path='plan.md'").fetchall()
            queued = db.execute("SELECT operation, markdown FROM sync_library_outbox WHERE path='plan.md'").fetchall()
            drafts = db.execute("SELECT COUNT(*) FROM sync_library_drafts").fetchone()[0]
    return json.loads(remote[0]), cached[0], queued, drafts


def main(apk):
    assert os.environ.get("RUNNER_ENVIRONMENT") == "github-hosted"
    connected = [line.split()[0] for line in device.adb("devices").splitlines()[1:] if line.strip()]
    assert len(connected) == 1 and connected[0].startswith("emulator-"), connected
    assert f"package:{PACKAGE}" not in device.adb("shell", "pm", "list", "packages", PACKAGE).splitlines()
    device.PACKAGE = PACKAGE
    device.ACTIVITY = f"{PACKAGE}/com.vaultor.next.ui.MainActivity"
    device.install(apk)
    device.adb("shell", "wm", "size", "480x1600")
    device.adb("shell", "wm", "density", "160")

    open_fixture()
    wait_for("text", "Cached Markdown")
    baseline = state()
    assert baseline[0]["revision"] == 1 and not baseline[2] and baseline[3] == 0
    click("Simulate offline")
    wait_for("text", "Offline")
    device.tap(wait_for("class", "android.widget.EditText", enabled=True))
    device.adb("shell", "input", "text", MARKER)
    wait_for("text", "Unsaved editor changes")
    click("Save Markdown")
    wait_for("text", "Saved on this device · Pending sync")
    pending = state()
    assert pending[0]["revision"] == 1 and len(pending[2]) == 1
    operation, text = pending[2][0]
    assert MARKER.encode() in text and pending[1] == baseline[1]

    first_pids = stop_and_reopen()
    wait_for("text", MARKER, contains=True)
    wait_for("text", "Saved on this device · Pending sync")
    wait_for("text", "Offline")
    assert state()[2] == pending[2]

    click("Simulate reconnect")
    wait_for("text", "Online")
    click("Simulate expired authorization")
    wait_for("text", "Reconnect required · Authorization expired")
    click("Sync sample")
    wait_for("text", "Sync needs a retry")
    expired = state()
    assert expired[0]["revision"] == 1 and expired[0]["authorization_expired"]
    assert expired[1] == baseline[1] and expired[2] == [(operation, text)]

    click("Simulate reconnect")
    wait_for("text", "Online")
    click("Simulate lost confirmation")
    click("Sync sample")
    wait_for("text", "Sync needs a retry")
    ambiguous = state()
    assert ambiguous[0]["revision"] == 2 and ambiguous[0]["notes"]["plan.md"].encode() == text
    assert ambiguous[1] == baseline[1] and ambiguous[2] == [(operation, text)]

    second_pids = stop_and_reopen()
    wait_for("text", "Saved on this device · Pending sync")
    wait_for("text", MARKER, contains=True)
    assert state()[2] == [(operation, text)]
    click("Sync sample")
    wait_for("text", "Sync confirmed")
    confirmed = state()
    assert confirmed[0]["revision"] == 2 and confirmed[1] == text and not confirmed[2] and confirmed[3] == 0
    click("Sync sample")
    wait_for("text", "Cached Markdown")
    assert state() == confirmed
    print(json.dumps({
        "termination_pids": [first_pids, second_pids],
        "expired_authorization_preserved_cache_and_outbox": True,
        "upstream_revisions": [1, 2, 2],
        "operation_reconciled_after_lost_confirmation": True,
        "exact_bytes_preserved": True,
        "provider": "disposable SQLite fixture",
    }))


if __name__ == "__main__":
    main(sys.argv[1])
