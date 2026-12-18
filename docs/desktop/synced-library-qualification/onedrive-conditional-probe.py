#!/usr/bin/env python3
"""Opt-in live OneDrive Personal probe. Writes can target only a named disposable fixture."""
import argparse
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


def named_root():
    return GRAPH + "/me/drive/root:/Apps/" + parse.quote(FOLDER, safe="")


def named_item():
    return named_root() + "/" + parse.quote(NOTE, safe="") + "?$select=id,parentReference"


def run_probe(send, pause, allow_successful_write=None):
    status, body = send("graph", "GET", GRAPH + "/me/drive/special/approot?$select=id,name,parentReference,folder,remoteItem,deleted")
    require(status == 200, f"App-root metadata returned HTTP {status}")
    root = json.loads(body)
    parent = root.get("parentReference") or {}
    folder_id, drive_id = root.get("id"), parent.get("driveId")
    require(root.get("name") == FOLDER and parent.get("driveType") == "personal"
            and isinstance(root.get("folder"), dict) and not root.get("deleted") and not root.get("remoteItem"),
            "Only the named Personal qualification app folder is allowed")
    status, body = send("graph", "GET", named_item())
    require(status == 200, f"Named fixture metadata returned HTTP {status}")
    target = json.loads(body)
    item_id = target.get("id")
    require(target.get("parentReference", {}).get("id") == folder_id
            and target.get("parentReference", {}).get("driveId") == drive_id,
            "Named fixture is outside its verified app root")
    for value in (item_id, drive_id, folder_id):
        require(isinstance(value, str) and SAFE_ID.fullmatch(value) and value not in (".", ".."),
                "Invalid fixture identifier")
    path = f"/drives/{drive_id}/items/{item_id}"
    item_url = GRAPH + path + "?$select=id,name,parentReference,file,eTag,size,remoteItem,deleted,@microsoft.graph.downloadUrl"

    def verify_named_target():
        status, body = send("graph", "GET", named_item())
        require(status == 200, f"Named target could not be resolved under the app-folder grant (HTTP {status})")
        candidate = json.loads(body)
        parent = candidate.get("parentReference") or {}
        require(candidate.get("id") == item_id and parent.get("id") == folder_id
                and parent.get("driveId") == drive_id,
                "The documented final path does not resolve to the intended immutable fixture item")

    def read_metadata(expected):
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
        return tag, note["@microsoft.graph.downloadUrl"]

    def get_item(expected):
        tag, url = read_metadata(expected)
        status, content = send("download", "GET", url)
        require(status == 200 and content == expected, "Exact fixture bytes differ")
        require(read_metadata(expected)[0] == tag, "Fixture revision changed during readback")
        return tag

    def stage(frozen, current):
        verify_named_target()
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
        require(get_item(current) == frozen, "Staging unexpectedly published or changed the original")
        return upload

    def commit(frozen, upload):
        # Graph documents a parent path, so recheck its name still maps to our immutable file.
        verify_named_target()
        status, _ = send("graph", "PUT", named_root(), json.dumps({
            "name": NOTE,
            "@microsoft.graph.conflictBehavior": "replace",
            "@microsoft.graph.sourceUrl": upload,
        }).encode(), {"Content-Type": "application/json", "If-Match": frozen})
        return status

    frozen = get_item(ORIGINAL)
    upload = stage(frozen, ORIGINAL)
    pause()
    competing = get_item(COMPETITOR)
    require(competing != frozen, "Conflicting edit did not change the eTag")
    status = commit(frozen, upload)
    require(get_item(COMPETITOR) == competing, "Final PUT did not preserve the competing fixture revision")
    require(status == 412, f"Final PUT returned HTTP {status}; conditional rejection remains unqualified")
    print("Final PUT returned 412 and preserved the exact competing item, parent, eTag and bytes.")
    if allow_successful_write is None:
        return

    allow_successful_write()
    upload = stage(competing, COMPETITOR)
    status = commit(competing, upload)
    require(status in (200, 201), f"Fresh final PUT returned HTTP {status}")
    # Suppress the confirmed result at the client boundary. Reconciliation below
    # consumes only independently read identity, bytes and revision, never a PUT body.
    del status
    verify_named_target()
    require(get_item(STAGED) != competing, "Fresh write did not advance the revision")
    print("After discarding the successful reply, one readback confirmed the same item and exact bytes. No write retry.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--execute-disposable", action="store_true")
    parser.add_argument("--client-id", required=True, help="Public Application (client) ID")
    parser.add_argument("--include-lost-reply", action="store_true", help="After stale rejection, also try one fresh disposable commit")
    args = parser.parse_args()
    if not args.execute_disposable or os.environ.get("VAULTOR_ONEDRIVE_DISPOSABLE_APPROVED") != "1":
        parser.error("A separately authorized disposable account and explicit execution are required.")
    if not sys.stdin.isatty():
        parser.error("Run interactively on the Windows qualification host.")
    from onedrive_probe_login import signin

    transport = Transport("")
    require(input("Use only the disposable personal account. Enter DISPOSABLE to open Microsoft: ") == "DISPOSABLE",
            "Operator cancelled before sign-in")
    transport.token = signin(args.client_id, transport.opener)

    def pause():
        print(f"On the second authorized client, replace {NOTE} with precisely:")
        print(COMPETITOR.decode().rstrip())
        require(input("Enter FIXTURE SAVED after the write is visible in OneDrive: ") == "FIXTURE SAVED",
                "Operator cancelled; deferred session was left to expire")

    def approve_fresh():
        require(input("Enter REPLACE FIXTURE to replace the verified competing fixture with the staged test bytes: ")
                == "REPLACE FIXTURE", "Operator cancelled; the competing fixture was left unchanged")

    run_probe(transport.send, pause, approve_fresh if args.include_lost_reply else None)


if __name__ == "__main__":
    try:
        main()
    except Refuse as exc:
        sys.exit(f"Unqualified: {exc}")
    except (AttributeError, KeyError, ValueError, TypeError, EOFError, OSError, KeyboardInterrupt):
        sys.exit("Unqualified: invalid provider response or cancelled probe.")
