import json
import tempfile
import unittest
from pathlib import Path

from sharedmind_vault.bank_mcp import BankReader
from sharedmind_vault.banks import add_to_bank, create_bank
from sharedmind_vault.database import VaultError, open_vault
from sharedmind_vault.demo import conversation
from sharedmind_vault.ingest import import_file
from sharedmind_vault.query import conversation_nodes
from sharedmind_vault.review import (
    candidate_evidence,
    candidates,
    compile_account,
    correct,
    decide,
    export_reviewed,
    get_candidate,
    review_history,
    select_excerpt,
)


class OwnerCuration(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.TemporaryDirectory()
        self.addCleanup(self.folder.cleanup)
        self.root = Path(self.folder.name)
        self.db = self.enterContext(
            open_vault(self.root / "vault.smvault", "synthetic example", create=True)
        )
        rows = [
            ("user", "旧案：赤い橋 🍁。"),
            ("assistant", "最新版は青い橋です 🌉。"),
            ("user", "なるほど。"),
        ]
        ch = conversation("walk", "Field notes", rows)
        ch["mapping"]["node-3"]["message"]["metadata"] = {
            "is_visually_hidden_from_conversation": True
        }
        src = self.root / "export.json"
        src.write_text(json.dumps([ch], ensure_ascii=False))
        import_file(self.db, src, "owner")
        self.nodes = conversation_nodes(self.db, "owner", 1)["nodes"]
        compile_account(self.db, "owner")
        self.assertEqual(candidates(self.db, "owner"), [])
        create_bank(self.db, "owner", "Planning")
        self.reader = BankReader(self.db, "owner", 1)

    def choose(self, index):
        node = self.nodes[index]
        return select_excerpt(self.db, "owner", node["ref"], 0, len(node["text"]))["id"]

    def test_any_language_two_roles_and_consent_before_bank(self):
        candidate = self.choose(1)
        [proposed] = candidates(self.db, "owner")
        self.assertEqual(
            (proposed["id"], proposed["revision"], proposed["source"]["role"]),
            (candidate, 0, "assistant"),
        )
        self.assertEqual(self.choose(1), candidate)
        self.assertEqual(
            get_candidate(self.db, "owner", candidate)["role"], "assistant"
        )
        self.assertTrue(get_candidate(self.db, "owner", candidate)["current"])
        with self.assertRaises(VaultError):
            get_candidate(self.db, "stranger", candidate)
        with self.assertRaises(VaultError):
            add_to_bank(self.db, "owner", "Planning", candidate)
        self.assertTrue(candidate_evidence(self.db, "owner", candidate)["verified"])
        node = self.nodes[1]
        for label, start, end in (
            ("someone else", 0, 1),
            ("owner", -1, 1),
            ("owner", 0, 999),
        ):
            with self.assertRaises(VaultError):
                select_excerpt(self.db, label, node["ref"], start, end)
        with self.assertRaises(VaultError):
            select_excerpt(self.db, "owner", node["ref"], 0, 1, quote_sha256="0" * 64)
        with self.assertRaises(VaultError):
            self.choose(2)
        decide(
            self.db,
            "owner",
            candidate,
            "kept",
            "Confirmed route",
            "Cross the blue bridge.",
            expected_revision=0,
        )
        with self.assertRaises(VaultError):
            decide(self.db, "owner", candidate, "dismissed", expected_revision=0)
        self.assertEqual(review_history(self.db, "owner", candidate)[0]["revision"], 1)
        with self.assertRaisesRegex(VaultError, "wording changed"):
            add_to_bank(self.db, "owner", "Planning", candidate, expected_revision=0)
        add_to_bank(self.db, "owner", "Planning", candidate)
        self.assertEqual(
            self.reader.read(candidate)["memory"]["text"], "Cross the blue bridge."
        )
        compile_account(self.db, "owner", True)
        path = self.root / "out.json"
        export_reviewed(self.db, "owner", path)
        [item] = json.loads(path.read_text())["memories"]
        self.assertEqual(item["rulesVersion"], "owner-excerpt-v1")
        decide(
            self.db,
            "owner",
            candidate,
            "kept",
            "Route",
            "Use the blue bridge.",
            expected_revision=1,
        )
        with self.assertRaises(VaultError):
            self.reader.read(candidate)
        self.assertEqual(
            [r["wording"] for r in review_history(self.db, "owner", candidate)],
            ["Use the blue bridge.", "Cross the blue bridge."],
        )
        with self.assertRaises(VaultError):
            review_history(self.db, "other", candidate)

    def test_correction_is_atomic_drops_old_grant_and_retains_owner_timeline(self):
        previous, replacement = self.choose(0), self.choose(1)
        decide(self.db, "owner", previous, "kept")
        add_to_bank(self.db, "owner", "Planning", previous)
        with self.assertRaises(VaultError):
            correct(self.db, "owner", previous, replacement)
        self.assertEqual(
            self.reader.read(previous)["memory"]["text"], self.nodes[0]["text"]
        )
        decide(
            self.db, "owner", replacement, "kept", "New bridge", "Use the blue bridge."
        )
        for opts in ({"effective_on": "2100-03-19"}, {"previous_revision": 0}):
            with self.assertRaises(VaultError):
                correct(self.db, "owner", previous, replacement, **opts)
        self.assertEqual(len(candidates(self.db, "owner", "kept")), 2)
        correct(
            self.db,
            "owner",
            previous,
            replacement,
            effective_on="2026-01-07",
            previous_revision=1,
            replacement_revision=1,
        )
        self.assertEqual(candidates(self.db, "owner", "kept")[0]["id"], replacement)
        self.assertEqual(self.reader.search("bridge", 20), {"matches": []})
        [latest, old] = review_history(self.db, "owner", previous)
        self.assertEqual(
            (latest["event"], latest["related"], latest["effective_on"]),
            ("superseded", replacement, "2026-01-07"),
        )
        self.assertEqual(old["event"], "review")
        self.assertEqual(
            review_history(self.db, "owner", replacement)[0]["related"], previous
        )
        add_to_bank(self.db, "owner", "Planning", replacement)
        self.assertEqual(
            self.reader.read(replacement)["memory"]["text"], "Use the blue bridge."
        )
