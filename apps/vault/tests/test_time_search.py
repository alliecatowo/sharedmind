import json
import tempfile
import unittest
from pathlib import Path

from sharedmind_vault.database import VaultError, open_vault
from sharedmind_vault.demo import conversation
from sharedmind_vault.ingest import import_file
from sharedmind_vault.query import search


class TimeSearch(unittest.TestCase):
    def test_source_dates_import_snapshots_and_term_modes_are_independent(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            path = root / "source.json"
            old = conversation(
                "project",
                "Notebook",
                [("user", "The blue tide bridge"), ("assistant", "A blue bridge")],
            )
            for index, day in enumerate(("2022-04-01", "2022-04-02"), start=1):
                old["mapping"][f"node-{index}"]["message"]["create_time"] = (
                    day + "T23:59:59Z"
                )
            with open_vault(root / "archive", "synthetic", create=True) as db:
                path.write_text(json.dumps([old]))
                original = import_file(db, path, "owner")["snapshot"]
                foreign = import_file(db, path, "other")["snapshot"]
                old["mapping"]["node-1"]["message"]["content"]["parts"] = [
                    "I now call it the red archway."
                ]
                path.write_text(json.dumps([old]))
                import_file(db, path, "owner")
                self.assertEqual(search(db, "owner", "tide"), [])
                [hit] = search(
                    db,
                    "owner",
                    "blue tide",
                    at_snapshot=original,
                    role="user",
                    provider="chatgpt",
                    from_date="2022-04-01",
                    through_date="2022-04-01",
                    match="phrase",
                )
                self.assertEqual(hit["node"], "node-1")
                self.assertEqual(
                    search(
                        db,
                        "owner",
                        "blue bridge",
                        at_snapshot=original,
                        role="user",
                        match="phrase",
                    ),
                    [],
                )
                self.assertEqual(
                    search(
                        db,
                        "owner",
                        "tide",
                        at_snapshot=original,
                        from_date="2022-04-02",
                    ),
                    [],
                )
                self.assertEqual(
                    len(search(db, "owner", "blue archway", match="any")), 2
                )
                self.assertEqual(
                    search(
                        db, "owner", "tide", provider="claude", at_snapshot=original
                    ),
                    [],
                )
                for options in (
                    {"at_snapshot": foreign},
                    {"from_date": "2026-13-17"},
                    {"from_date": "2026-01-03", "through_date": "2026-01-01"},
                    {"match": "expression"},
                ):
                    with self.assertRaises(VaultError):
                        search(db, "owner", "blue", **options)
