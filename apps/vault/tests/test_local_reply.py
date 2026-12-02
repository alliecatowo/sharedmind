import secrets
import tempfile
import unittest
from pathlib import Path
from uuid import uuid4

from sharedmind_vault.bank_answers import ranked_options
from sharedmind_vault.bank_mcp import BankReader
from sharedmind_vault.banks import _get_bank, remove_from_bank
from sharedmind_vault.database import VaultError, open_vault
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

    def propose(self, token, wording, key):
        self.calls.append("propose")
        assert token == self.token
        self.proposals.append((wording, key))
        return {"state": "awaiting_approval"}


class LocalReplyTests(unittest.TestCase):
    def setUp(self):
        self.tmp = self.enterContext(tempfile.TemporaryDirectory())
        self.path = seed(Path(self.tmp), "fictional-fixture")
        self.db = self.enterContext(
            open_vault(self.path, "fictional-fixture", readonly=True)
        )
        self.gateway = Gateway()
        self.output = []

    def reply(self, answer):
        return prepare_reply(
            self.db,
            "Demo",
            "Fieldwork",
            self.gateway,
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
