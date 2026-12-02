import json
import tempfile
import unittest
from pathlib import Path

from sharedmind_vault.banks import add_to_bank, create_bank
from sharedmind_vault.coverage import coverage_items, coverage_report
from sharedmind_vault.database import open_vault
from sharedmind_vault.demo import conversation
from sharedmind_vault.ingest import import_file
from sharedmind_vault.review import candidates, compile_account, decide


class Coverage(unittest.TestCase):
    def test_counts_current_source_versions_separately_from_import_history(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            path = root / "source.json"
            data = conversation(
                "a",
                "Menu",
                [
                    ("user", "For tea, I prefer jasmine."),
                    ("user", "The kettle is green."),
                    ("assistant", "Private hint."),
                ],
            )
            data["mapping"]["node-3"]["message"]["metadata"] = {
                "is_visually_hidden_from_conversation": True
            }
            path.write_text(json.dumps([data]))
            with open_vault(root / "vault", "test fixture", create=True) as db:
                import_file(db, path, "owner")
                import_file(db, path, "other")
                self.assertEqual(
                    coverage_report(db, "owner")["compilation"]["uncompiled_versions"],
                    1,
                )
                [uncompiled] = coverage_items(db, "owner", "uncompiled")
                self.assertEqual(uncompiled["title"], "Menu")
                compile_account(db, "owner")
                [item] = candidates(db, "owner")
                decide(db, "owner", item["id"], "kept")
                create_bank(db, "owner", "Kitchen")
                add_to_bank(db, "owner", "Kitchen", item["id"])
                report = coverage_report(db, "owner")
                self.assertEqual(report["compilation"]["classified_nodes"], 3)
                self.assertEqual(report["local_banks"]["distinct_banked_memories"], 1)
                [skipped] = coverage_items(db, "owner", "no_supported_pattern")
                self.assertEqual(skipped["excerpt"], "The kettle is green.")
                [hidden] = coverage_items(db, "owner", "hidden")
                self.assertIsNone(hidden["excerpt"])
                self.assertEqual(coverage_items(db, "other", "hidden"), [])
                data["mapping"]["node-1"]["message"]["content"]["parts"] = [
                    "For tea, I prefer mint."
                ]
                path.write_text(json.dumps([data]))
                import_file(db, path, "owner")
                report = coverage_report(db, "owner")
                self.assertEqual(report["retained_inputs"]["snapshots"], 2)
                self.assertEqual(report["current_sources"][0]["source_nodes"], 3)
                self.assertEqual(report["compilation"]["classified_nodes"], 0)
                self.assertEqual(report["review"], [])
                self.assertEqual(report["local_banks"]["distinct_banked_memories"], 0)
