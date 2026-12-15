"""Drive Android Library through the shared GitHub protocol and disposable HTTP replies."""
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile

from verify_synced_fixture_process import PACKAGE, click, device, wait_for

MARKER = "AndroidGithubOfflineFixture"
DATABASE = "no_backup/synced-library-github-fixture.sqlite"


def state(database=DATABASE):
    data = subprocess.check_output(
        ["adb", "exec-out", "run-as", PACKAGE, "cat", database], timeout=15
    )
    with tempfile.TemporaryDirectory() as directory:
        snapshot = Path(directory) / "fixture.sqlite"
        snapshot.write_bytes(data)
        with sqlite3.connect(snapshot.as_uri() + "?mode=ro", uri=True) as db:
            (remote,), = db.execute(
                "SELECT payload FROM github_mock_branches WHERE branch='main'"
            ).fetchall()
            (cached,), = db.execute(
                "SELECT markdown FROM sync_library_notes WHERE path='plan.md'"
            ).fetchall()
            queued = db.execute(
                "SELECT operation, markdown FROM sync_library_outbox WHERE path='plan.md'"
            ).fetchall()
            (drafts,) = db.execute("SELECT COUNT(*) FROM sync_library_drafts").fetchone()
    return json.loads(remote), cached, queued, drafts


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
    device.adb("shell", "wm", "size", "480x1600")
    device.adb("shell", "wm", "density", "160")

    device.launch()
    device.tap(wait_for("content-desc", "Library options", enabled=True))
    click("Synced Library GitHub fixture")
    wait_for("text", "Cached Markdown")
    original = state()
    assert original[0]["revision"] == 1 and not original[2] and original[3] == 0
    assert original[1] == original[0]["notes"]["plan.md"].encode()
    print("Library opened the GitHub fixture and cached the pinned mock branch.", flush=True)

    click("Simulate offline")
    wait_for("text", "Offline")
    device.tap(wait_for("class", "android.widget.EditText", enabled=True))
    device.adb("shell", "input", "text", MARKER)
    wait_for("text", "Unsaved editor changes")
    click("Save Markdown")
    wait_for("text", "Saved on this device · Pending sync")
    pending = state()
    assert pending[:2] == original[:2] and len(pending[2]) == 1
    _, edit = pending[2][0]
    assert MARKER.encode() in edit
    click("Sync sample")
    wait_for("text", "Sync needs a retry")
    assert state() == pending

    click("Simulate reconnect")
    wait_for("text", "Online")
    assert state() == pending
    click("Simulate access revocation")
    wait_for("text", "Reconnect required · Access revoked")
    assert state() == pending
    click("Simulate reconnect")
    wait_for("text", "Online")
    assert state() == pending
    print("Offline Save, failed pull, revoked access, and reconnect preserved the exact outbox operation.", flush=True)

    click("Simulate lost confirmation")
    click("Sync sample")
    wait_for("text", "Sync needs a retry")
    ambiguous = state()
    assert ambiguous[0]["revision"] == 2
    assert ambiguous[0]["notes"]["plan.md"].encode() == edit
    assert ambiguous[0]["notes"]["checklist.md"] == original[0]["notes"]["checklist.md"]
    assert ambiguous[1:] == pending[1:]
    # This reply is ambiguous, while the connection remains online. The next
    # explicit Sync must pull and acknowledge the already applied operation.
    wait_for("text", "Online")
    click("Sync sample")
    wait_for("text", "Sync confirmed")
    confirmed = state()
    assert confirmed[0] == ambiguous[0] and confirmed[1] == edit
    assert not confirmed[2] and confirmed[3] == 0
    click("Sync sample")
    wait_for("text", "Cached Markdown")
    assert state() == confirmed
    print(json.dumps({
        "provider": "shared GitHub adapter with deterministic GraphQL HTTP replies",
        "offline_and_revoked_access_preserved_outbox": True,
        "reconnect_did_not_publish": True,
        "upstream_revisions": [1, 2, 2],
        "lost_reply_reconciled_without_duplicate_commit": True,
        "exact_markdown_bytes_and_unrelated_note_preserved": True,
    }))


if __name__ == "__main__":
    main(sys.argv[1])
