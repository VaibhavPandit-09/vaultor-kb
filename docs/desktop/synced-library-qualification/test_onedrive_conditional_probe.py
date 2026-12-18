"""Local-only tests for the disposable Graph probe; no provider connection."""
import importlib.util
from base64 import urlsafe_b64encode
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
import threading
import unittest
from urllib import parse, request

from onedrive_probe_login import AUTHORITY, SCOPE, code_from_callback, signin

spec = importlib.util.spec_from_file_location(
    "conditional_probe", Path(__file__).with_name("onedrive-conditional-probe.py"))
probe = importlib.util.module_from_spec(spec)
spec.loader.exec_module(probe)


class SimulatedGraph:
    def __init__(self, ignores_condition=False):
        self.bytes = probe.ORIGINAL
        self.tag = '"revision-one"'
        self.commits = 0
        self.frozen = None
        self.ignores_condition = ignores_condition
        self.wrong_path = False
        self.wrong_root = False
        self.swap_after_commit = False

    def send(self, kind, method, url, body=None, headers=None):
        assert probe.approved_url(url, kind)
        if kind == "graph" and url.endswith("/createUploadSession"):
            assert method == "POST" and json.loads(body)["deferCommit"] is True
            assert headers["If-Match"] == self.tag
            self.frozen = self.tag
            return 200, b'{"uploadUrl":"https://fixture.up.1drv.com/up/token"}'
        if kind == "upload":
            assert method == "PUT" and body == probe.STAGED and "Authorization" not in headers
            return 202, b""
        if kind == "download":
            assert method == "GET"
            return 200, self.bytes
        if method == "PUT":
            self.commits += 1
            assert "%20" in url and headers["If-Match"] == self.frozen
            assert json.loads(body)["@microsoft.graph.sourceUrl"] == "https://fixture.up.1drv.com/up/token"
            if self.ignores_condition:
                self.bytes = probe.STAGED
                self.tag = '"revision-three"'
                return 200, b"{}"
            if self.tag != self.frozen:
                return 412, b""
            self.bytes = probe.STAGED
            self.tag = '"revision-three"'
            if self.swap_after_commit:
                self.wrong_path = True
            return 200, b"{}"
        if "/me/drive/root:/Apps/" in url:
            return 200, json.dumps({
                "id": "other-item" if self.wrong_path else "item",
                "parentReference": {"id": "root", "driveId": "drive"},
            }).encode()
        if "/special/approot?" in url:
            return 200, json.dumps({"name": "other" if self.wrong_root else probe.FOLDER, "id": "root", "folder": {},
                                    "parentReference": {"driveId": "drive", "driveType": "personal"}}).encode()
        return 200, json.dumps({
            "name": probe.NOTE, "id": "item", "parentReference": {"id": "root", "driveId": "drive"},
            "eTag": self.tag, "file": {}, "size": len(self.bytes),
            "@microsoft.graph.downloadUrl": "https://fixture.files.1drv.com/file",
        }).encode()

    def competing_edit(self):
        self.bytes = probe.COMPETITOR
        self.tag = '"revision-two"'


class ProbeTest(unittest.TestCase):
    def test_checks_frozen_tag_on_final_put_and_verifies_competing_bytes(self):
        wire = SimulatedGraph()
        probe.run_probe(wire.send, wire.competing_edit)
        self.assertEqual(wire.commits, 1)
        self.assertEqual(wire.bytes, probe.COMPETITOR)

    def test_rejects_overwrite_and_does_not_retry(self):
        wire = SimulatedGraph(ignores_condition=True)
        with self.assertRaises(probe.Refuse):
            probe.run_probe(wire.send, wire.competing_edit)
        self.assertEqual(wire.commits, 1)

    def test_wrong_app_root_stops_before_staging(self):
        wire = SimulatedGraph()
        wire.wrong_root = True
        with self.assertRaises(probe.Refuse):
            probe.run_probe(wire.send, wire.competing_edit)
        self.assertIsNone(wire.frozen)
        self.assertEqual(wire.commits, 0)

    def test_path_rebinding_after_staging_stops_before_final_put(self):
        wire = SimulatedGraph()

        def compete_and_rebind():
            wire.competing_edit()
            wire.wrong_path = True

        with self.assertRaises(probe.Refuse):
            probe.run_probe(wire.send, compete_and_rebind)
        self.assertEqual(wire.commits, 0)
        self.assertEqual(wire.bytes, probe.COMPETITOR)

    def test_reconciles_discarded_success_with_no_second_fresh_write(self):
        wire = SimulatedGraph()
        probe.run_probe(wire.send, wire.competing_edit, lambda: None)
        self.assertEqual(wire.commits, 2)  # One stale rejection and one fresh commit.
        self.assertEqual(wire.bytes, probe.STAGED)

    def test_does_not_acknowledge_same_path_rebinding_after_fresh_write(self):
        wire = SimulatedGraph()
        wire.swap_after_commit = True
        with self.assertRaises(probe.Refuse):
            probe.run_probe(wire.send, wire.competing_edit, lambda: None)
        self.assertEqual(wire.commits, 2)


class BrowserLoginTest(unittest.TestCase):
    def test_real_loopback_with_injected_browser_and_token_replies(self):
        authorization = {}
        threads = []
        results = []

        def launch(url):
            self.assertTrue(url.startswith(AUTHORITY + "/authorize?"))
            authorization.update(parse.parse_qs(parse.urlsplit(url).query))
            self.assertEqual(authorization["scope"], [SCOPE])
            self.assertEqual(authorization["code_challenge_method"], ["S256"])
            callback = authorization["redirect_uri"][0] + "?" + parse.urlencode({
                "state": authorization["state"][0], "code": "disposable-code",
            })

            def return_to_probe():
                opener = request.build_opener(request.ProxyHandler({}))
                with opener.open(callback, timeout=4) as response:
                    results.append(response.status)

            worker = threading.Thread(target=return_to_probe, daemon=True)
            worker.start()
            threads.append(worker)
            return True

        class Exchange:
            def open(_self, call, timeout):
                self.assertEqual(call.full_url, AUTHORITY + "/token")
                form = parse.parse_qs(call.data.decode())
                self.assertEqual(form["redirect_uri"], authorization["redirect_uri"])
                self.assertEqual(form["code"], ["disposable-code"])
                self.assertNotIn("client_secret", form)
                digest = sha256(form["code_verifier"][0].encode()).digest()
                self.assertEqual([urlsafe_b64encode(digest).rstrip(b"=").decode()],
                                 authorization["code_challenge"])
                return BytesIO(json.dumps({"scope": SCOPE, "token_type": "Bearer",
                                           "access_token": "disposable-token"}).encode())

        token = signin("e976077a-059f-4b30-8429-1291cbd0d2bb", Exchange(), launch)
        for worker in threads:
            worker.join(4)
        self.assertEqual(results, [200])
        self.assertEqual(token, "disposable-token")

    def test_wrong_host_wrong_state_and_denial_are_distinct(self):
        self.assertIsNone(code_from_callback("127.0.0.1:8000", "localhost:8000",
                                             "/?state=s&code=secret", "s"))
        self.assertIsNone(code_from_callback("localhost:8000", "localhost:8000",
                                             "/?state=wrong&code=secret", "s"))
        self.assertEqual(code_from_callback("localhost:8000", "localhost:8000",
                                             "/?state=s&error=access_denied", "s"), ("",))


if __name__ == "__main__":
    unittest.main()
