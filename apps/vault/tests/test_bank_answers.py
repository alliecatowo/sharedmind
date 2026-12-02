import tempfile
import unittest
from pathlib import Path

from sharedmind_vault.bank_answers import ask_bank
from sharedmind_vault.banks import remove_from_bank
from sharedmind_vault.database import VaultError, open_vault
from sharedmind_vault.demo import seed


class BankAnswerTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.path = seed(Path(self.tmp.name), "sample")
        self.db = self.enterContext(open_vault(self.path, "sample", readonly=True))

    def test_only_approved_wording_and_question_reach_selector(self):
        captured = []
        result = ask_bank(
            self.db,
            "Demo",
            "Fieldwork",
            "What paper should the fieldwork project use?",
            "apple",
            choose=lambda packet: captured.extend(packet) or [1],
        )
        [offered] = captured[0]["entries"]
        self.assertEqual(set(offered), {"title", "wording"})
        self.assertEqual(offered["wording"], result["memories"][0]["text"])
        self.assertEqual(result["status"], "selected")
        self.assertNotIn("jasmine", str(captured))
        self.assertNotIn("smvault", str(captured))
        self.assertTrue(result["memories"][0]["id"].startswith("evidence_"))
        for question in ("What kind of tea?", "what is it?"):
            response = ask_bank(
                self.db,
                "Demo",
                "Fieldwork",
                question,
                "apple",
                choose=lambda _: self.fail("should not invoke a model"),
            )
            self.assertEqual(response["status"], "no_matching_words")
        response = ask_bank(
            self.db,
            "Demo",
            "Fieldwork",
            "When did we stop using paper?",
            "apple",
            choose=lambda _: [0],
        )
        self.assertEqual(response["status"], "insufficient_evidence")
        with self.assertRaises(VaultError):
            ask_bank(
                self.db,
                "Demo",
                "Fieldwork",
                "Notebook paper",
                "apple",
                choose=lambda _: [3],
            )
        with self.assertRaises(VaultError):
            ask_bank(self.db, "Another owner", "Fieldwork", "paper", "lookup")

    def test_revocation_between_prompt_and_completion_discards_answer(self):
        [entry] = ask_bank(self.db, "Demo", "Fieldwork", "paper")["memories"]

        def revoke(_):
            with open_vault(self.path, "sample") as writer:
                remove_from_bank(writer, "Demo", "Fieldwork", entry["id"])
            return [1]

        with self.assertRaisesRegex(VaultError, "not found in this bank"):
            ask_bank(
                self.db, "Demo", "Fieldwork", "Which paper?", "apple", choose=revoke
            )
        self.assertEqual(
            ask_bank(self.db, "Demo", "Fieldwork", "Which paper?")["memories"], []
        )
