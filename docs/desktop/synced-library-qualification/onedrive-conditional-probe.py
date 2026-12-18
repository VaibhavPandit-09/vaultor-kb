#!/usr/bin/env python3
"""Opt-in live OneDrive Personal probe. Writes can target only a named disposable fixture."""
import argparse
import getpass
import json
import os
import re
import sys
from urllib import error, parse, request

GRAPH = "https://graph.microsoft.com/v1.0"
FOLDER = "Vaultor Sync Qualification"
NOTE = "vaultor-conditional-write-probe.md"
ORIGINAL = b"# Vaultor conditional probe original\n"
STAGED = b"# Vaultor conditional probe staged bytes\n"
COMPETITOR = b"# Vaultor conditional probe competing edit\n"
MAX_REPLY = 64 * 1024
SAFE_ID = re.compile(r"[A-Za-z0-9!_.-]{1,256}")
STRONG_TAG = re.compile(r'"[^"\x00-\x20\x7f]{1,250}"')


class Refuse(Exception):
    pass


def require(condition, message):
    if not condition:
        raise Refuse(message)


class NoRedirect(request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def approved_url(url, kind):
    parsed = parse.urlsplit(url)
    host = parsed.hostname or ""
    if (parsed.scheme != "https" or parsed.username or parsed.password or
            parsed.port is not None or parsed.fragment):
        return False
    if kind == "graph":
        return host == "graph.microsoft.com" and parsed.path.startswith("/v1.0/")
    suffixes = (".up.1drv.com",) if kind == "upload" else (".files.1drv.com", ".storage.live.com")
    return any(host.endswith(suffix) and len(host) > len(suffix) for suffix in suffixes)


class Transport:
    def __init__(self, token):
        self.token = token
        self.opener = request.build_opener(request.ProxyHandler({}), NoRedirect())

    def send(self, kind, method, url, body=None, headers=None):
        require(approved_url(url, kind), f"Unqualified {kind} endpoint")
        headers = dict(headers or {})
        if kind == "graph":
            headers["Authorization"] = "Bearer " + self.token
        req = request.Request(url, method=method, data=body, headers=headers)
        try:
            with self.opener.open(req, timeout=20) as response:
                payload = response.read(MAX_REPLY + 1)
                require(len(payload) <= MAX_REPLY, "Response too large")
                return response.status, payload
        except error.HTTPError as exc:
            exc.close()
            # Do not log response bodies, error descriptions, or signed URLs.
            return exc.code, b""
        except (error.URLError, TimeoutError, OSError):
            raise Refuse("Transport interrupted. Read the exact fixture before any new attempt.") from None


def run_probe(send, item_id, drive_id, folder_id, pause):
    for value in (item_id, drive_id, folder_id):
        require(isinstance(value, str) and SAFE_ID.fullmatch(value) and value not in (".", ".."),
                "Invalid fixture identifier")
    path = f"/drives/{drive_id}/items/{item_id}"
    item_url = GRAPH + path + "?$select=id,name,parentReference,file,eTag,size,remoteItem,deleted,@microsoft.graph.downloadUrl"
    final_url = GRAPH + "/me/drive/root:/Apps/" + parse.quote(FOLDER, safe="")
    named_item_url = final_url + "/" + parse.quote(NOTE, safe="") + "?$select=id,parentReference"

    def verify_named_target():
        status, body = send("graph", "GET", named_item_url)
        require(status == 200, f"Named target could not be resolved under the app-folder grant (HTTP {status})")
        candidate = json.loads(body)
        parent = candidate.get("parentReference") or {}
        require(candidate.get("id") == item_id and parent.get("id") == folder_id
                and parent.get("driveId") == drive_id,
                "The documented final path does not resolve to the intended immutable fixture item")

    def get_item(expected):
        status, body = send("graph", "GET", item_url)
        require(status == 200, f"Exact item metadata returned HTTP {status}")
        note = json.loads(body)
        parent = note.get("parentReference") or {}
        tag = note.get("eTag")
        require(
            note.get("id") == item_id and note.get("name") == NOTE
            and parent.get("id") == folder_id and parent.get("driveId") == drive_id
            and isinstance(note.get("file"), dict) and not note.get("deleted")
            and not note.get("remoteItem") and isinstance(tag, str) and STRONG_TAG.fullmatch(tag),
            "Exact disposable item, parent, or strong eTag could not be verified",
        )
        require(note.get("size") == len(expected), "Fixture size differs")
        status, content = send("download", "GET", note["@microsoft.graph.downloadUrl"])
        require(status == 200 and content == expected, "Exact fixture bytes differ")
        return tag

    status, body = send("graph", "GET", GRAPH + "/me/drive/special/approot?$select=id,name,parentReference,folder,remoteItem,deleted")
    require(status == 200, f"App-root metadata returned HTTP {status}")
    root = json.loads(body)
    parent = root.get("parentReference") or {}
    require(root.get("name") == FOLDER and root.get("id") == folder_id
            and parent.get("driveId") == drive_id and parent.get("driveType") == "personal"
            and isinstance(root.get("folder"), dict) and not root.get("deleted") and not root.get("remoteItem"),
            "Only the explicitly selected named Personal qualification app folder is allowed")
    verify_named_target()
    frozen = get_item(ORIGINAL)
    status, body = send("graph", "POST", GRAPH + path + "/createUploadSession",
                        json.dumps({"deferCommit": True}).encode(),
                        {"Content-Type": "application/json", "If-Match": frozen})
    require(status == 200, f"Deferred session creation returned HTTP {status}")
    upload = json.loads(body)["uploadUrl"]
    require(approved_url(upload, "upload"), "Unqualified OneDrive Personal upload host")
    status, _ = send("upload", "PUT", upload, STAGED, {
        "Content-Type": "application/octet-stream",
        "Content-Length": str(len(STAGED)),
        "Content-Range": f"bytes 0-{len(STAGED)-1}/{len(STAGED)}",
    })
    require(status == 202, f"Staging returned HTTP {status}; explicit commit was not proven")
    require(get_item(ORIGINAL) == frozen, "Staging unexpectedly published or changed the original")
    pause()
    competing = get_item(COMPETITOR)
    require(competing != frozen, "Conflicting edit did not change the eTag")
    # The documented example addresses the parent path and supplies the file
    # name in JSON. This probe checks that this route actually enforces the
    # original file revision for an existing item in the app folder.
    verify_named_target()
    status, _ = send("graph", "PUT", final_url, json.dumps({
        "name": NOTE,
        "@microsoft.graph.conflictBehavior": "replace",
        "@microsoft.graph.sourceUrl": upload,
    }).encode(), {"Content-Type": "application/json", "If-Match": frozen})
    require(get_item(COMPETITOR) == competing, "Final PUT did not preserve the competing fixture revision")
    require(status == 412, f"Final PUT returned HTTP {status}; conditional rejection remains unqualified")
    print("Final PUT returned 412 and preserved the exact competing item, parent, eTag and bytes.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--execute-disposable", action="store_true")
    parser.add_argument("--item")
    parser.add_argument("--drive")
    parser.add_argument("--folder")
    args = parser.parse_args()
    if not args.execute_disposable or os.environ.get("VAULTOR_ONEDRIVE_DISPOSABLE_APPROVED") != "1":
        parser.error("A separately authorized disposable account and explicit execution are required.")
    if not sys.stdin.isatty() or not all((args.item, args.drive, args.folder)):
        parser.error("Run interactively with explicit disposable item, drive and folder IDs.")
    token = getpass.getpass("Disposable Graph access token (hidden): ").strip()
    require(0 < len(token) <= 8192 and not any(ch.isspace() or ord(ch) < 33 or ord(ch) > 126 for ch in token),
            "Invalid access token")

    def pause():
        print(f"On the second authorized client, replace {NOTE} with precisely:")
        print(COMPETITOR.decode().rstrip())
        require(input("Enter FIXTURE SAVED after the write is visible in OneDrive: ") == "FIXTURE SAVED",
                "Operator cancelled; deferred session was left to expire")

    run_probe(Transport(token).send, args.item, args.drive, args.folder, pause)


if __name__ == "__main__":
    try:
        main()
    except Refuse as exc:
        sys.exit(f"Unqualified: {exc}")
    except (KeyError, ValueError, TypeError, EOFError, KeyboardInterrupt):
        sys.exit("Unqualified: invalid provider response or cancelled probe.")
