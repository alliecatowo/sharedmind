import hashlib
import tempfile
import unittest
from pathlib import Path

from sharedmind_vault import banks
from sharedmind_vault.bank_answers import ranked_options
from sharedmind_vault.bank_mcp import BankReader
from sharedmind_vault.database import VaultError, open_vault
from sharedmind_vault.demo import sample_interview, seed
from sharedmind_vault.interview import viewer_interview


class InterviewBankTests(unittest.TestCase):
    def setUp(self):
        folder = self.enterContext(tempfile.TemporaryDirectory())
        path = seed(Path(folder), "fixture only")
        self.db = self.enterContext(open_vault(path, "fixture only"))
        reader = BankReader(
            self.db, "Demo", banks._get_bank(self.db, "Demo", "Fieldwork")["id"]
        )
        self.note = ranked_options(reader, "Tideway waterproof paper", 1)[0]
        self.pick = {
            "candidate": self.note["id"],
            "sha256": hashlib.sha256(self.note["text"].encode()).hexdigest(),
        }
        self.body = {
            "action": "score",
            "account": "Demo",
            "study": {
                "format": "sharedmind.interview.v1",
                "questions": [
                    {
                        "id": "q1",
                        "question": "Who donated the paper?",
                        "expectation": "unknown",
                        "variants": [],
                        "sources": [],
                    }
                ],
            },
            "arms": [],
            "bankRun": {"bank": "Fieldwork", "arm": "L1", "selections": [self.pick]},
        }

    def test_confident_wrong_answer_is_counted_as_unsupported(self):
        result = viewer_interview(self.db, self.body)
        self.assertEqual(
            result["arms"]["L1"]["counts"]["unknown_unsupported_answer"], 1
        )
        self.assertEqual(result["arms"]["L1"]["counts"]["unsupported_citations"], 1)
        self.assertNotIn("waterproof", str(result))
        self.assertFalse(self.db.in_transaction)

    def test_revoked_or_changed_wording_cannot_be_scored_from_cached_results(self):
        self.body["bankRun"]["selections"] = [{**self.pick, "sha256": "0" * 64}]
        with self.assertRaises(VaultError):
            viewer_interview(self.db, self.body)
        self.body["bankRun"]["selections"] = [self.pick]
        banks.remove_from_bank(self.db, "Demo", "Fieldwork", self.note["id"])
        with self.assertRaises(VaultError):
            viewer_interview(self.db, self.body)
        self.assertFalse(self.db.in_transaction)

    def test_guided_demo_keeps_answers_out_of_the_question_packet(self):
        key = sample_interview(self.db)
        packet = viewer_interview(
            self.db, {"action": "verify", "account": "Demo", "study": key}
        )
        self.assertEqual(len(packet["questions"]), 2)
        self.assertTrue(all(set(q) == {"id", "question"} for q in packet["questions"]))
        self.assertNotIn("waterproof", str(packet))
