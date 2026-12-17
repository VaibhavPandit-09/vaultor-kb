"""Disposable-signer stock build 44 to Appearance build 46 upgrade."""
import re
import subprocess
import sys
import time
import xml.etree.ElementTree as ET

PACKAGE = "com.vaultor.app.next"
ACTIVITY = f"{PACKAGE}/com.vaultor.next.ui.MainActivity"
XML = "/sdcard/appearance-qualification.xml"


def adb(*args, timeout=30):
    return subprocess.check_output(["adb", *args], text=True, timeout=timeout)


def wait(label, predicate):
    deadline = time.monotonic() + 75
    labels = []
    while time.monotonic() < deadline:
        try:
            adb("shell", "uiautomator", "dump", XML)
            nodes = [n for n in ET.fromstring(adb("shell", "cat", XML)).iter("node") if n.get("package") == PACKAGE]
            labels = [(n.get("text"), n.get("content-desc")) for n in nodes]
            match = next((n for n in nodes if predicate(n)), None)
            if match is not None:
                return match
        except (ET.ParseError, subprocess.CalledProcessError, subprocess.TimeoutExpired):
            pass
        time.sleep(.5)
    raise AssertionError(f"Expected {label}; disposable fixture UI: {labels}")


def tap(node):
    left, top, right, bottom = map(int, re.findall(r"\d+", node.get("bounds", "")))
    adb("shell", "input", "tap", str((left + right) // 2), str((top + bottom) // 2))


def installed(code):
    assert re.search(rf"(?m)^\s*versionCode={code}\b", adb("shell", "dumpsys", "package", PACKAGE))


def open_library():
    adb("shell", "am", "force-stop", PACKAGE)
    adb("shell", "am", "start", "-W", "-n", ACTIVITY, timeout=75)
    wait("Library", lambda n: n.get("content-desc") == "Library options")


assert "Success" in adb("install", "--no-incremental", sys.argv[1], timeout=140)
installed(44)
open_library()
tap(wait("New note", lambda n: n.get("content-desc") == "New note"))
wait("persisted new note", lambda n: n.get("text") == "Saved on this device")
open_library()
wait("stock note in Library", lambda n: n.get("text") == "Note 1")
adb("shell", "am", "force-stop", PACKAGE)
assert "Success" in adb("install", "--no-incremental", "-r", sys.argv[2], timeout=140)
installed(46)
open_library()
wait("preserved stock note in Library", lambda n: n.get("text") == "Note 1")
tap(wait("Settings", lambda n: n.get("text") == "Settings"))
wait("Blue selected", lambda n: "Blue selected" in (n.get("content-desc") or ""))
print("PASS build 44 → 46 upgrade kept the note and defaulted Appearance to Blue")
