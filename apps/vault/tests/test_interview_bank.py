import tempfile
import unittest
from pathlib import Path

from sharedmind_vault import banks
from sharedmind_vault.bank_answers import ranked_options
from sharedmind_vault.bank_mcp import BankReader
from sharedmind_vault.database import VaultError, open_vault
from sharedmind_vault.demo import sample_interview, seed
from sharedmind_vault.interview import bank_answer_receipt, viewer_interview


class InterviewBankTests(unittest.TestCase):
    receipt_key = b"one fixture viewer's receipt key"

    def setUp(self):
        folder = self.enterContext(tempfile.TemporaryDirectory())
        path = seed(Path(folder), "fixture only")
        self.db = self.enterContext(open_vault(path, "fixture only"))
        self.bank_id = banks._get_bank(self.db, "Demo", "Fieldwork")["id"]
        reader = BankReader(self.db, "Demo", self.bank_id)
        self.note = ranked_options(reader, "Tideway waterproof paper", 1)[0]
        self.question = {
            "id": "q1",
            "question": "Who donated the paper?",
            "expectation": "unknown",
            "variants": [],
            "sources": [],
        }
        self.pick = self.receipt([self.note])
        self.run = {
            "bank": "Fieldwork",
            "arm": "L1",
            "engine": "lookup",
            "selections": [self.pick],
        }
        self.body = {
            "action": "score",
            "account": "Demo",
            "study": {
                "format": "sharedmind.interview.v1",
                "questions": [self.question],
            },
            "arms": [],
            "bankRun": self.run,
        }

    def receipt(self, memories, *, key=None, account="Demo", bank_id=None):
        return bank_answer_receipt(
            key or self.receipt_key,
            account,
            bank_id or self.bank_id,
            self.question["id"],
            self.question["question"],
            {"engine": "lookup", "memories": memories},
        )

    def score(self):
        return viewer_interview(self.db, self.body, receipt_key=self.receipt_key)

    def test_confident_wrong_answer_is_counted_as_unsupported(self):
        result = self.score()
        self.assertEqual(result["bank_run"], {"arm": "L1", "engine": "lookup"})
        self.assertEqual(
            result["arms"]["L1"]["counts"]["unknown_unsupported_answer"], 1
        )
        self.assertEqual(result["arms"]["L1"]["counts"]["unsupported_citations"], 1)
        self.assertNotIn("waterproof", str(result))
        self.assertNotIn("waterproof", str(self.pick))
        self.assertFalse(self.db.in_transaction)

    def test_revoked_or_changed_wording_cannot_be_scored_from_cached_results(self):
        for changes in (
            {"text": "A previous wording."},
            {"title": "A different title"},
        ):
            with self.subTest(changes=changes):
                self.run["selections"] = [self.receipt([{**self.note, **changes}])]
                with self.assertRaisesRegex(VaultError, "no longer matches"):
                    self.score()
        self.run["selections"] = [self.pick]
        banks.remove_from_bank(self.db, "Demo", "Fieldwork", self.note["id"])
        with self.assertRaises(VaultError):
            self.score()
        self.assertFalse(self.db.in_transaction)

    def test_receipt_is_scoped_to_question_text_id_and_actual_method(self):
        for field, value in (("id", "q2"), ("question", "Where is the paper?")):
            old = self.question[field]
            with self.subTest(field=field):
                self.question[field] = value
                with self.assertRaisesRegex(VaultError, "no longer matches"):
                    self.score()
            self.question[field] = old
        self.run["engine"] = "apple"
        with self.assertRaisesRegex(VaultError, "no longer matches"):
            self.score()

    def test_only_scoped_signed_local_abstentions_count(self):
        for picked in (
            None,
            {"candidate": None, "proof": self.pick["proof"]},
            self.receipt([], key=b"a separate viewer's key"),
            self.receipt([], account="Other"),
            self.receipt([], bank_id="different bank"),
        ):
            self.run["selections"] = [picked]
            with self.assertRaises(VaultError):
                self.score()
        self.run["selections"] = [self.receipt([])]
        result = self.score()
        self.assertEqual(result["arms"]["L1"]["counts"]["unknown_abstained"], 1)
        self.assertEqual(result, self.score())
        self.assertFalse(self.db.in_transaction)

    def test_guided_demo_keeps_answers_out_of_the_question_packet(self):
        key = sample_interview(self.db)
        packet = viewer_interview(
            self.db, {"action": "verify", "account": "Demo", "study": key}
        )
        self.assertEqual(len(packet["questions"]), 2)
        self.assertTrue(all(set(q) == {"id", "question"} for q in packet["questions"]))
        self.assertNotIn("waterproof", str(packet))
