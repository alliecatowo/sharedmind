import hashlib
import json
import tempfile
import unittest
from contextlib import closing
from pathlib import Path

from sharedmind_vault import database as store
from sharedmind_vault.banks import BANK_SCHEMA, list_banks
from sharedmind_vault.query import evidence_ref, read_evidence
from sqlcipher3 import dbapi2 as sql


class UpgradeTests(unittest.TestCase):
    def test_preserves_v1_chatgpt_snapshot_ids_source_and_foreign_keys(self):
        payload = b"synthetic original"
        digest = hashlib.sha256(payload).hexdigest()
        for had_banks in (False, True):
            with (
                self.subTest(had_banks=had_banks),
                tempfile.TemporaryDirectory() as folder,
            ):
                target = Path(folder) / "old.smvault"
                with closing(sql.connect(str(target))) as old:
                    old.set_key(b"synthetic unlock")
                    ddl = (
                        store._SCHEMA.replace(
                            ", provider TEXT NOT NULL DEFAULT 'chatgpt'", ""
                        )
                        .replace("account,provider", "account")
                        .replace("v.account,v.provider", "v.account")
                        .replace(
                            "UNIQUE(account,digest,filename)", "UNIQUE(account,digest)"
                        )
                    )
                    old.executescript(ddl + (BANK_SCHEMA if had_banks else ""))
                    old.execute(f"PRAGMA application_id={store.APPLICATION_ID}")
                    old.execute("PRAGMA user_version=1")
                    old.execute(
                        "INSERT INTO snapshots(id,account,digest,filename,byte_size) VALUES(9,'personal',?,'old.json',?)",
                        (digest, len(payload)),
                    )
                    old.execute("INSERT INTO source_blocks VALUES(9,0,?)", (payload,))
                    old.execute(
                        "INSERT INTO versions(id,account,conversation,digest,title) VALUES(7,'personal','old',?,'Old source')",
                        (digest,),
                    )
                    old.execute("INSERT INTO appearances VALUES(9,'old.json',0,7)")
                    old.execute(
                        "INSERT INTO nodes(version,node,active,visible,body,raw,children,attachments) VALUES(7,'n',1,1,'source',?,'[]','[]')",
                        (json.dumps({"original": "value"}),),
                    )
                    old.execute(
                        "UPDATE sqlite_sequence SET seq=50 WHERE name='snapshots'"
                    )
                    if had_banks:
                        old.execute(
                            "INSERT INTO memory_banks(account,name) VALUES('personal','Retained')"
                        )
                    old.commit()
                with (
                    self.assertRaisesRegex(store.VaultError, "upgrade"),
                    store.open_vault(target, "synthetic unlock", readonly=True),
                ):
                    pass
                with store.open_vault(target, "synthetic unlock") as db:
                    self.assertEqual(
                        db.execute("PRAGMA user_version").fetchone()[0],
                        store.SCHEMA_VERSION,
                    )
                    self.assertEqual(db.execute("PRAGMA foreign_keys").fetchone()[0], 1)
                    self.assertEqual(list(db.execute("PRAGMA foreign_key_check")), [])
                    self.assertEqual(
                        dict(db.execute("SELECT * FROM latest_versions").fetchone()),
                        {
                            "version": 7,
                            "conversation": "old",
                            "provider": "chatgpt",
                            "account": "personal",
                        },
                    )
                    self.assertEqual(
                        read_evidence(db, evidence_ref("personal", digest, "n"))["raw"],
                        {"original": "value"},
                    )
                    self.assertEqual(
                        list_banks(db, "personal"),
                        [{"name": "Retained", "count": 0}] if had_banks else [],
                    )
                    copy = Path(folder) / "copy"
                    store.export_snapshot(db, 9, copy)
                    self.assertEqual(copy.read_bytes(), payload)
                    new = db.execute(
                        "INSERT INTO snapshots(account,provider,digest,filename) VALUES('personal','claude',?,'other.json') RETURNING id",
                        (digest,),
                    ).fetchone()
                    self.assertGreater(new[0], 50)
                    store.forget_snapshot(db, 9)
                    self.assertEqual(
                        db.execute("SELECT COUNT(*) FROM nodes").fetchone()[0], 0
                    )
                    self.assertEqual(list(db.execute("PRAGMA foreign_key_check")), [])

    def test_first_history_row_preserves_the_previous_release_review(self):
        from sharedmind_vault.demo import seed
        from sharedmind_vault.review import candidates, decide, review_history

        with tempfile.TemporaryDirectory() as folder:
            vault = seed(Path(folder), "synthetic unlock")
            with store.open_vault(vault, "synthetic unlock") as db:
                [entry] = candidates(db, "Demo", "kept")
                db.execute("DROP TABLE review_history")
                db.execute("PRAGMA user_version=2")
            with (
                self.assertRaisesRegex(store.VaultError, "upgrade"),
                store.open_vault(vault, "synthetic unlock", readonly=True),
            ):
                pass
            with store.open_vault(vault, "synthetic unlock") as db:
                [prior] = review_history(db, "Demo", entry["id"])
                self.assertEqual(prior["event"], "existing_review")
                self.assertEqual(prior["wording"], entry["edited_text"])
                self.assertEqual(
                    decide(db, "Demo", entry["id"], "dismissed", expected_revision=1)[
                        "revision"
                    ],
                    2,
                )
