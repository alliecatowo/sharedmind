import contextlib
import io
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from sharedmind_vault.bank_answers import ask_bank
from sharedmind_vault.bank_mcp import BankReader
from sharedmind_vault.banks import add_to_bank, remove_from_bank
from sharedmind_vault.database import VaultError, open_vault
from sharedmind_vault.demo import conversation, seed
from sharedmind_vault.ingest import import_seekable
from sharedmind_vault.query import conversation_nodes, list_conversations
from sharedmind_vault.review import decide, select_excerpt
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

    def test_model_interleaved_across_pages_leaves_the_bank_writable(self):
        words = [f"Fictional approved field note {i}." for i in range(65)]
        source = conversation(
            "paged-notes", "Synthetic pages", [("user", word) for word in words]
        )
        import_seekable(
            self.db, io.BytesIO(json.dumps([source]).encode()), "pages.json", "Demo"
        )
        version = next(
            item["version"]
            for item in list_conversations(self.db, "Demo")
            if item["title"] == "Synthetic pages"
        )
        turns = conversation_nodes(self.db, "Demo", version)["nodes"]
        for turn, quote in zip(turns, words, strict=True):
            selected = select_excerpt(self.db, "Demo", turn["ref"], 0, len(quote))["id"]
            decide(self.db, "Demo", selected, "kept", "Synthetic page note", quote)
            add_to_bank(self.db, "Demo", "Fieldwork", selected)
        with contextlib.closing(self.reader._rows(limit=1)) as rows:
            revoked = rows.fetchone()["candidate"]
        counts = []

        @contextlib.contextmanager
        def start(_name):
            def rank(packets):
                size = len(packets[0]["entries"])
                counts.append(size)
                if len(counts) == 1:
                    with open_vault(self.path, "synthetic") as writer:
                        writer.execute("PRAGMA busy_timeout=1")
                        remove_from_bank(writer, "Demo", "Fieldwork", revoked)
                return [
                    {"available": True, "revision": 1, "similarities": [0.5] * size}
                ]

            yield rank

        with self.assertRaisesRegex(VaultError, "not found"):
            semantic_options(
                self.reader, "Which note can I find?", 3, open_adapter=start
            )
        self.assertEqual(counts, [64, 2])

    def test_revoked_during_selection_is_never_returned(self):
        options = ask_bank(self.db, "Demo", "Fieldwork", "paper")["memories"]

        def revoke(_packets):
            with open_vault(self.path, "synthetic") as writer:
                remove_from_bank(writer, "Demo", "Fieldwork", options[0]["id"])
            return [1]

        with (
            patch("sharedmind_vault.semantic.semantic_options", return_value=options),
            self.assertRaisesRegex(VaultError, "not found"),
        ):
            ask_bank(
                self.db,
                "Demo",
                "Fieldwork",
                "Which note?",
                engine="apple-semantic",
                choose=revoke,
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
