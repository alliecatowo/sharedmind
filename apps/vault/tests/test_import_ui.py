"""HTTP and encrypted persistence tests for the standalone local importer."""

import hashlib
import http.client
import io
import json
import sqlite3
import tempfile
import threading
import time
import unittest
import zipfile
from contextlib import closing
from pathlib import Path
from unittest.mock import patch

from sharedmind_vault import import_ui
from sharedmind_vault.database import BLOCK, export_snapshot, open_vault
from sharedmind_vault.query import search

SECRET = "synthetic local import passphrase"
GEMINI = Path(__file__).parent / "fixtures" / "gemini-activity-v1.json"


def conversation_bytes():
    return json.dumps(
        [
            {
                "id": "synthetic-conversation",
                "title": "Synthetic local archive",
                "current_node": "turn",
                "mapping": {
                    "turn": {
                        "parent": None,
                        "children": [],
                        "message": {
                            "author": {"role": "user"},
                            "content": {
                                "parts": ["Please always discuss sycamore folklore."]
                            },
                        },
                    }
                },
            }
        ]
    ).encode()


def archive(*members):
    data = io.BytesIO()
    with zipfile.ZipFile(data, "w", compression=zipfile.ZIP_STORED) as bundle:
        for name, body in members:
            bundle.writestr(name, body)
    return data.getvalue()


