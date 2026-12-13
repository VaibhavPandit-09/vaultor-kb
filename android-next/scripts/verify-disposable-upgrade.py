"""Smoke-test a signed Next baseline and in-place update on one disposable emulator."""
import json
import re
import subprocess
import sys
import time
import xml.etree.ElementTree as ET

PACKAGE = "com.vaultor.app.next"
ACTIVITY = f"{PACKAGE}/com.vaultor.next.ui.MainActivity"


def adb(*args):
    return subprocess.check_output(["adb", *args], text=True, timeout=25).strip()


def read_screen():
    adb("shell", "uiautomator", "dump", "/data/local/tmp/vaultor-upgrade-window.xml")
    return ET.fromstring(adb("exec-out", "cat", "/data/local/tmp/vaultor-upgrade-window.xml"))


def wait_for(attribute, value):
    deadline = time.monotonic() + 45
    while time.monotonic() < deadline:
        for node in read_screen().iter("node"):
            if node.get("package") == PACKAGE and node.get(attribute) == value:
                return node
        time.sleep(0.5)
    raise AssertionError(f"{attribute}={value!r} did not appear in Vaultor")


def tap(node):
    left, top, right, bottom = map(int, re.findall(r"\d+", node.attrib["bounds"]))
    adb("shell", "input", "tap", str((left + right) // 2), str((top + bottom) // 2))


def version_code():
    info = adb("shell", "dumpsys", "package", PACKAGE)
    return int(re.search(r"\bversionCode=(\d+)", info).group(1))


def install(apk, *, replace=False):
    args = ["install", "--no-incremental"]
    if replace:
        args.append("-r")
    output = adb(*args, apk)
    if not output.splitlines() or output.splitlines()[-1].strip() != "Success":
        raise AssertionError(f"Android package manager did not confirm installation: {output}")


def launch():
    adb("shell", "am", "start", "-W", "-n", ACTIVITY)


if __name__ == "__main__":
    baseline, candidate = sys.argv[1:]
    assert "emulator" in adb("devices")
    assert f"package:{PACKAGE}" not in adb("shell", "pm", "list", "packages", PACKAGE).splitlines()
    install(baseline)
    assert version_code() == 40
    launch()
    tap(wait_for("content-desc", "New note"))
    wait_for("text", "Note 1")
    adb("shell", "input", "keyevent", "KEYCODE_BACK")
    wait_for("text", "Note 1")
    adb("shell", "am", "force-stop", PACKAGE)
    install(candidate, replace=True)
    assert version_code() == 41
    launch()
    tap(wait_for("text", "Note 1"))
    wait_for("text", "Note 1")
    print(json.dumps({
        "package": PACKAGE,
        "disposableSigner": True,
        "baselineVersionCode": 40,
        "updatedVersionCode": 41,
        "installMethod": "adb install -r",
        "retainedNote": "Note 1",
    }, indent=2))
