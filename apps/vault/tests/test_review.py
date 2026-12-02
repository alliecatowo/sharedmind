"""Exercise version changes, owner wording and portable evidence against SQLCipher."""

import json
import tempfile
import unittest
from pathlib import Path

from sharedmind_vault.database import VaultError, open_vault
from sharedmind_vault.demo import conversation
from sharedmind_vault.ingest import import_file
from sharedmind_vault.review import (
    candidate_evidence,
    candidates,
    compile_account,
    decide,
    export_reviewed,
)


class ReviewTests(unittest.TestCase):
    def test_review_edits_recompile_and_version_change(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            export = root / "conversations.json"
            a = conversation(
                "a",
                "Tea menu",
                [
                    ("user", "For tea, I prefer jasmine."),
                    ("assistant", "Private assistant aside."),
                ],
            )
            b = conversation("b", "Logbook", [("user", "Please always include units.")])
            export.write_text(json.dumps([a, b]))
            with open_vault(
                root / "sample.smvault", "synthetic test vault", create=True
            ) as db:
                import_file(db, export, "owner")
                result = compile_account(db, "owner")
                self.assertEqual(result["counts"]["compiled_now"], 2)
                self.assertEqual(result["counts"]["candidates"], 2)
                first, second = candidates(db, "owner")
                decide(db, "owner", first["id"], "kept", "Tea", "Jasmine for tea.")
                decide(db, "owner", second["id"], "dismissed")
                self.assertEqual(
                    compile_account(db, "owner")["counts"]["previously_compiled"], 2
                )
                self.assertEqual(
                    compile_account(db, "owner", True)["counts"]["compiled_now"], 2
                )
                self.assertEqual(candidates(db, "owner"), [])
                self.assertEqual(
                    candidates(db, "owner", "kept")[0]["edited_text"],
                    "Jasmine for tea.",
                )
                result = candidate_evidence(db, "owner", first["id"])
                self.assertTrue(result["verified"])
                self.assertEqual(result["quote"], first["quote"])
                with self.assertRaises(VaultError):
                    candidate_evidence(db, "other", first["id"])
                output = root / "reviewed.json"
                self.assertEqual(export_reviewed(db, "owner", output)["exported"], 1)
                document = json.loads(output.read_bytes())
                self.assertEqual(document["memories"][0]["text"], "Jasmine for tea.")
                self.assertEqual(document["memories"][0]["candidateId"], first["id"])
                self.assertNotIn("Private assistant aside", output.read_text())
                self.assertNotIn("always include units", output.read_text())
                revised = conversation(
                    "a", "Tea menu", [("user", "For tea, I prefer mint.")]
                )
                export.write_text(json.dumps([revised]))
                import_file(db, export, "owner")
                self.assertEqual(
                    export_reviewed(db, "owner", root / "after.json")["exported"], 0
                )
                with self.assertRaises(VaultError):
                    decide(db, "owner", first["id"], "kept")
                self.assertEqual(
                    candidate_evidence(db, "owner", first["id"])["quote"],
                    first["quote"],
                )

    def test_source_fingerprints_preserve_precise_input_numbers(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            data = conversation(
                "same", "Precision", [("user", "For tea, I prefer jasmine.")]
            )
            data["mapping"]["node-1"]["unknown_measurement"] = "REAL_VALUE"
            template = json.dumps([data])
            with open_vault(
                root / "precise.smvault", "synthetic test vault", create=True
            ) as db:
                for i in (1, 2):
                    source = root / f"c{i}.json"
                    number = f"0.123456789123456789000{i}"
                    source.write_text(template.replace('"REAL_VALUE"', number))
                    import_file(db, source, "owner")
                    raw = db.execute(
                        "SELECT raw FROM nodes ORDER BY id DESC LIMIT 1"
                    ).fetchone()[0]
                    self.assertIn(number, raw)
                self.assertEqual(
                    db.execute("SELECT COUNT(*) FROM versions").fetchone()[0], 2
                )
