"""Loopback-only HTTPS fixture for the stock Vaultor Windows updater.

Use only in a disposable test environment. The caller supplies a test TLS
certificate for api.github.com and github.com trusted only by that environment.
The fixture never makes a network request and does not consume credentials.
"""
import argparse
import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
from threading import Lock
import ssl

REPO = "VaibhavPandit-09/vaultor-kb"
VERSION = "0.29.2"
INSTALLER = f"Vaultor-Next-{VERSION}-windows-x64-setup.exe"
MANIFEST = "vaultor-next-windows-update.json"
NOTES_HASH = "25fe448128e4f8b694271ee4ba2f908280b9b4493271662ba54998a70b068391"
DOWNLOAD = f"/{REPO}/releases/download/v{VERSION}/"


def load(path, expected):
    data = path.read_bytes()
    if hashlib.sha256(data).hexdigest() != expected:
        raise ValueError(f"Digest mismatch for {path.name}")
    return data


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("bundle", type=Path)
    parser.add_argument("notes", type=Path)
    parser.add_argument("installer_sha256")
    parser.add_argument("signature_sha256")
    parser.add_argument("cert", type=Path)
    parser.add_argument("key", type=Path)
    parser.add_argument("--tamper-first", action="store_true")
    args = parser.parse_args()
    installer = load(args.bundle / INSTALLER, args.installer_sha256)
    signature = load(args.bundle / (INSTALLER + ".sig"), args.signature_sha256)
    body = load(args.notes, NOTES_HASH).decode("utf-8")
    manifest = dict(version=VERSION, platforms={"windows-x86_64": {
        "signature": signature.decode("ascii").strip(),
        "url": "https://github.com" + DOWNLOAD + INSTALLER,
    }})
    manifest_bytes = (json.dumps(manifest, separators=(",", ":")) + "\n").encode()
    catalog = [dict(draft=False, prerelease=False, tag_name=f"v{VERSION}", body=body,
                    assets=[dict(name=MANIFEST, browser_download_url="https://github.com" + DOWNLOAD + MANIFEST)])]
    responses = {
        ("api.github.com", f"/repos/{REPO}/releases?per_page=30"):
            ("application/json", json.dumps(catalog).encode()),
        ("github.com", DOWNLOAD + MANIFEST):
            ("application/json", manifest_bytes),
        ("github.com", DOWNLOAD + INSTALLER):
            ("application/octet-stream", installer),
    }
    tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    tls.minimum_version = ssl.TLSVersion.TLSv1_2
    tls.load_cert_chain(args.cert, args.key)

    pending_tamper = args.tamper_first
    lock = Lock()

    class QuietHandler(BaseHTTPRequestHandler):
        def log_message(self, *_):
            pass

    class Fixture(QuietHandler):
        def do_GET(self):
            nonlocal pending_tamper
            host = self.server_name
            response = responses.get((host, self.path))
            if not response or self.headers.get("Host") not in (host, host + ":443"):
                self.send_error(404)
                return
            content_type, data = response
            if (host, self.path) == ("github.com", DOWNLOAD + INSTALLER):
                with lock:
                    if pending_tamper:
                        data = data[:-1] + bytes([data[-1] ^ 1])
                        pending_tamper = False
                        print("Served a changed-byte refusal fixture", flush=True)
            self.send_response(200)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
            print(f"Served {host}{self.path}", flush=True)

    class Proxy(QuietHandler):
        def do_CONNECT(self):
            if self.path not in {"api.github.com:443", "github.com:443"}:
                self.send_error(403)
                return
            host = self.path.split(":")[0]
            self.send_response_only(200, "Connection Established")
            self.end_headers()
            self.wfile.flush()
            handler = type("HostFixture", (Fixture,), {"server_name": host})
            try:
                with tls.wrap_socket(self.connection, server_side=True) as stream:
                    handler(stream, self.client_address, self.server)
            except (ssl.SSLError, ConnectionError, TimeoutError):
                pass

    class LoopbackServer(ThreadingHTTPServer):
        def get_request(self):
            stream, address = super().get_request()
            stream.settimeout(45)
            return stream, address

    with LoopbackServer(("127.0.0.1", 0), Proxy) as server:
        print(f"http://127.0.0.1:{server.server_port}", flush=True)
        print("Staged updater feed SHA-256: " + hashlib.sha256(manifest_bytes).hexdigest(), flush=True)
        server.serve_forever()


if __name__ == "__main__":
    main()
