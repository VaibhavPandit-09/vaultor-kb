"""Exercise Vaultor Settings and Android's installer on the hosted disposable emulator."""
import hashlib
import http.server
import json
import shutil
import ssl
import sys
import threading
import time
import xml.etree.ElementTree as ET
from pathlib import Path

from verify_disposable_upgrade import PACKAGE, adb, install, launch, read_screen, tap, version_code, wait_for

PORT = 38443


def await_node(finder, description):
    deadline = time.monotonic() + 45
    while time.monotonic() < deadline:
        root = read_screen()
        for node in root.iter("node"):
            if finder(node):
                return node
        time.sleep(0.5)
    ET.ElementTree(root).write("qualification/upgrade/last-screen.xml", encoding="utf-8")
    raise AssertionError(f"Missing UI control: {description}")


def can_install_toggle(node):
    return (
        node.get("package") == "com.android.settings"
        and node.get("checkable") == "true"
        and node.get("clickable") == "true"
        and any(child.get("text") == "Allow from this source" for child in node.iter("node"))
    )


def tap_text(text):
    tap(wait_for("text", text))


def update_entry():
    tap_text("Settings")
    for _ in range(5):
        for node in read_screen().iter("node"):
            if node.get("package") == PACKAGE and node.get("text") == "Test updates":
                tap(node)
                return
        adb("shell", "input", "swipe", "160", "525", "160", "210", "250")
    raise AssertionError("Test updates was not reachable in Settings")


def serve(folder, certificate, key):
    class Handler(http.server.SimpleHTTPRequestHandler):
        def __init__(self, *args, **kwargs):
            super().__init__(*args, directory=folder, **kwargs)

        def log_message(self, message, *args):
            print(message % args, flush=True)

    server = http.server.ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    tls.load_cert_chain(certificate, key)
    server.socket = tls.wrap_socket(server.socket, server_side=True)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server


def publish(fixture, apk, code, name, signer, mismatched=False):
    digest = hashlib.sha256(apk.read_bytes()).hexdigest()
    staging = fixture / "staged.apk"
    shutil.copyfile(apk, staging)
    staging.replace(fixture / "update.apk")
    data = {
        "applicationId": PACKAGE,
        "signerSha256": signer,
        "versionCode": code,
        "versionName": name,
        "minimumApi": 36,
        "abi": "x86_64",
        "apk": "update.apk",
        "size": apk.stat().st_size,
        "sha256": "0" * 64 if mismatched else digest,
    }
    manifest = fixture / "metadata.tmp"
    manifest.write_text(json.dumps(data))
    manifest.replace(fixture / "manifest.json")


SYSTEM_INSTALLERS = {
    "com.android.packageinstaller", "com.google.android.packageinstaller",
    "com.android.permissioncontroller", "com.google.android.permissioncontroller",
}


def reopen_after_install():
    # Let the package installer finish its result dialog before looking for workspace UI.
    time.sleep(2)
    root = read_screen()
    ET.ElementTree(root).write("qualification/upgrade/android-post-install.xml", encoding="utf-8")
    open_button = next(
        (node for node in root.iter("node")
         if node.get("package") in SYSTEM_INSTALLERS and node.get("text", "").casefold() == "open"),
        None,
    )
    if open_button is not None:
        tap(open_button)
        return
    adb("shell", "input", "keyevent", "KEYCODE_HOME")
    adb("shell", "am", "start", "-W", "-a", "android.intent.action.MAIN",
        "-c", "android.intent.category.LAUNCHER", "-n", f"{PACKAGE}/com.vaultor.next.ui.MainActivity")


def reopen_and_verify_note():
    reopen_after_install()
    # A reused task can be on Settings. Always enter Library via the normal navigation bar.
    tap(wait_for("text", "Library"))
    tap(await_node(lambda node: node.get("package") == PACKAGE and node.get("text") == "Note 1",
                   "Library note seeded before the update"))
    wait_for("text", "Note 1")
    ET.ElementTree(read_screen()).write("qualification/upgrade/retained-note.xml", encoding="utf-8")


