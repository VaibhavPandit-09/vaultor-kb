"""Drive the installed Library/editor against disposable GitHub replies and a real offline guest."""
import json
import os
from pathlib import Path
import re
import sqlite3
import subprocess
import sys
import tempfile
import time

from verify_synced_fixture_process import PACKAGE, click, device, wait_for

CACHE = "no_backup/github-library-fixture-cache.sqlite"
REMOTE = "no_backup/github-library-fixture-remote.sqlite"
FIRST_EDIT = "LibraryOfflineRestartFixture"
SECOND_EDIT = "LibraryConflictingDraftFixture"


def inspect(path, query):
    data = subprocess.check_output(["adb", "exec-out", "run-as", PACKAGE, "cat", path], timeout=15)
    with tempfile.TemporaryDirectory() as directory:
        snapshot = Path(directory) / "snapshot.sqlite"
        snapshot.write_bytes(data)
        with sqlite3.connect(snapshot.as_uri() + "?mode=ro", uri=True) as db:
            return db.execute(query).fetchall()


def remote():
    return {
        branch: json.loads(value)
        for branch, value in inspect(REMOTE, "SELECT branch, payload FROM github_mock_branches")
    }


def queued():
    return inspect(CACHE, """
        SELECT s.workspace, s.repository_id, s.branch, q.path, q.operation, q.markdown
        FROM sync_library_outbox AS q JOIN sync_libraries AS s ON s.id = q.library_id
        ORDER BY s.workspace, s.repository_id, s.branch, q.path
    """)


def network(connected):
    if connected:
        device.adb("shell", "cmd", "connectivity", "airplane-mode", "disable")
        device.adb("shell", "svc", "wifi", "enable")
        device.adb("shell", "svc", "data", "enable")
    else:
        device.adb("shell", "cmd", "connectivity", "airplane-mode", "enable")
        device.adb("shell", "svc", "wifi", "disable")
        device.adb("shell", "svc", "data", "disable")
    pattern = r"Active default network:\s*" + (r"\d+" if connected else r"(?:none|null)")
    deadline = time.monotonic() + 50
    while time.monotonic() < deadline:
        if re.search(pattern, device.adb("shell", "dumpsys", "connectivity"), re.IGNORECASE):
            return
        time.sleep(1)
    raise AssertionError(f"Guest default network did not reach connected={connected}")


def open_library():
    device.launch()
    device.tap(wait_for("content-desc", "Library options", enabled=True))
    click("GitHub Synced Library")
    wait_for("text", "Synced notes")


def connect():
    click("Connect GitHub")
    wait_for("text", "GitHub connected")


def select(label, branch):
    click("Load branches")
    click(label)
    wait_for("text", f"Selected branch · {branch}")


def edit(marker):
    device.tap(wait_for("class", "android.widget.EditText", enabled=True))
    device.adb("shell", "input", "text", marker)
    wait_for("text", "Unsaved changes")
    click("Save Markdown")
    wait_for("text", "Saved on this device")
    wait_for("text", "Pending sync")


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
    open_library()
    connect()
    select("main (default)", "main")
    wait_for("text", "Pull this branch to cache its notes.")
    click("Pull branch")
    wait_for("text", "Branch pulled")
    device.tap(wait_for("text", "plan.md", contains=True, enabled=True))
    wait_for("text", "Cached Markdown")
    assert remote()["main"]["revision"] == 1
    network(False)
    try:
        edit(FIRST_EDIT)
        pending = queued()
        assert len(pending) == 1 and pending[0][1:4] == ("R_vaultor_disposable_notes", "main", "plan.md")
        assert FIRST_EDIT.encode() in pending[0][-1]
        before = device.adb("shell", "pidof", PACKAGE)
        assert before.isdigit()
        device.adb("shell", "am", "force-stop", PACKAGE)
        assert not device.adb("shell", f"pidof {PACKAGE} || true")
        open_library()
        after = device.adb("shell", "pidof", PACKAGE)
        assert after.isdigit() and after != before
        wait_for("text", "Selected branch · main")
        device.tap(wait_for("text", "plan.md", contains=True, enabled=True))
        wait_for("text", FIRST_EDIT, contains=True)
        assert queued() == pending and remote()["main"]["revision"] == 1
    finally:
        network(True)
    print("Actual guest network loss and a process restart preserved the exact queued edit.", flush=True)

    click("Back to Synced notes")
    click("Connection and branches")
    click("Disconnect GitHub")
    wait_for("text", "Connect GitHub")
    assert queued() == pending
    connect()
    assert remote()["main"]["revision"] == 1 and queued() == pending
    select("review", "review")
    click("Pull branch")
    wait_for("text", "Branch pulled")
    assert remote()["review"]["revision"] == 1 and queued() == pending
    select("main (default)", "main")
    click("Pull branch")
    wait_for("text", "Branch pulled")
    assert remote()["main"]["revision"] == 1 and queued() == pending
    device.tap(wait_for("text", "plan.md", contains=True, enabled=True))
    click("Sync note")
    wait_for("text", "Sync confirmed")
    first_confirmed = remote()
    assert first_confirmed["main"]["revision"] == 2
    assert first_confirmed["main"]["notes"]["plan.md"].encode() == pending[0][-1]
    assert first_confirmed["review"]["revision"] == 1 and not queued()
    print("Reconnect, selecting branches and Pull did not publish. Explicit Sync wrote only main.", flush=True)

    edit(SECOND_EDIT)
    conflicting = queued()
    assert len(conflicting) == 1 and SECOND_EDIT.encode() in conflicting[0][-1]
    click("Simulate competing edit")
    wait_for("text", "Competing fixture change saved")
    click("Pull branch")
    wait_for("text", "Remote note changed")
    wait_for("text", "Remote Markdown")
    wait_for("text", "# Competing fixture edit 3", contains=True)
    wait_for("text", SECOND_EDIT, contains=True)
    click("Sync note")
    wait_for("text", "Sync conflict. Review both versions.")
    assert queued() == conflicting and remote()["main"]["revision"] == 3
    assert remote()["review"] == first_confirmed["review"]
    print(json.dumps({
        "guest_default_network_removed_during_save_and_restart": True,
        "process_restart_pids": [int(before), int(after)],
        "disconnected_reattached_switched_branches_and_pulled_without_publication": True,
        "same_workspace_repository_branch_and_outbox_operation_retained": True,
        "remote_main_revisions_after_reconnect_and_explicit_sync": [1, 2],
        "remote_review_revision": 1,
        "competing_edit_and_local_markdown_both_visible": True,
        "conflicting_sync_preserved_exact_queue_without_publish": True,
    }))


if __name__ == "__main__":
    main(sys.argv[1])