class ImportUITests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.vault = self.root / "vault.smvault"
        self.staging = self.root / "scratch"
        self.staging.mkdir()
        with open_vault(self.vault, SECRET, create=True):
            pass
        self.before = hashlib.sha256(self.vault.read_bytes()).hexdigest()
        self.server = import_ui.ImportServer(
            self.vault, SECRET, "synthetic-owner", staging_dir=self.staging
        )
        self.thread = threading.Thread(
            target=self.server.serve_forever,
            kwargs={"poll_interval": 0.01},
            daemon=True,
        )
        self.thread.start()
        self.addCleanup(self.thread.join, 2)
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)
        self.cookie = None

    def request(self, path, method="GET", body=None, headers=None, *, origin=True):
        values = dict(headers or {})
        if origin:
            values.setdefault("Origin", self.server.origin)
        if self.cookie:
            values.setdefault("Cookie", self.cookie)
        if isinstance(body, dict):
            body = json.dumps(body).encode()
            values.setdefault("Content-Type", "application/json")
        elif isinstance(body, bytes):
            values.setdefault("Content-Type", "application/octet-stream")
        with closing(
            http.client.HTTPConnection("127.0.0.1", self.server.server_port, timeout=10)
        ) as connection:
            connection.request(method, path, body, values)
            response = connection.getresponse()
            data = response.read()
            return response.status, dict(response.getheaders()), data

    def json(self, *args, expected=200, **kwargs):
        status, _, data = self.request(*args, **kwargs)
        self.assertEqual(status, expected, data.decode(errors="replace"))
        return json.loads(data)

    def unlock(self):
        status, headers, _ = self.request(
            "/session", "POST", {"secret": self.server.bootstrap}
        )
        self.assertEqual(status, 200)
        self.assertIn("HttpOnly; SameSite=Strict", headers["Set-Cookie"])
        self.cookie = headers["Set-Cookie"].split(";", 1)[0]

    def plan(self, data, *, name="conversations.json", provider="chatgpt", mixed=False):
        result = self.json(
            "/api/confirm",
            "POST",
            {
                "provider": provider,
                "allowMixed": mixed,
                "files": [{"name": name, "size": len(data)}],
            },
        )
        return result["files"][0]["id"]

    def begin(self, ticket, length):
        connection = http.client.HTTPConnection(
            "127.0.0.1", self.server.server_port, timeout=10
        )
        self.addCleanup(connection.close)
        connection.putrequest("POST", "/api/upload/" + ticket)
        connection.putheader("Origin", self.server.origin)
        connection.putheader("Cookie", self.cookie)
        connection.putheader("Content-Type", "application/octet-stream")
        connection.putheader("Content-Length", str(length))
        connection.endheaders()
        return connection

    def wait_for(self, ticket, predicate):
        deadline = time.monotonic() + 8
        while time.monotonic() < deadline:
            job = self.json("/api/status/" + ticket)
            if predicate(job):
                return job
            time.sleep(0.02)
        self.fail(
            f"Import did not reach expected phase, last phase was {job['phase']}."
        )

    def assert_dry(self):
        self.assertEqual(
            hashlib.sha256(self.vault.read_bytes()).hexdigest(), self.before
        )
        self.assertEqual(list(self.staging.iterdir()), [])
        with open_vault(self.vault, SECRET, readonly=True) as db:
            self.assertEqual(
                db.execute("SELECT COUNT(*) FROM snapshots").fetchone()[0], 0
            )

    def test_picker_selection_and_untrusted_or_forged_requests_are_dry(self):
        original_token = self.server.bootstrap
        for path in ("/", "/import.css", "/import.js"):
            status, headers, body = self.request(path, origin=False)
            self.assertEqual(status, 200)
            self.assertEqual(headers["Cache-Control"], "no-store")
            self.assertIn("frame-ancestors 'none'", headers["Content-Security-Policy"])
            self.assertNotIn(original_token.encode(), body)
        raw = conversation_bytes()
        data = {
            "provider": "chatgpt",
            "allowMixed": False,
            "files": [{"name": "conversations.json", "size": len(raw)}],
        }
        self.json("/api/confirm", "POST", data, expected=401)
        self.json(
            "/session", "POST", {"secret": original_token}, origin=False, expected=403
        )
        self.unlock()
        self.json("/session", "POST", {"secret": original_token}, expected=403)
        self.assertEqual(self.json("/api/config")["account"], "synthetic-owner")
        for headers in (
            {"Origin": "http://127.0.0.1:1234"},
            {"Host": f"external.example:{self.server.server_port}"},
        ):
            self.json("/api/confirm", "POST", data, headers, expected=403)
        self.json("/api/confirm", "POST", data, origin=False, expected=403)
        self.json(
            "/api/confirm",
            "POST",
            {**data, "files": [{"name": "/tmp/owner.json", "size": 12}]},
            expected=400,
        )
        self.json(
            "/api/confirm", "POST", {**data, "path": "/tmp/owner.json"}, expected=400
        )
        self.json("/api/confirm", "POST", {**data, "allowMixed": True}, expected=400)
        self.json(
            "/api/confirm",
            "POST",
            {
                **data,
                "files": [
                    {"name": "conversations.json", "size": import_ui.MAX_BYTES + 1}
                ],
            },
            expected=413,
        )
        self.json("/api/upload/" + "0" * 48, "POST", raw, expected=404)
        ticket = self.plan(raw)
        self.json("/api/upload/" + ticket, "POST", raw[:-1], expected=400)
        self.json(
            "/api/upload/" + ticket,
            "POST",
            raw,
            {"Transfer-Encoding": "chunked"},
            expected=400,
        )
        self.assertEqual(self.json("/api/status/" + ticket)["phase"], "planned")
        self.assert_dry()

    def test_large_file_stages_only_ciphertext_and_preserves_exact_zip_and_duplicate(
        self,
    ):
        self.unlock()
        marker = b"PRIVATE SYNTHETIC ATTACHMENT"
        body = archive(
            ("conversations.json", conversation_bytes()),
            (
                "attachments/export.bin",
                marker + hashlib.shake_256(marker).digest(12 * BLOCK),
            ),
        )
        ticket = self.plan(body, name="large-export.zip")
        connection = self.begin(ticket, len(body))
        connection.send(body[: 3 * BLOCK])
        self.wait_for(ticket, lambda job: job["received"] >= 2 * BLOCK)
        self.assertEqual(
            hashlib.sha256(self.vault.read_bytes()).hexdigest(), self.before
        )
        [scratch] = self.staging.glob("*/encrypted-upload.smvault")
        self.assertFalse(scratch.read_bytes().startswith(b"SQLite format 3\x00"))
        for file in scratch.parent.iterdir():
            self.assertNotIn(marker, file.read_bytes())
        with (
            closing(sqlite3.connect(scratch)) as plaintext,
            self.assertRaises(sqlite3.DatabaseError),
        ):
            plaintext.execute("SELECT name FROM sqlite_master").fetchall()
        connection.send(body[3 * BLOCK :])
        response = connection.getresponse()
        self.assertEqual(response.status, 200)
        saved = json.loads(response.read())
        self.assertEqual(saved["phase"], "complete")
        receipt = saved["receipt"]
        self.assertEqual(receipt["sha256"], hashlib.sha256(body).hexdigest())
        self.assertEqual(receipt["report"]["conversations"], 1)
        self.assertEqual(receipt["report"]["fully_parsed_members"], 1)
        self.assertEqual(list(self.staging.iterdir()), [])
        with open_vault(self.vault, SECRET, readonly=True) as db:
            self.assertEqual(len(search(db, "synthetic-owner", "sycamore")), 1)
            recovered = self.root / "recovered.zip"
            export_snapshot(db, receipt["snapshot"], recovered)
            self.assertEqual(recovered.read_bytes(), body)
        repeated = self.plan(body, name="renamed.zip")
        duplicate = self.json("/api/upload/" + repeated, "POST", body)
        self.assertTrue(duplicate["receipt"]["already_imported"])
        self.assertEqual(duplicate["receipt"]["snapshot"], receipt["snapshot"])
        retry = self.begin(repeated, len(body))
        self.assertEqual(retry.getresponse().status, 409)

    def test_mixed_takeout_needs_explicit_consent_before_permanent_capture(self):
        self.unlock()
        body = archive(
            ("Takeout/My Activity/Gemini Apps/MyActivity.json", GEMINI.read_bytes()),
            ("Takeout/YouTube/history.json", b"fictional other product data"),
        )
        ticket = self.plan(body, provider="gemini", name="takeout.zip")
        rejected = self.json("/api/upload/" + ticket, "POST", body)
        self.assertEqual(rejected["phase"], "error")
        self.assertIn("explicitly allow the whole Takeout ZIP", rejected["error"])
        self.assert_dry()
        ticket = self.plan(body, provider="gemini", name="takeout.zip", mixed=True)
        saved = self.json("/api/upload/" + ticket, "POST", body)
        self.assertEqual(saved["phase"], "complete")
        self.assertEqual(
            saved["receipt"]["report"]["coverage"]["gemini_unindexed_zip_members"], 1
        )
        with open_vault(self.vault, SECRET, readonly=True) as db:
            restored = self.root / "mixed-restored.zip"
            export_snapshot(db, saved["receipt"]["snapshot"], restored)
            self.assertEqual(restored.read_bytes(), body)

    def test_cancel_during_transfer_discards_encrypted_scratch(self):
        self.unlock()
        body = conversation_bytes() + b" " * (4 * BLOCK)
        ticket = self.plan(body)
        connection = self.begin(ticket, len(body))
        connection.send(body[: 2 * BLOCK])
        self.wait_for(ticket, lambda job: job["received"] >= BLOCK)
        self.json("/api/cancel/" + ticket, "POST")
        connection.close()
        self.wait_for(ticket, lambda job: job["phase"] == "cancelled")
        self.assert_dry()

    def test_cancel_after_indexing_rolls_back_before_commit(self):
        self.unlock()
        body = conversation_bytes()
        ticket = self.plan(body)
        ready = threading.Event()
        finish = threading.Event()
        real = import_ui.import_seekable

        def delay_commit(*args, **kwargs):
            original = kwargs["before_commit"]

            def gate():
                ready.set()
                if not finish.wait(5):
                    raise RuntimeError("Synthetic commit gate was not released")
                original()

            kwargs["before_commit"] = gate
            return real(*args, **kwargs)

        with patch.object(import_ui, "import_seekable", side_effect=delay_commit):
            connection = self.begin(ticket, len(body))
            connection.send(body)
            try:
                self.assertTrue(ready.wait(5))
                self.assertEqual(
                    self.json("/api/cancel/" + ticket, "POST")["phase"], "indexing"
                )
            finally:
                finish.set()
            response = connection.getresponse()
            self.assertEqual(json.loads(response.read())["phase"], "cancelled")
        self.assert_dry()

    def test_disconnected_client_can_reconcile_committed_result(self):
        self.unlock()
        body = conversation_bytes()
        ticket = self.plan(body)
        connection = self.begin(ticket, len(body))
        connection.send(body)
        self.wait_for(
            ticket, lambda job: job["phase"] in {"indexing", "committing", "complete"}
        )
        connection.close()
        result = self.wait_for(ticket, lambda job: job["phase"] == "complete")
        self.assertEqual(result["receipt"]["sha256"], hashlib.sha256(body).hexdigest())

    def test_commit_gate_reports_late_cancel_without_losing_the_receipt(self):
        self.unlock()
        body = conversation_bytes()
        ticket = self.plan(body)
        ready = threading.Event()
        finish = threading.Event()
        real = import_ui.import_seekable

        def delay_commit(*args, **kwargs):
            original = kwargs["before_commit"]

            def gate():
                original()
                ready.set()
                if not finish.wait(5):
                    raise RuntimeError("Synthetic commit gate was not released")

            kwargs["before_commit"] = gate
            return real(*args, **kwargs)

        with patch.object(import_ui, "import_seekable", side_effect=delay_commit):
            connection = self.begin(ticket, len(body))
            connection.send(body)
            try:
                self.assertTrue(ready.wait(5))
                self.assertEqual(
                    self.json("/api/cancel/" + ticket, "POST")["phase"], "committing"
                )
            finally:
                finish.set()
            response = connection.getresponse()
            receipt = json.loads(response.read())
        self.assertEqual(receipt["phase"], "complete")
        self.assertEqual(self.json("/api/status/" + ticket), receipt)

    def test_stalled_transfer_honors_the_upload_deadline(self):
        self.unlock()
        body = conversation_bytes() + b" " * BLOCK
        ticket = self.plan(body)
        with (
            patch.object(import_ui, "UPLOAD_SECONDS", 0.25),
            patch.object(import_ui, "MAX_IDLE_SECONDS", 1),
        ):
            connection = self.begin(ticket, len(body))
            connection.send(body[:100])
            response = connection.getresponse()
            state = json.loads(response.read())
        self.assertEqual(state["phase"], "error")
        self.assertIn("time limit", state["error"])
        self.assert_dry()


if __name__ == "__main__":
    unittest.main()
