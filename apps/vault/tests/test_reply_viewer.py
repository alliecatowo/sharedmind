"""Owner scope, preview identity and one-use credentials for local web replies."""

import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch

from sharedmind_vault.banks import remove_from_bank
from sharedmind_vault.database import VaultError, open_vault
from sharedmind_vault.demo import seed
from sharedmind_vault.reply_viewer import ReplyViewer
from test_local_reply import WORDING, Gateway


class ReplyViewerTests(unittest.TestCase):
    def setUp(self):
        folder = self.enterContext(tempfile.TemporaryDirectory())
        path = seed(Path(folder), "test local replies")
        self.db = self.enterContext(open_vault(path, "test local replies"))
        self.gateway = Gateway()
        self.viewer = ReplyViewer(client_factory=lambda _: self.gateway)
        self.body = {"account": "Demo", "bank": "Fieldwork"}
        self.end = time.monotonic() + 800

    def act(self, action, **fields):
        return self.viewer.handle(
            self.db, {**self.body, "action": action, **fields}, self.end
        )

    def start(self):
        begin = self.act("begin", url="fictional synthetic gateway")
        self.body["flow"] = begin["flow"]

    def connect(self):
        self.start()
        result = self.act("connect", code=self.gateway.code)
        self.assertNotIn(self.gateway.token, str(result))
        self.assertNotIn(WORDING, str(result))
        return result["options"][0]["id"]

    def test_only_previewed_wording_can_be_transferred(self):
        candidate = self.connect()
        preview = self.act("preview", candidate=candidate)
        self.assertEqual(preview["wording"], WORDING)
        self.assertFalse(self.gateway.proposals)
        with self.assertRaises(VaultError):
            self.act("send", preview="unconfirmed", wording="alternate text")
        with self.assertRaises(VaultError):
            self.act("send", preview="unconfirmed")
        result = self.act("send", preview=preview["preview"])
        self.assertEqual(result["status"], "awaiting_approval")
        self.assertEqual(self.gateway.proposals[0][0], WORDING)
        self.assertIsNone(self.viewer.flow)
        with self.assertRaises(VaultError):
            self.act("send", preview=preview["preview"])

    def test_switching_scope_expiry_and_cancel_prevent_transfer(self):
        candidate = self.connect()
        for modified in [
            {"bank": "Anything else"},
            {"account": "Another owner"},
            {"flow": "different"},
        ]:
            with self.subTest(modified=modified), self.assertRaises(VaultError):
                self.act("preview", candidate=candidate, **modified)
        with self.assertRaises(VaultError):
            self.act("connect", code=self.gateway.code)
        preview = self.act("preview", candidate=candidate)
        self.act("cancel")
        with self.assertRaises(VaultError):
            self.act("send", preview=preview["preview"])
        del self.body["flow"]
        self.start()
        with (
            patch.object(self.viewer, "clock", return_value=self.end + 5),
            self.assertRaises(VaultError),
        ):
            self.act("connect", code=self.gateway.code)
        self.assertIsNone(self.viewer.flow)
        self.assertFalse(self.gateway.proposals)

    def test_research_and_revocation_invalidate_an_old_preview(self):
        candidate = self.connect()
        old = self.act("preview", candidate=candidate)
        self.assertEqual(
            self.act("search", query="unmatched fictional citrus"), {"options": []}
        )
        with self.assertRaises(VaultError):
            self.act("send", preview=old["preview"])
        self.act("search", query="waterproof")
        preview = self.act("preview", candidate=candidate)
        remove_from_bank(self.db, "Demo", "Fieldwork", candidate)
        with self.assertRaises(VaultError):
            self.act("send", preview=preview["preview"])
        self.assertFalse(self.gateway.proposals)

    def test_deadline_rechecked_after_connecting_before_handoff(self):
        candidate = self.connect()
        preview = self.act("preview", candidate=candidate)
        with (
            patch(
                "sharedmind_vault.local_reply.time.monotonic",
                return_value=self.end + 20,
            ),
            self.assertRaisesRegex(VaultError, "expired"),
        ):
            self.act("send", preview=preview["preview"])
        self.assertFalse(self.gateway.proposals)
