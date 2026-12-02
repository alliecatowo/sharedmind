"""Schema-four compatibility and readonly recovery of synthetic prior vaults."""

import json
import tempfile
import unittest
from contextlib import closing
from pathlib import Path

from sharedmind_vault import banks, database, review
from sharedmind_vault.ingest import import_file
from sharedmind_vault.query import list_conversations, read_evidence, search
from sqlcipher3 import dbapi2 as sql


class MarkdownUpgradeTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.path = self.root / "prior.smvault"
        with closing(sql.connect(str(self.path), isolation_level=None)) as db:
            db.set_key(b"synthetic old passphrase")
            db.row_factory = sql.Row
            db.execute("PRAGMA foreign_keys=ON")
            old_schema = database._SCHEMA.replace(
                "UNIQUE(account,provider,digest,filename)",
                "UNIQUE(account,provider,digest)",
            )
            db.executescript(old_schema + banks.BANK_SCHEMA + database._REVIEW_HISTORY)
            db.execute(f"PRAGMA application_id={database.APPLICATION_ID}")
            db.execute("PRAGMA user_version=3")
            source = self.root / "source.json"
            source.write_text(
                json.dumps(
                    [
                        {
                            "id": "synthetic-source",
                            "title": "Source",
                            "current_node": "n",
                            "mapping": {
                                "n": {
                                    "id": "n",
                                    "parent": None,
                                    "children": [],
                                    "message": {
                                        "id": "m",
                                        "author": {"role": "user"},
                                        "content": {"parts": ["I prefer jasmine tea."]},
                                    },
                                }
                            },
                        }
                    ]
                )
            )
            receipt = import_file(db, source, "Owner")
            self.snapshot = receipt["snapshot"]
            version = list_conversations(db, "Owner")[0]["version"]
            review.compile_and_store(db, "Owner", version)
            [candidate] = review.candidates(db, "Owner")
            self.candidate = candidate["id"]
            review.decide(
                db,
                "Owner",
                self.candidate,
                "kept",
                "Tea",
                "I prefer jasmine tea.",
                expected_revision=0,
            )
            banks.create_bank(db, "Owner", "Original")
            banks.add_to_bank(db, "Owner", "Original", self.candidate)
            self.ref = search(db, "Owner", "jasmine")[0]["ref"]
            db.execute("CREATE INDEX custom_snapshot_filename ON snapshots(filename)")
            db.execute(
                "CREATE VIEW custom_snapshot_names AS SELECT id,filename FROM snapshots"
            )
            db.execute("CREATE TABLE migration_audit(snapshot INTEGER)")
            db.execute(
                "CREATE TRIGGER custom_snapshot_audit AFTER UPDATE OF report ON snapshots BEGIN INSERT INTO migration_audit VALUES(NEW.id); END"
            )
            db.execute("UPDATE sqlite_sequence SET seq=1000 WHERE name='snapshots'")
            self.schema = {
                row["name"]: row["sql"]
                for row in db.execute(
                    "SELECT name,sql FROM sqlite_schema WHERE type IN ('view','trigger','index') AND sql IS NOT NULL"
                )
            }
            self.original_source = source.read_bytes()

    def test_v3_migration_preserves_graph_indexes_views_triggers_history_and_ids(self):
        with database.open_vault(self.path, "synthetic old passphrase") as db:
            self.assertEqual(
                db.execute("PRAGMA user_version").fetchone()[0], database.SCHEMA_VERSION
            )
            self.assertEqual(list(db.execute("PRAGMA foreign_key_check")), [])
            now = {
                row["name"]: row["sql"]
                for row in db.execute(
                    "SELECT name,sql FROM sqlite_schema WHERE type IN ('view','trigger','index') AND sql IS NOT NULL"
                )
            }
            self.assertEqual({name: now[name] for name in self.schema}, self.schema)
            self.assertEqual(
                banks.list_banks(db, "Owner"), [{"name": "Original", "count": 1}]
            )
            self.assertEqual(
                review.review_history(db, "Owner", self.candidate)[0]["revision"], 1
            )
            self.assertEqual(
                read_evidence(db, self.ref)["body"], "I prefer jasmine tea."
            )
            note = self.root / "new.md"
            note.write_bytes(b"# Local note\nNo inferred owner.")
            receipt = import_file(db, note, "Owner", provider="markdown")
            self.assertGreater(receipt["snapshot"], 1000)
            self.assertEqual(
                db.execute(
                    "SELECT snapshot FROM migration_audit ORDER BY rowid DESC LIMIT 1"
                ).fetchone()[0],
                receipt["snapshot"],
            )
            database.export_snapshot(db, self.snapshot, self.root / "recovered.json")
            self.assertEqual(
                (self.root / "recovered.json").read_bytes(), self.original_source
            )
            database.forget_snapshot(db, self.snapshot)
            self.assertEqual(
                banks.list_banks(db, "Owner"), [{"name": "Original", "count": 0}]
            )
            self.assertEqual(list(db.execute("PRAGMA foreign_key_check")), [])
            self.assertEqual(db.execute("PRAGMA integrity_check").fetchone()[0], "ok")

    def test_old_readonly_backup_preserves_schema_and_never_migrates_source(self):
        before = self.path.read_bytes()
        with (
            self.assertRaisesRegex(database.VaultError, "upgrade"),
            database.open_vault(self.path, "synthetic old passphrase", readonly=True),
        ):
            pass
        backup = self.root / "backup.smvault"
        with database.open_vault(
            self.path, "synthetic old passphrase", readonly=True, allow_legacy=True
        ) as old:
            self.assertEqual(old.execute("PRAGMA user_version").fetchone()[0], 3)
            with self.assertRaises(sql.Error):
                old.execute("UPDATE snapshots SET filename='must not change'")
            with database.open_vault(
                backup, "independent backup key", create=True
            ) as destination:
                old.backup(destination)
        self.assertEqual(self.path.read_bytes(), before)
        with database.open_vault(
            backup, "independent backup key", readonly=True, allow_legacy=True
        ) as copied:
            self.assertEqual(copied.execute("PRAGMA user_version").fetchone()[0], 3)
            self.assertEqual(
                read_evidence(copied, self.ref)["body"], "I prefer jasmine tea."
            )
            database.export_snapshot(
                copied, self.snapshot, self.root / "backup-source.json"
            )
        self.assertEqual(
            (self.root / "backup-source.json").read_bytes(), self.original_source
        )

    def test_future_schema_refused_including_legacy_readonly_mode(self):
        with closing(sql.connect(str(self.path))) as db:
            db.set_key(b"synthetic old passphrase")
            db.execute(f"PRAGMA user_version={database.SCHEMA_VERSION + 1}")
            db.commit()
        before = self.path.read_bytes()
        for options in (
            {},
            {"readonly": True},
            {"readonly": True, "allow_legacy": True},
        ):
            with (
                self.subTest(options=options),
                self.assertRaisesRegex(database.VaultError, "supported"),
                database.open_vault(self.path, "synthetic old passphrase", **options),
            ):
                pass
        self.assertEqual(self.path.read_bytes(), before)


if __name__ == "__main__":
    unittest.main()
