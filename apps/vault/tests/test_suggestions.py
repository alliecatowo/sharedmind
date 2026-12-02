import json
import tempfile
import unittest
from pathlib import Path

from sharedmind_vault.bank_mcp import BankReader
from sharedmind_vault.banks import add_to_bank, create_bank
from sharedmind_vault.database import VaultError, open_vault
from sharedmind_vault.demo import conversation
from sharedmind_vault.ingest import import_file
from sharedmind_vault.review import (
    candidate_evidence,
    candidates,
    compile_account,
    decide,
    review_history,
)
from sharedmind_vault.suggestions import suggest, suggestion_report


class EvidenceSuggestions(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.db = self.enterContext(
            open_vault(self.root / "archive.smvault", "fictional example", create=True)
        )
        self.words = "Préparation 🌱. Je bois du thé blanc chaque matin."
        self.turns = [
            ("user", self.words),
            ("assistant", "Private assistant wording."),
            ("user", "Hypothetically, I go to the lighthouse."),
            ("user", "I prefer paper maps."),
            ("user", "A hidden note."),
            ("user", "『Quoted』"),
            ("user", "安い紙です。私はいつも赤い紙を使う。"),
            ("user", "z" * 2400),
        ]
        self.write_source(self.turns)
        compile_account(self.db, "owner")

    def write_source(self, turns):
        data = conversation("fictional", "Notebook", turns)
        data["mapping"]["node-5"]["message"]["metadata"] = {
            "is_visually_hidden_from_conversation": True
        }
        source = self.root / "source.json"
        source.write_text(json.dumps([data], ensure_ascii=False))
        import_file(self.db, source, "owner")

    def test_scoped_review_and_resumable_account_coverage(self):
        exposed = []

        def classify(packets):
            exposed.extend(p["sentences"] for p in packets)
            return [
                {"status": "ok", "number": 2, "kind": "routine"}
                if len(p["sentences"]) == 2
                else {"status": "ok", "number": 1, "kind": "preference"}
                for p in packets
            ]

        first = suggest(self.db, "owner", 1, limit=4, classify=classify)
        self.assertFalse(first["complete"])
        last = suggest(self.db, "owner", 1, limit=5, classify=classify)
        self.assertTrue(last["complete"])
        self.assertEqual(
            exposed,
            [
                ["Préparation 🌱.", "Je bois du thé blanc chaque matin."],
                ["I prefer paper maps."],
                ["安い紙です。", "私はいつも赤い紙を使う。"],
            ],
        )
        self.assertCountEqual(
            last["counts"],
            [
                "proposed",
                "non_user_role",
                "excluded_context",
                "already_proposed",
                "hidden",
                "structured_or_quoted",
                "turn_too_long",
            ],
        )
        self.assertEqual(last["counts"]["already_proposed"], 1)
        candidate = first["turns"][0]["candidate"]
        ev = candidate_evidence(self.db, "owner", candidate)
        self.assertTrue(ev["verified"])
        self.assertEqual(ev["quote"], "Je bois du thé blanc chaque matin.")
        self.assertEqual(ev["source"]["start"], self.words.index("Je "))
        self.assertEqual(ev["rules"], "apple-excerpt-v1")
        create_bank(self.db, "owner", "Morning")
        with self.assertRaises(VaultError):
            add_to_bank(self.db, "owner", "Morning", candidate)
        decide(
            self.db,
            "owner",
            candidate,
            "kept",
            "Breakfast",
            "I drink white tea every morning.",
        )
        add_to_bank(self.db, "owner", "Morning", candidate)
        reader = BankReader(self.db, "owner", 1)
        self.assertEqual(
            reader.read(candidate)["memory"]["text"], "I drink white tea every morning."
        )
        self.assertEqual(suggest(self.db, "owner", 1, classify=self.fail)["turns"], [])
        report = suggestion_report(self.db, "owner", 1)
        self.assertEqual(len(report["batches"]), 2)
        self.assertEqual(len(review_history(self.db, "owner", candidate)), 1)
        with self.assertRaises(VaultError):
            suggestion_report(self.db, "stranger", 1)
        self.write_source(
            self.turns + [("user", "Correction. I now drink barley tea.")]
        )
        with self.assertRaises(VaultError):
            reader.read(candidate)
        with self.assertRaises(VaultError):
            suggest(self.db, "owner", 1, classify=self.fail)

    def test_unknown_generated_words_and_writes_fail_closed(self):
        for reply in (
            {"status": "ok", "number": 99, "kind": "preference"},
            {"status": "ok", "number": 1, "kind": "invented"},
            {"status": "ok", "number": True, "kind": "preference"},
        ):
            with self.subTest(reply=reply):

                def invalid(packets, value=reply):
                    return [value for _ in packets]

                # Each replay starts at the same immutable turn.
                result = suggest(self.db, "owner", 1, limit=1, classify=invalid)
                self.assertEqual(result["counts"], {"invalid_selection": 1})
                self.db.execute(
                    "DELETE FROM compilations WHERE rules LIKE 'apple-excerpt-v1%'"
                )
                self.db.commit()
        with self.assertRaises(VaultError):
            suggest(self.db, "owner", 1, limit=1, classify=lambda packets: [])
        self.assertEqual(suggestion_report(self.db, "owner", 1)["batches"], [])

    def test_expired_review_grant_cannot_commit_a_selection(self):
        with self.assertRaisesRegex(VaultError, "expired"):
            suggest(
                self.db,
                "owner",
                1,
                limit=1,
                review_deadline=0,
                classify=lambda packets: [
                    {"status": "ok", "number": 2, "kind": "routine"}
                ],
            )
        self.assertEqual(suggestion_report(self.db, "owner", 1)["batches"], [])

    def test_change_during_local_inference_discards_results(self):
        def race(packets):
            self.write_source(self.turns + [("user", "Fresh version.")])
            return [
                {"status": "ok", "number": 1, "kind": "preference"} for _ in packets
            ]

        with self.assertRaises(VaultError):
            suggest(self.db, "owner", 1, limit=1, classify=race)
        self.assertFalse(
            any(c["rules"] == "apple-excerpt-v1" for c in candidates(self.db, "owner"))
        )
