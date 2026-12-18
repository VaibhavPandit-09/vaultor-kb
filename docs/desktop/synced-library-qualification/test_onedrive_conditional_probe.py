"""Local-only tests for the disposable Graph probe; no provider connection."""
import importlib.util
import json
from pathlib import Path
import unittest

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
            assert self.tag != self.frozen
            return 412, b""
        if "/me/drive/root:/Apps/" in url:
            return 200, json.dumps({
                "id": "other-item" if self.wrong_path else "item",
                "parentReference": {"id": "root", "driveId": "drive"},
            }).encode()
        if "/special/approot?" in url:
            return 200, json.dumps({"name": probe.FOLDER, "id": "root", "folder": {},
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
        probe.run_probe(wire.send, "item", "drive", "root", wire.competing_edit)
        self.assertEqual(wire.commits, 1)
        self.assertEqual(wire.bytes, probe.COMPETITOR)

    def test_rejects_overwrite_and_does_not_retry(self):
        wire = SimulatedGraph(ignores_condition=True)
        with self.assertRaises(probe.Refuse):
            probe.run_probe(wire.send, "item", "drive", "root", wire.competing_edit)
        self.assertEqual(wire.commits, 1)

    def test_wrong_app_root_stops_before_staging(self):
        wire = SimulatedGraph()
        with self.assertRaises(probe.Refuse):
            probe.run_probe(wire.send, "item", "drive", "other-root", wire.competing_edit)
        self.assertIsNone(wire.frozen)
        self.assertEqual(wire.commits, 0)

    def test_path_rebinding_after_staging_stops_before_final_put(self):
        wire = SimulatedGraph()

        def compete_and_rebind():
            wire.competing_edit()
            wire.wrong_path = True

        with self.assertRaises(probe.Refuse):
            probe.run_probe(wire.send, "item", "drive", "root", compete_and_rebind)
        self.assertEqual(wire.commits, 0)
        self.assertEqual(wire.bytes, probe.COMPETITOR)


if __name__ == "__main__":
    unittest.main()
