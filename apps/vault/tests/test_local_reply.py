import secrets
import tempfile
import unittest
from contextlib import contextmanager
from pathlib import Path
from unittest.mock import patch
from uuid import uuid4

from sharedmind_vault.bank_answers import ranked_options
from sharedmind_vault.bank_mcp import BankReader
from sharedmind_vault.banks import _get_bank, remove_from_bank
from sharedmind_vault.database import VaultError, open_vault, sql
from sharedmind_vault.demo import seed
from sharedmind_vault.local_reply import (
    Exchange,
    HostedReply,
    _display,
    parse_exchange_url,
    prepare_reply,
)
from sharedmind_vault.review import decide

ORIGIN = "https://sharedmind-staging.alliecatowo.workers.dev"
WORDING = "Use waterproof paper for the Tideway field notebook."
QUESTION = "Which paper should the Tideway field notebook use?"


class Gateway:
    def __init__(self):
        self.exchange = Exchange(ORIGIN, str(uuid4()))
        self.code = secrets.token_urlsafe(32)
        self.token = secrets.token_urlsafe(32)
        self.calls = []
        self.proposals = []

    def consent_url(self, challenge, state):
        self.calls.append("consent")
        self.challenge = challenge
        self.state = state
        return HostedReply(self.exchange).consent_url(challenge, state)

    def redeem(self, code, verifier, state):
        self.calls.append("redeem")
        assert code == self.code
        assert state == self.state
        assert verifier != self.challenge
        return self.token

    def request(self, token):
        self.calls.append("request")
        assert token == self.token
        return {
            "question": QUESTION,
            "peer": {"displayName": "Fictional sender", "handle": "alice"},
        }

    @contextmanager
    def proposal_transport(self, token, key):
        assert token == self.token
        self.key = key
        self.connected()
        yield self

    def connected(self):
        pass

    def send(self, wording):
        self.calls.append("propose")
        self.proposals.append((wording, self.key))

    def receipt(self):
        return {"state": "awaiting_approval"}


