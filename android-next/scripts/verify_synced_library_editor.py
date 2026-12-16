"""Drive the installed Library/editor against disposable GitHub replies and a real offline guest."""
import hashlib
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

CACHE = "no_backup/github-library-fixture-cache." + hashlib.sha256(b"Journal").hexdigest() + ".sqlite"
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


def enter(value):
    device.tap(wait_for("class", "android.widget.EditText", enabled=True))
    time.sleep(0.7)
    device.adb("shell", "input", "text", value)
    field = wait_for("class", "android.widget.EditText", enabled=True)
    assert field.get("text") == value, (field.get("text"), value)
    if "mInputShown=true" in device.adb("shell", "dumpsys", "input_method"):
        device.adb("shell", "input", "keyevent", "KEYCODE_BACK")
        time.sleep(0.7)


def journal():
    click("Choose folder")
    wait_for("text", "Use repository root")
    enter("Journal")
    click("Select folder")
    wait_for("text", "Folder selected")
    wait_for("text", "Folder · Journal", contains=True)
    print("Confirmed exact Journal selection", flush=True)


def search(value):
    enter(value)
    click("Search offline")
    wait_for("text", "Clear search · " + value)
    wait_for("text", "Journal/plan.md", contains=True)
    shown = [n.get("text", "") for n in device.read_screen().iter("node")]
    assert not any(x in t for x in ("Journal-old", "control.md", "other.md") for t in shown)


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
    journal()
    wait_for("text", "Pull this branch to cache its notes.")
    assert not inspect(CACHE, "SELECT path FROM sync_library_notes")
    click("Pull branch")
    wait_for("text", "Branch pulled")
    assert sorted(inspect(CACHE,"SELECT path FROM sync_library_notes")) == [("Journal/other.md",),("Journal/plan.md",)]
    search("SyntheticJournalBody")
    device.tap(wait_for("text", "Journal/plan.md", contains=True, enabled=True))
    wait_for("text", "Cached Markdown")
    assert remote()["main"]["revision"] == 1
    network(False)
    try:
        edit(FIRST_EDIT)
        pending = queued()
        assert len(pending) == 1 and pending[0][1:4] == ("R_vaultor_disposable_notes", "main", "Journal/plan.md")
        assert FIRST_EDIT.encode() in pending[0][-1]
        before = device.adb("shell", "pidof", PACKAGE)
        assert before.isdigit()
        device.adb("shell", "am", "force-stop", PACKAGE)
        assert not device.adb("shell", f"pidof {PACKAGE} || true")
        open_library()
        after = device.adb("shell", "pidof", PACKAGE)
        assert after.isdigit() and after != before
        wait_for("text", "Selected branch · main")
        wait_for("text", "Folder · Journal")
        search(FIRST_EDIT)
        device.tap(wait_for("text", "Journal/plan.md", contains=True, enabled=True))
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
    click("Choose folder")
    click("Use repository root")
    wait_for("text", "Repository root")
    wait_for("text", "Pull this branch to cache its notes.")
    assert queued() == pending
    journal()
    select("review", "review")
    wait_for("text", "Repository root")
    click("Pull branch")
    wait_for("text", "Branch pulled")
    assert remote()["review"]["revision"] == 1 and queued() == pending
    assert not inspect("no_backup/github-library-fixture-cache.sqlite","SELECT path FROM sync_library_notes WHERE path LIKE '.github/%'")
    select("main (default)", "main")
    click("Pull branch")
    wait_for("text", "Branch pulled")
    assert remote()["main"]["revision"] == 1 and queued() == pending
    device.tap(wait_for("text", "Journal/plan.md", contains=True, enabled=True))
    initial = remote()
    click("Sync note")
    wait_for("text", "Sync confirmed")
    first_confirmed = remote()
    assert first_confirmed["main"]["revision"] == 2
    assert [k for k,v in initial["main"]["notes"].items() if first_confirmed["main"]["notes"][k]!=v] == ["Journal/plan.md"]
    assert first_confirmed["main"]["notes"]["Journal/plan.md"].encode() == pending[0][-1]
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
    click("Simulate competing edit")
    wait_for("text", "Competing fixture change saved")
    click("Keep local version")
    wait_for("text", "Review changed. Check both versions again.")
    wait_for("text", "# Competing fixture edit 4", contains=True)
    assert queued() == conflicting and remote()["main"]["revision"] == 4
    click("Keep local version")
    wait_for("text", "Local version queued. Sync to publish.")
    assert queued()[0][-1] == conflicting[0][-1] and remote()["main"]["revision"] == 4
    click("Sync note")
    wait_for("text", "Sync confirmed")
    assert not queued() and remote()["main"]["notes"]["Journal/plan.md"].encode() == conflicting[0][-1]
    edit("DiscardWithConfirmation")
    click("Simulate competing edit")
    wait_for("text", "Competing fixture change saved")
    click("Pull branch")
    wait_for("text", "Remote note changed")
    click("Use repository version")
    click("Cancel")
    assert queued() and remote()["main"]["revision"] == 6
    click("Use repository version")
    click("Discard local version")
    wait_for("text", "Repository version accepted")
    wait_for("text", "# Competing fixture edit 6", contains=True)
    assert not queued() and remote()["main"]["revision"] == 6
    print(json.dumps({
        "scoped_search_restart_and_control_exclusion": True,
        "stale_review_blocked_and_both_choices_verified": True,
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
    try:
        main(sys.argv[1])
    except AssertionError:
        # Only the synthetic emulator runs this script. Never report OAuth or input fields.
        labels = [n.get("text", "") for n in device.read_screen().iter("node")
                  if n.get("package") == PACKAGE and n.get("class") == "android.widget.TextView"]
        print([v for v in labels if v.startswith(("Folder", "Selected branch", "Select folder", "Repository root",
               "Enter an exact", "Could not", "The Synced Library", "Invalid GitHub", "GitHub access",
               "Branch pulled", "Review changed", "Sync", "Cached", "Pending", "Journal", "Remote", "Clear search"))])
        raise
