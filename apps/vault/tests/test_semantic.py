import contextlib
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from sharedmind_vault.bank_answers import ask_bank
from sharedmind_vault.bank_mcp import BankReader
from sharedmind_vault.banks import remove_from_bank
from sharedmind_vault.database import VaultError, open_vault
from sharedmind_vault.demo import seed
from sharedmind_vault.semantic import semantic_options


class SemanticLookup(unittest.TestCase):
    def setUp(self):
        root = tempfile.TemporaryDirectory()
        self.addCleanup(root.cleanup)
        self.path = seed(Path(root.name), "synthetic")
        self.db = self.enterContext(open_vault(self.path, "synthetic"))
        self.reader = BankReader(self.db, "Demo", 1)

    def fake_adapter(self, scores, *, mutate=None):
        @contextlib.contextmanager
        def start(name):
            self.assertEqual(name, "rank_memories.swift")

            def rank(packets):
                self.assertEqual(len(packets), 1)
                self.assertEqual(
                    packets[0],
                    {
                        "question": "How can I keep a wet journal legible?",
                        "entries": [
                            "Tideway notebook paper. Use waterproof paper for the Tideway field notebook."
                        ],
                    },
                )
                if mutate:
                    mutate()
                return [{"available": True, "revision": 1, "similarities": scores}]

            yield rank

        return start

    def test_semantic_shortlist_contains_only_approved_wording(self):
        question = "How can I keep a wet journal legible?"
        self.assertEqual(
            ask_bank(self.db, "Demo", "Fieldwork", question)["memories"], []
        )
        options = semantic_options(
            self.reader, question, 3, open_adapter=self.fake_adapter([0.4])
        )

        def select(packets):
            self.assertIs(packets[0]["verifySupport"], True)
            self.assertEqual(
                packets[0]["entries"],
                [{"title": options[0]["title"], "wording": options[0]["text"]}],
            )
            return [1]

        with patch("sharedmind_vault.semantic.semantic_options", return_value=options):
            result = ask_bank(
                self.db,
                "Demo",
                "Fieldwork",
                question,
                engine="apple-semantic",
                choose=select,
            )
        self.assertEqual(result["memories"], options)

    def test_revoked_during_embedding_is_never_returned(self):
        [item] = ask_bank(self.db, "Demo", "Fieldwork", "paper")["memories"]

        def revoke():
            with open_vault(self.path, "synthetic") as writer:
                remove_from_bank(writer, "Demo", "Fieldwork", item["id"])

        with self.assertRaisesRegex(VaultError, "not found"):
            semantic_options(
                self.reader,
                "How can I keep a wet journal legible?",
                3,
                open_adapter=self.fake_adapter([0.4], mutate=revoke),
            )

    def test_malformed_scores_and_empty_embeddings(self):
        for invalid in ([], [True], [2], [float("nan")], ["first"]):
            with self.subTest(invalid=invalid), self.assertRaises(VaultError):
                semantic_options(
                    self.reader,
                    "How can I keep a wet journal legible?",
                    3,
                    open_adapter=self.fake_adapter(invalid),
                )
        self.assertEqual(
            semantic_options(
                self.reader,
                "How can I keep a wet journal legible?",
                3,
                open_adapter=self.fake_adapter([None]),
            ),
            [],
        )