class LocalReplyTests(unittest.TestCase):
    def setUp(self):
        self.tmp = self.enterContext(tempfile.TemporaryDirectory())
        self.path = seed(Path(self.tmp), "fictional-fixture")
        self.db = self.enterContext(
            open_vault(self.path, "fictional-fixture", readonly=True)
        )
        self.transfer_db = self.enterContext(open_vault(self.path, "fictional-fixture"))
        self.gateway = Gateway()
        self.output = []

    def reply(self, answer):
        return prepare_reply(
            self.db,
            "Demo",
            "Fieldwork",
            self.gateway,
            transfer_db=self.transfer_db,
            read_line=answer,
            read_secret=lambda _prompt: self.gateway.code,
            write=self.output.append,
        )

    def test_exact_local_preview_requires_explicit_proposal(self):
        def choose(prompt):
            if prompt.startswith("Choose"):
                return "1"
            self.assertIn('"' + WORDING + '"', self.output)
            self.assertEqual(self.gateway.proposals, [])
            return "PROPOSE"

        self.assertEqual(self.reply(choose), {"state": "awaiting_approval"})
        [(text, key)] = self.gateway.proposals
        self.assertEqual(text, WORDING)
        self.assertRegex(key, r"^[A-Za-z0-9_-]{24}$")
        self.assertEqual(
            self.gateway.calls, ["consent", "redeem", "request", "propose"]
        )
        joined = "\n".join(self.output)
        for private in (
            self.gateway.code,
            self.gateway.token,
            "jasmine",
            "evidence_",
            "Alder Street",
        ):
            self.assertNotIn(private, joined)

    def test_cancel_before_proposal_leaves_bank_and_draft_untouched(self):
        self.assertIsNone(
            self.reply(lambda prompt: "1" if prompt.startswith("Choose") else "")
        )
        self.assertEqual(self.gateway.proposals, [])

    def test_local_membership_and_revision_rechecked_after_preview(self):
        bank = _get_bank(self.db, "Demo", "Fieldwork")
        reader = BankReader(self.db, "Demo", bank["id"])
        [item] = ranked_options(reader, QUESTION, 8)

        def choose(prompt):
            if prompt.startswith("Choose"):
                return "1"
            self.assertIn('"' + WORDING + '"', self.output)
            with open_vault(self.path, "fictional-fixture") as writer:
                remove_from_bank(writer, "Demo", "Fieldwork", item["id"])
            return "PROPOSE"

        with self.assertRaisesRegex(VaultError, "No proposal was sent"):
            self.reply(choose)
        self.assertEqual(self.gateway.proposals, [])

    def test_changed_review_wording_blocks_the_old_preview(self):
        bank = _get_bank(self.db, "Demo", "Fieldwork")
        reader = BankReader(self.db, "Demo", bank["id"])
        [item] = ranked_options(reader, QUESTION, 8)

        def choose(prompt):
            if prompt.startswith("Choose"):
                return "1"
            with open_vault(self.path, "fictional-fixture") as writer:
                decide(
                    writer,
                    "Demo",
                    item["id"],
                    "kept",
                    item["title"],
                    "Use another paper.",
                )
            return "PROPOSE"

        with self.assertRaisesRegex(VaultError, "No proposal was sent"):
            self.reply(choose)
        self.assertEqual(self.gateway.proposals, [])

    def selected_note(self):
        bank = _get_bank(self.db, "Demo", "Fieldwork")
        reader = BankReader(self.db, "Demo", bank["id"])
        [item] = ranked_options(reader, QUESTION, 8)
        return item

    def test_revocation_committing_during_connection_setup_blocks_send(self):
        selected = self.selected_note()

        def revoke_before_reservation():
            self.assertFalse(self.transfer_db.in_transaction)
            with open_vault(self.path, "fictional-fixture") as writer:
                remove_from_bank(writer, "Demo", "Fieldwork", selected["id"])

        self.gateway.connected = revoke_before_reservation
        with self.assertRaisesRegex(VaultError, "No proposal was sent"):
            self.reply(lambda prompt: "1" if prompt.startswith("Choose") else "PROPOSE")
        self.assertEqual(self.gateway.proposals, [])
        self.assertFalse(self.transfer_db.in_transaction)

    def test_transfer_reserves_writes_until_send_and_releases_before_receipt(self):
        selected = self.selected_note()
        sent = self.gateway.send
        receipt = self.gateway.receipt

        with open_vault(self.path, "fictional-fixture") as writer:
            writer.execute("PRAGMA busy_timeout=1")

            def try_revoking_during_send(wording):
                self.assertTrue(self.transfer_db.in_transaction)
                with self.assertRaises(sql.OperationalError) as contention:
                    remove_from_bank(writer, "Demo", "Fieldwork", selected["id"])
                self.assertEqual(contention.exception.sqlite_errorcode, sql.SQLITE_BUSY)
                sent(wording)

            def revoke_while_waiting_for_host():
                self.assertFalse(self.transfer_db.in_transaction)
                remove_from_bank(writer, "Demo", "Fieldwork", selected["id"])
                return receipt()

            self.gateway.send = try_revoking_during_send
            self.gateway.receipt = revoke_while_waiting_for_host
            self.assertEqual(
                self.reply(
                    lambda prompt: "1" if prompt.startswith("Choose") else "PROPOSE"
                ),
                {"state": "awaiting_approval"},
            )
        self.assertEqual(self.gateway.proposals[0][0], WORDING)

    def test_failed_request_send_releases_reservation_and_restores_timeout(self):
        selected = self.selected_note()
        self.transfer_db.execute("PRAGMA busy_timeout=222")

        def fail_during_send(_wording):
            self.assertTrue(self.transfer_db.in_transaction)
            raise VaultError("Simulated failure while writing request")

        self.gateway.send = fail_during_send
        with self.assertRaisesRegex(VaultError, "Simulated failure"):
            self.reply(lambda prompt: "1" if prompt.startswith("Choose") else "PROPOSE")
        self.assertFalse(self.transfer_db.in_transaction)
        self.assertEqual(
            self.transfer_db.execute("PRAGMA busy_timeout").fetchone()[0], 222
        )
        with open_vault(self.path, "fictional-fixture") as writer:
            writer.execute("PRAGMA busy_timeout=1")
            remove_from_bank(writer, "Demo", "Fieldwork", selected["id"])
        self.assertEqual(self.gateway.proposals, [])

    def test_a_busy_writer_prevents_waiting_indefinitely_or_sending(self):
        self.transfer_db.execute("PRAGMA busy_timeout=222")
        with (
            open_vault(self.path, "fictional-fixture") as writer,
            patch("sharedmind_vault.local_reply.LOCK_WAIT_MILLIS", 1),
        ):
            writer.execute("BEGIN IMMEDIATE")
            try:
                with self.assertRaisesRegex(VaultError, "No proposal was sent"):
                    self.reply(
                        lambda prompt: "1" if prompt.startswith("Choose") else "PROPOSE"
                    )
            finally:
                writer.rollback()
        self.assertEqual(self.gateway.proposals, [])
        self.assertFalse(self.transfer_db.in_transaction)
        self.assertEqual(
            self.transfer_db.execute("PRAGMA busy_timeout").fetchone()[0], 222
        )

    def test_same_wording_with_a_new_review_revision_requires_a_new_preview(self):
        bank = _get_bank(self.db, "Demo", "Fieldwork")
        reader = BankReader(self.db, "Demo", bank["id"])
        [item] = ranked_options(reader, QUESTION, 8)

        def choose(prompt):
            if prompt.startswith("Choose"):
                return "1"
            with open_vault(self.path, "fictional-fixture") as writer:
                decide(writer, "Demo", item["id"], "kept", item["title"], item["text"])
            return "PROPOSE"

        with self.assertRaisesRegex(VaultError, "No proposal was sent"):
            self.reply(choose)
        self.assertEqual(self.gateway.proposals, [])

    def test_allows_exact_hosts_and_loopback_only_in_explicit_test_mode(self):
        identifier = str(uuid4())
        path = "/conversation/?id=" + identifier
        self.assertEqual(
            parse_exchange_url(ORIGIN + path), Exchange(ORIGIN, identifier)
        )
        for host in (
            "https://sharedmind-staging.alliecatowo.workers.dev.evil.invalid",
            "https://sharedmind-staging.alliecatowo.workers.dev@evil.invalid",
            "https://sharedmind-staging.alliecatowo.workers.dev:443",
            "http://sharedmind-staging.alliecatowo.workers.dev",
            "http://localhost:8787",
            "http://127.1:8787",
            "http://127.0.0.1:8787",
        ):
            with self.subTest(host=host), self.assertRaises(VaultError):
                parse_exchange_url(host + path)
        for suffix in ("&id=" + identifier, "#fragment", "&token=anything"):
            with self.subTest(suffix=suffix), self.assertRaises(VaultError):
                parse_exchange_url(ORIGIN + path + suffix)
        loopback = "http://127.0.0.1:8787"
        self.assertEqual(
            parse_exchange_url(loopback + path, allow_loopback_test=True),
            Exchange(loopback, identifier),
        )
        with self.assertRaises(VaultError):
            parse_exchange_url("http://localhost:8787" + path, allow_loopback_test=True)

    def test_displays_untrusted_terminal_text_without_escape_or_bidi_controls(self):
        displayed = _display("pasted\x1b[31m\u202e\ntext")
        self.assertNotIn("\x1b", displayed)
        self.assertNotIn("\u202e", displayed)
        self.assertNotIn("\n", displayed)
