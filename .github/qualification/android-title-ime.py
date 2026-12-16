"""A stock-shaped install-over and title/body keyboard journey against disposable data."""
import os
import re
import subprocess
import sys
import time
import xml.etree.ElementTree as ET
from pathlib import Path

PACKAGE = "com.vaultor.app.next"
ACTIVITY = PACKAGE + "/com.vaultor.next.ui.MainActivity"
XML = "/sdcard/vaultor-title-qa.xml"
TITLE = "Keyboard fixture"
BODY = "Body survives a blank title"


class EmulatorExited(RuntimeError):
    pass


def assert_emulator_alive():
    pid = int(os.environ["VAULTOR_IME_EMULATOR_PID"])
    try:
        os.kill(pid, 0)
        if Path(f"/proc/{pid}/stat").read_text().split(") ", 1)[1][0] == "Z":
            raise ProcessLookupError(pid)
    except (ProcessLookupError, FileNotFoundError) as failure:
        raise EmulatorExited(f"Android emulator process {pid} exited during qualification") from failure


def adb(*args, timeout=30):
    assert_emulator_alive()
    result = subprocess.run(["adb", "-s", "emulator-5554", *args],
                            text=True, capture_output=True, timeout=timeout)
    if result.returncode != 0:
        print(f"ADB {args[:3]} exited {result.returncode}: {result.stderr.strip()[:500]}",
              file=sys.stderr, flush=True)
        assert_emulator_alive()
        result.check_returncode()
    return result.stdout


def nodes():
    adb("shell", "uiautomator", "dump", XML)
    return [n for n in ET.fromstring(adb("shell", "cat", XML)).iter("node")
            if n.get("package") == PACKAGE]


def wait(label, predicate, limit=75):
    deadline = time.monotonic() + limit
    last = []
    while time.monotonic() < deadline:
        try:
            last = nodes()
            match = next((n for n in last if predicate(n)), None)
            if match is not None:
                return match
        except (ET.ParseError, subprocess.CalledProcessError, subprocess.TimeoutExpired):
            pass
        time.sleep(.5)
    safe = [(n.get("class"), n.get("text"), n.get("focused")) for n in last
            if n.get("class") in ("android.widget.EditText", "android.webkit.WebView")]
    raise AssertionError(f"{label}: editor nodes={safe}")


def tap(n, near_top=False):
    x, y, r, b = map(int, re.findall(r"\d+", n.get("bounds", "")))
    adb("shell", "input", "tap", str(x + (min(32, (r-x)//2) if near_top else (r-x)//2)),
        str(y + (min(34, (b-y)//2) if near_top else (b-y)//2)))


def title(n):
    return n.get("class") == "android.widget.EditText"


def text_contains(value):
    return lambda n: value in n.get("text", "") or value in n.get("content-desc", "")


def ime_ready(phase):
    deadline = time.monotonic() + 35
    while time.monotonic() < deadline:
        try:
            if adb("get-state", timeout=4).strip() != "device":
                time.sleep(.5)
                continue
            state = adb("shell", "dumpsys", "-t", "5", "input_method", timeout=8)
            if re.search(r"\bmInputShown=true\b", state) and PACKAGE in state:
                print(f"IME visible for {phase}", flush=True)
                return
        except (subprocess.CalledProcessError, subprocess.TimeoutExpired) as failure:
            if isinstance(failure, subprocess.TimeoutExpired):
                print(f"ADB readiness probe timed out for {phase}", file=sys.stderr, flush=True)
            assert_emulator_alive()
        time.sleep(.5)
    raise AssertionError(f"IME never became visible for {phase} within 35 seconds")

def focus_title(value):
    wait("WebView ready", lambda n: n.get("class") == "android.webkit.WebView")
    tap(wait("visible editable title", lambda n: title(n) and n.get("text") == value))
    wait("title focus", lambda n: title(n) and n.get("focused") == "true" and n.get("text") == value)
    ime_ready("title")


def clear_short_title(value):
    adb("shell", "input", "keyevent", "KEYCODE_MOVE_END")
    adb("shell", "input", "keyevent", *["KEYCODE_DEL"] * len(value))


def open_library():
    adb("shell", "am", "force-stop", PACKAGE)
    adb("shell", "am", "start", "-W", "-n", ACTIVITY, timeout=75)
    wait("Library ready", lambda n: n.get("content-desc") == "Library options")


def install(path, code, replace=False):
    args = ["install", "--no-incremental"] + (["-r"] if replace else [])
    assert "Success" in adb(*args, path, timeout=140)
    assert re.search(rf"(?m)^\s*versionCode={code}\b", adb("shell", "dumpsys", "package", PACKAGE))
    print(f"Installed code {code}", flush=True)


stock, candidate = sys.argv[1:]
adb("shell", "input", "keyevent", "KEYCODE_WAKEUP")
adb("shell", "wm", "dismiss-keyguard")
adb("shell", "cmd", "connectivity", "airplane-mode", "enable")
adb("shell", "svc", "wifi", "disable")
adb("shell", "svc", "data", "disable")
assert adb("shell", "settings", "get", "global", "airplane_mode_on").strip() == "1"
install(stock, 43)
open_library()
tap(wait("New note", lambda n: n.get("content-desc") == "New note"))
focus_title("Note 1")
clear_short_title("Note 1")
adb("shell", "input", "text", TITLE.replace(" ", "%s"))
wait("typed baseline title", lambda n: title(n) and n.get("text") == TITLE)
wait("baseline saved", text_contains("Saved on device"))
open_library()
wait("stock note persisted", text_contains(TITLE))
print("Stock-derived code 43 persisted the named fixture", flush=True)

adb("shell", "am", "force-stop", PACKAGE)
install(candidate, 44, replace=True)
open_library()
tap(wait("upgraded note retained", text_contains(TITLE)))
focus_title(TITLE)
clear_short_title(TITLE)
wait("blank title before autosave", lambda n: title(n) and n.get("focused") == "true" and not n.get("text", "").strip())
wait("cleared title autosaved", text_contains("Saved on device"))
time.sleep(2)
wait("blank title remains focused past autosave", lambda n: title(n) and n.get("focused") == "true" and not n.get("text", "").strip())
ime_ready("cleared title after autosave")
print("PASS focused title remained blank through autosave", flush=True)

body = wait("editor body available", lambda n: n.get("class") == "android.webkit.WebView")
tap(body, near_top=True)
wait("title released focus", lambda n: title(n) and n.get("focused") != "true")
ime_ready("body")
adb("shell", "input", "text", BODY.replace(" ", "%s"))
wait("body marker visible", text_contains(BODY))
wait("body autosave status", text_contains("Saved on device"))
time.sleep(2)
open_library()
tap(wait("Library fallback title", text_contains("Untitled note")))
wait("body reopened from storage", text_contains(BODY))
wait("reopened fallback title", lambda n: title(n) and n.get("text") == "Untitled note")
print("PASS reopened note retained edited body and Untitled note display fallback", flush=True)
