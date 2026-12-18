"""Public-client browser sign-in for the disposable Graph probe."""
from base64 import urlsafe_b64encode
from hashlib import sha256
from hmac import compare_digest
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
import secrets
from time import monotonic
from urllib import parse, request
from uuid import UUID
import webbrowser

AUTHORITY = "https://login.microsoftonline.com/consumers/oauth2/v2.0"
SCOPE = "https://graph.microsoft.com/Files.ReadWrite.AppFolder"


def code_from_callback(host, address, target, state):
    if host != address or not target.startswith("/?") or len(target) > 8192:
        return None
    try:
        values = parse.parse_qs(target[2:], strict_parsing=True, max_num_fields=12)
    except ValueError:
        return None
    received = values.get("state", [])
    if len(received) != 1 or not received[0].isascii() or not compare_digest(received[0], state):
        return None
    codes = values.get("code", [])
    return (codes[0] if len(codes) == 1 and codes[0] and "error" not in values else "",)


def signin(client_id, opener, launch=webbrowser.open):
    client = UUID(client_id)
    if not client.int:
        raise ValueError("Invalid public client ID")
    verifier = secrets.token_urlsafe(48)
    state = secrets.token_urlsafe(32)
    challenge = urlsafe_b64encode(sha256(verifier.encode("ascii")).digest()).rstrip(b"=").decode("ascii")
    result = None

    class Callback(BaseHTTPRequestHandler):
        def log_message(self, *_args):
            pass  # Never log the callback URL or code.

        def setup(self):
            self.request.settimeout(2)
            super().setup()

        def do_GET(self):
            nonlocal result
            reply = code_from_callback(self.headers.get("Host"), address, self.path, state)
            if reply is not None:
                result = reply[0]
            payload = b"Return to the qualification console." if reply else b"Unexpected callback."
            self.send_response(200 if reply else 400)
            self.send_header("Content-Type", "text/plain; charset=utf-8")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Referrer-Policy", "no-referrer")
            self.end_headers()
            self.wfile.write(payload)

    with HTTPServer(("127.0.0.1", 0), Callback) as server:
        address = f"localhost:{server.server_port}"
        redirect = f"http://{address}/"
        authorize = parse.urlencode({
            "client_id": str(client), "redirect_uri": redirect, "response_type": "code",
            "response_mode": "query", "scope": SCOPE, "prompt": "select_account",
            "state": state, "code_challenge_method": "S256", "code_challenge": challenge,
        })
        if not launch(AUTHORITY + "/authorize?" + authorize):
            raise ValueError("System browser unavailable")
        expires = monotonic() + 180
        server.timeout = 0.25
        while result is None and monotonic() < expires:
            server.handle_request()
    if not result:
        raise ValueError("Microsoft approval cancelled, denied, or timed out")

    form = parse.urlencode({
        "client_id": str(client), "redirect_uri": redirect, "grant_type": "authorization_code",
        "scope": SCOPE, "code_verifier": verifier, "code": result,
    }).encode("ascii")
    call = request.Request(AUTHORITY + "/token", form,
                           {"Content-Type": "application/x-www-form-urlencoded"}, method="POST")
    with opener.open(call, timeout=20) as response:
        raw = response.read(65537)
    if len(raw) > 65536:
        raise ValueError("Token reply too large")
    grant = json.loads(raw)
    if not isinstance(grant, dict) or any(not isinstance(grant.get(key), str)
                                          for key in ("scope", "token_type", "access_token")):
        raise ValueError("Malformed token reply")
    scopes = {scope.lower().removeprefix("https://graph.microsoft.com/")
              for scope in grant["scope"].split()}
    token = grant["access_token"]
    if (scopes != {"files.readwrite.appfolder"} or grant["token_type"].lower() != "bearer"
            or not 0 < len(token) <= 8192 or any(not 33 <= ord(letter) <= 126 for letter in token)):
        raise ValueError("Unexpected disposable Graph grant")
    return token