def main(proof):
    proof = Path(proof)
    fixture = proof / "http"
    fixture.mkdir()
    signer = (proof / "baseline.fingerprint").read_text().strip()
    server = serve(fixture, proof / "tls.crt", proof / "tls.key")
    adb("reverse", f"tcp:{PORT}", f"tcp:{PORT}")
    try:
        assert "emulator" in adb("devices")
        install(str(proof / "baseline.apk"))
        assert version_code() == 40
        launch()
        tap(wait_for("content-desc", "New note"))
        wait_for("text", "Note 1")
        adb("shell", "input", "keyevent", "KEYCODE_BACK")
        wait_for("text", "Note 1")
        ET.ElementTree(read_screen()).write("qualification/upgrade/seed-note.xml", encoding="utf-8")
        update_entry()

        publish(fixture, proof / "baseline.apk", 40, "0.2.0-upgrade-fixture", signer)
        tap_text("Check for updates")
        wait_for("text", "No newer test build is available.")

        publish(fixture, proof / "candidate.apk", 41, "0.2.0-ui-r2", signer, mismatched=True)
        tap_text("Check for updates")
        tap_text("Download update")
        wait_for("text", "The APK does not match the update checksum.")

        publish(fixture, proof / "wrong-signer.apk", 41, "0.2.0-ui-r2", signer)
        tap_text("Check again")
        tap_text("Check for updates")
        tap_text("Download update")
        wait_for("text", "The APK signature does not match this app.")
        assert version_code() == 40

        publish(fixture, proof / "candidate.apk", 41, "0.2.0-ui-r2", signer)
        tap_text("Check again")
        tap_text("Check for updates")
        tap_text("Download update")
        wait_for("text", "APK verified. Ready for Android installer confirmation.")
        tap_text("Install verified update")
        toggle = await_node(
            can_install_toggle,
            "Android allow installs toggle",
        )
        if toggle.get("checked") != "true":
            tap(toggle)
        await_node(lambda node: can_install_toggle(node) and node.get("checked") == "true", "enabled Android installs toggle")
        adb("shell", "input", "keyevent", "KEYCODE_BACK")
        tap_text("Install verified update")
        confirm = await_node(
            lambda node: node.get("package") in SYSTEM_INSTALLERS
            and node.get("text", "").casefold() in ("update", "install"),
            "Android package installer confirmation",
        )
        assert version_code() == 40
        ET.ElementTree(read_screen()).write("qualification/upgrade/android-consent.xml", encoding="utf-8")
        tap(confirm)
        deadline = time.monotonic() + 45
        while version_code() != 41 and time.monotonic() < deadline:
            time.sleep(0.5)
        assert version_code() == 41
        Path("qualification/upgrade/installed-version-after-consent.txt").write_text("41\n")
        try:
            reopen_and_verify_note()
        except Exception:
            ET.ElementTree(read_screen()).write("qualification/upgrade/last-screen.xml", encoding="utf-8")
            foreground = adb("shell", "dumpsys", "activity", "activities")
            Path("qualification/upgrade/foreground.txt").write_text(foreground)
            raise
        result = {
            "package": PACKAGE,
            "baselineVersionCode": 40,
            "updatedVersionCode": 41,
            "origin": "HTTPS loopback with a disposable CA",
            "confirmation": "Android Package Installer button tapped through system UI",
            "retainedNote": "Note 1",
            "refused": ["older version", "wrong digest", "wrong APK signer"],
        }
        output = json.dumps(result, indent=2)
        Path("qualification/upgrade/in-app-result.json").write_text(output + "\n")
        print(output)
    finally:
        adb("reverse", "--remove", f"tcp:{PORT}")
        server.shutdown()


if __name__ == "__main__":
    main(sys.argv[1])
