"""Exercise encrypted recovery using real synthetic Vaults and SQLCipher copies."""

import io
import json
import os
import sqlite3
import stat
import subprocess
import sys
import tempfile
import threading
import unittest
import zipfile
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from hashlib import sha256
from pathlib import Path
from unittest.mock import patch

from sharedmind_vault import database
from sharedmind_vault.banks import add_to_bank, create_bank, list_bank_items
from sharedmind_vault.database import BLOCK, VaultError, export_snapshot, open_vault
from sharedmind_vault.demo import conversation
from sharedmind_vault.ingest import import_seekable
from sharedmind_vault.query import evidence_ref, search
from sharedmind_vault.recovery import _copy_pages, backup_vault, verify_vault
from sharedmind_vault.review import candidates, compile_account, decide, select_excerpt
from sqlcipher3 import dbapi2 as sql

ORIGINAL = "synthetic source password for recovery"
REPLACEMENT = "synthetic independent backup password"
OWNER = "synthetic owner"
SYNTHETIC_TEXT = "For tea, I prefer jasmine."


class RecoveryTests(unittest.TestCase):
    def setUp(self):
        temp = self.enterContext(tempfile.TemporaryDirectory())
        self.root = Path(temp)
        self.source = self.root / "owner.smvault"
        self.backup = self.root / "copy.smvault"
        self.payload = self.make_zip("preference", SYNTHETIC_TEXT, BLOCK + 137)
        with open_vault(self.source, ORIGINAL, create=True) as db:
            self.import_zip(db, self.payload)
            import_seekable(db, io.BytesIO(b""), "zero-byte.json", OWNER)
            compile_account(db, OWNER)
            candidate = candidates(db, OWNER)[0]
            decide(db, OWNER, candidate["id"], "kept", "Tea", "I prefer jasmine tea.")
            create_bank(db, OWNER, "Preferences")
            add_to_bank(db, OWNER, "Preferences", candidate["id"])
            select_excerpt(db, OWNER, candidate["source"]["ref"], 0, 7)

    def make_zip(self, identifier, text, padding):
        output = io.BytesIO()
        with zipfile.ZipFile(output, "w") as archive:
            archive.writestr(
                "conversations.json",
                json.dumps(
                    [conversation(identifier, "Travel notebook", [("user", text)])]
                ),
            )
            archive.writestr("bytes/opaque.bin", b"x" * padding)
        return output.getvalue()

    def import_zip(self, db, payload):
        return import_seekable(db, io.BytesIO(payload), "archive.zip", OWNER)

    def cli(self, *args, input_text=ORIGINAL + "\n", path=None):
        return subprocess.run(
            [
                sys.executable,
                "-m",
                "sharedmind_vault.cli",
                "--vault",
                str(path or self.source),
                "--passphrase-stdin",
                *args,
            ],
            input=input_text,
            capture_output=True,
            text=True,
            timeout=20,
            check=False,
        )

    def assert_cli_success(self, result):
        self.assertEqual(result.returncode, 0, result.stderr)
        for value in (SYNTHETIC_TEXT, ORIGINAL, REPLACEMENT, OWNER, "archive.zip"):
            self.assertNotIn(value, result.stdout + result.stderr)
        return json.loads(result.stdout)

    def test_cli_verify_rekey_and_recover_independent_copy(self):
        before = self.source.read_bytes()
        shallow = self.assert_cli_success(self.cli("verify"))
        self.assertTrue(shallow["ok"])
        self.assertNotIn("original_bytes_hashed", shallow["counts"])
        self.assertEqual(shallow["counts"]["original_files"], 2)
        self.assertEqual(shallow["counts"]["source_blocks"], 2)

        deep = self.assert_cli_success(self.cli("verify", "--deep"))
        self.assertEqual(deep["counts"]["original_bytes_hashed"], len(self.payload))
        self.assertEqual(deep["counts"]["proposal_spans"], 2)
        self.assertEqual(deep["counts"]["compiled_spans"], 1)
        self.assertEqual(deep["counts"]["compiled_turns"], 1)
        self.assertEqual(deep["counts"]["bank_entries_hashed"], 1)

        result = self.cli(
            "backup",
            str(self.backup),
            "--new-passphrase-stdin",
            input_text=f"{ORIGINAL}\n{REPLACEMENT}\n{REPLACEMENT}\n",
        )
        self.assertEqual(
            self.assert_cli_success(result), {"created": True, "verification": deep}
        )
        self.assertEqual(stat.S_IMODE(self.backup.stat().st_mode), 0o600)
        self.assertEqual(self.source.read_bytes(), before)
        self.assertNotEqual(self.backup.read_bytes()[:16], before[:16])
        self.assertNotIn(SYNTHETIC_TEXT.encode(), self.backup.read_bytes())

        with (
            closing(
                sqlite3.connect(self.backup.as_uri() + "?mode=ro", uri=True)
            ) as plaintext,
            self.assertRaises(sqlite3.DatabaseError),
        ):
            plaintext.execute("SELECT name FROM sqlite_schema").fetchone()
        self.assertEqual(self.cli("verify", path=self.backup).returncode, 1)
        with open_vault(self.backup, REPLACEMENT, readonly=True) as db:
            self.assertTrue(search(db, OWNER, "jasmine"))
            self.assertEqual(
                list_bank_items(db, OWNER, "Preferences")[0]["text"],
                "I prefer jasmine tea.",
            )
            recovered, empty = (
                self.root / "recovered.zip",
                self.root / "received-empty.json",
            )
            export_snapshot(db, 1, recovered)
            export_snapshot(db, 2, empty)
        self.assertEqual(recovered.read_bytes(), self.payload)
        self.assertEqual(empty.read_bytes(), b"")

    def test_passphrase_prompt_and_default(self):
        with (
            patch("sharedmind_vault.cli.sys.stdin.isatty", return_value=True),
            patch(
                "sharedmind_vault.cli.getpass", side_effect=[REPLACEMENT, REPLACEMENT]
            ) as getpass,
        ):
            from sharedmind_vault.cli import _backup_passphrase, arguments

            args = arguments().parse_args(
                ["backup", str(self.backup), "--new-passphrase"]
            )
            self.assertEqual(_backup_passphrase(args, ORIGINAL), REPLACEMENT)
            self.assertEqual(getpass.call_count, 2)
        mismatch = self.cli(
            "backup",
            str(self.backup),
            "--new-passphrase-stdin",
            input_text=f"{ORIGINAL}\n{REPLACEMENT}\n\n",
        )
        self.assertEqual(mismatch.returncode, 1)
        self.assertFalse(self.backup.exists())
        self.assertNotIn(REPLACEMENT, mismatch.stderr)
        non_tty = self.cli("backup", str(self.backup), "--new-passphrase")
        self.assertEqual(non_tty.returncode, 1)
        self.assertFalse(self.backup.exists())

        self.assertTrue(
            self.assert_cli_success(self.cli("backup", str(self.backup)))["created"]
        )
        self.assertTrue(
            self.assert_cli_success(self.cli("verify", path=self.backup))["ok"]
        )
        self.assertNotEqual(
            self.backup.read_bytes()[:16], self.source.read_bytes()[:16]
        )

    def test_verifies_and_copies_older_supported_schema_before_upgrade(self):
        first = self.root / "version-one.smvault"
        second = self.root / "version-two.smvault"
        v3_schema = database._SCHEMA.replace(
            "UNIQUE(account,provider,digest,filename)",
            "UNIQUE(account,provider,digest)",
        )
        with closing(sql.connect(str(first))) as db:
            db.set_key(ORIGINAL.encode())
            db.executescript(
                v3_schema.replace(", provider TEXT NOT NULL DEFAULT 'chatgpt'", "")
                .replace("account,provider", "account")
                .replace("v.account,v.provider", "v.account")
            )
            db.execute(f"PRAGMA application_id={database.APPLICATION_ID}")
            db.execute("PRAGMA user_version=1")
            db.execute(
                "INSERT INTO snapshots(id,account,digest,filename) VALUES(1,?,?,?)",
                (OWNER, sha256(b"").hexdigest(), "zero-byte.json"),
            )
            db.commit()
        with (
            patch.object(database, "_SCHEMA", v3_schema),
            open_vault(second, ORIGINAL, create=True) as db,
        ):
            self.import_zip(db, self.payload)
            import_seekable(db, io.BytesIO(b""), "zero-byte.json", OWNER)
            db.execute("DROP TABLE review_history")
            db.execute("PRAGMA user_version=2")

        for version, legacy in ((1, first), (2, second)):
            with self.subTest(version=version):
                previous = legacy.read_bytes()
                report = self.assert_cli_success(
                    self.cli("verify", "--deep", path=legacy)
                )
                self.assertEqual(report["schema_version"], version)
                copied = self.root / f"v{version}-backup.smvault"
                result = self.cli(
                    "backup",
                    str(copied),
                    "--new-passphrase-stdin",
                    path=legacy,
                    input_text=f"{ORIGINAL}\n{REPLACEMENT}\n{REPLACEMENT}\n",
                )
                self.assertEqual(
                    self.assert_cli_success(result)["verification"], report
                )
                with open_vault(copied, REPLACEMENT) as upgraded:
                    self.assertEqual(
                        upgraded.execute("PRAGMA user_version").fetchone()[0],
                        database.SCHEMA_VERSION,
                    )
                    self.assertEqual(
                        verify_vault(upgraded, deep=True)["counts"]["original_files"],
                        version,
                    )
                self.assertEqual(legacy.read_bytes(), previous)

    def test_verifies_v4_snapshot_identity_keeps_equal_bytes_at_distinct_names(self):
        source = self.root / "markdown-v4.smvault"
        schema = database._SCHEMA.replace(
            "UNIQUE(account,provider,digest)",
            "UNIQUE(account,provider,digest,filename)",
        )
        payload = b"One synthetic note."
        with (
            patch.object(database, "SCHEMA_VERSION", 4),
            patch.object(database, "_SCHEMA", schema),
        ):
            with open_vault(source, ORIGINAL, create=True) as db:
                for ordinal, name in enumerate(("A.md", "B.md"), 1):
                    db.execute(
                        "INSERT INTO snapshots(id,account,provider,digest,filename,byte_size) VALUES(?,?,'markdown',?,?,?)",
                        (
                            ordinal,
                            OWNER,
                            sha256(payload).hexdigest(),
                            name,
                            len(payload),
                        ),
                    )
                    db.execute(
                        "INSERT INTO source_blocks VALUES(?,0,?)", (ordinal, payload)
                    )
                report = verify_vault(db, deep=True)
                self.assertTrue(report["ok"])
                self.assertEqual(report["counts"]["original_files"], 2)
            with open_vault(source, ORIGINAL, readonly=True) as db:
                copied = backup_vault(db, self.backup, REPLACEMENT)
                self.assertEqual(copied, report)
        v3_schema = schema.replace(
            "UNIQUE(account,provider,digest,filename)",
            "UNIQUE(account,provider,digest)",
        )
        with (
            patch.object(database, "_SCHEMA", v3_schema),
            patch.object(database, "SCHEMA_VERSION", 4),
            open_vault(self.root / "partial-v4.smvault", ORIGINAL, create=True) as db,
        ):
            # Model an incomplete identity migration with the earlier uniqueness key.
            self.assertEqual(verify_vault(db)["issues"], {"snapshot_identity_index": 1})

    def test_grounded_batch_ledger_verifies_scoped_refs_and_totals(self):
        payload = self.make_zip("routine", "Je bois du thé blanc chaque matin.", 0)
        with open_vault(self.source, ORIGINAL) as db:
            self.import_zip(db, payload)
            row = db.execute("""SELECT v.id,n.id AS turn,n.node,n.body,v.digest FROM versions v
                JOIN nodes n ON n.version=v.id WHERE v.id=2""").fetchone()
            source = {
                "start": 0,
                "end": len(row["body"]),
                "role": "user",
                "message_id": row["node"],
                "ref": evidence_ref(OWNER, row["digest"], row["node"]),
                "message_sha256": sha256(row["body"].encode()).hexdigest(),
                "quote_sha256": sha256(row["body"].encode()).hexdigest(),
            }
            candidate = (
                "evidence_"
                + sha256(
                    database.encode(["apple-excerpt-v1", source]).encode()
                ).hexdigest()
            )
            progress = {
                "after": row["turn"],
                "counts": {"proposed": 1},
                "complete": True,
            }
            batch = {
                "turns": [
                    {"ref": source["ref"], "candidate": candidate, "reason": "proposed"}
                ],
                "macos": "26.1",
                "model": "Apple SystemLanguageModel.default",
            }
            db.executemany(
                "INSERT INTO compilations(version,rules,outcome) VALUES(2,?,?)",
                [
                    ("apple-excerpt-v1", database.encode(progress)),
                    (
                        f"apple-excerpt-v1/batch/{row['turn']:020d}",
                        database.encode(batch),
                    ),
                    (
                        "future-format-v1",
                        database.encode({"candidates": ["opaque metadata"]}),
                    ),
                ],
            )
            db.execute(
                "INSERT INTO proposals(id,version,rules,kind,quote,source) VALUES (?,2,'apple-excerpt-v1','routine',?,?)",
                (candidate, row["body"], database.encode(source)),
            )
            report = verify_vault(db, deep=True)
            self.assertTrue(report["ok"], report)
            self.assertEqual(report["counts"]["proposal_spans"], 3)
            self.assertEqual(report["counts"]["suggestion_batches"], 1)
            self.assertEqual(report["counts"]["suggestion_turns"], 1)
            db.execute(
                "UPDATE compilations SET outcome=json_set(outcome,'$.turns[0].ref',?) WHERE rules LIKE 'apple-excerpt-v1/batch/%'",
                (evidence_ref("other", row["digest"], row["node"]),),
            )
            db.execute(
                "UPDATE compilations SET outcome=json_set(outcome,'$.counts.proposed',2) WHERE rules='apple-excerpt-v1'"
            )
            issues = verify_vault(db, deep=True)["issues"]
            self.assertEqual(
                issues,
                {
                    "suggestion_batch": 1,
                    "suggestion_progress": 1,
                    "suggestion_turn_ref": 1,
                },
            )

    def test_refuses_existing_names_symlinks_and_publication_race(self):
        self.backup.write_bytes(b"existing file")
        self.assertEqual(self.cli("backup", str(self.backup)).returncode, 1)
        self.assertEqual(self.backup.read_bytes(), b"existing file")
        self.backup.unlink()
        self.backup.symlink_to(self.root / "missing-target")
        self.assertEqual(self.cli("backup", str(self.backup)).returncode, 1)
        self.assertTrue(self.backup.is_symlink())
        self.backup.unlink()

        real_link = os.link

        def create_competing_file(temporary, output):
            self.assertFalse(os.path.lexists(output))
            with output.open("xb") as competitor:
                competitor.write(b"created during backup")
            real_link(temporary, output)

        with (
            open_vault(self.source, ORIGINAL, readonly=True) as source,
            patch(
                "sharedmind_vault.recovery.os.link", side_effect=create_competing_file
            ),
            self.assertRaisesRegex(VaultError, "new backup destination"),
        ):
            backup_vault(source, self.backup, REPLACEMENT)
        self.assertEqual(self.backup.read_bytes(), b"created during backup")
        self.assertEqual(list(self.root.glob(".sharedmind-backup-*")), [])

    def test_integrity_reports_safe_codes_and_blocks_corrupt_backup(self):
        with open_vault(self.source, ORIGINAL) as db:
            original = db.execute(
                "SELECT data FROM source_blocks WHERE snapshot=1 AND ordinal=0"
            ).fetchone()[0]
            db.execute(
                "UPDATE source_blocks SET data=? WHERE snapshot=1 AND ordinal=0",
                (b"!" + original[1:],),
            )
            db.execute(
                "UPDATE source_blocks SET ordinal=3 WHERE snapshot=1 AND ordinal=1"
            )
            db.execute("UPDATE snapshots SET digest=? WHERE id=2", ("0" * 64,))
            db.execute(
                "UPDATE proposals SET source=json_set(source,'$.end',999) WHERE rules='english-evidence-v1'"
            )
            db.execute("""UPDATE compilations SET outcome=json_set(outcome,
                '$.candidates[0].source.quote_sha256','invalid', '$.coverage[0].message_sha256','invalid')
                WHERE rules='english-evidence-v1'""")
            db.execute("UPDATE memory_bank_entries SET wording_sha256='invalid'")
        failed = self.cli("verify", "--deep")
        self.assertEqual(failed.returncode, 1)
        self.assertNotIn(SYNTHETIC_TEXT, failed.stdout + failed.stderr)
        report = json.loads(failed.stdout)
        self.assertFalse(report["ok"])
        self.assertEqual(
            report["issues"],
            {
                "original_byte_layout": 1,
                "original_sha256": 1,
                "proposal_source_span": 1,
                "compiled_source_span": 1,
                "compiled_turn_sha256": 1,
                "bank_entry_sha256": 1,
            },
        )
        failed_backup = self.cli("backup", str(self.backup))
        self.assertEqual(failed_backup.returncode, 1)
        self.assertIn("failed verification", failed_backup.stderr)
        self.assertNotIn(OWNER, failed_backup.stderr)
        self.assertFalse(self.backup.exists())
        self.assertEqual(list(self.root.iterdir()), [self.source])

    def test_shallow_verifies_schema_foreign_keys_and_ledgers(self):
        with open_vault(self.source, ORIGINAL) as db:
            db.execute("PRAGMA foreign_keys=OFF")
            db.execute("INSERT INTO source_blocks VALUES(999,0,x'FF')")
            db.execute("DELETE FROM review_history")
            db.execute("DELETE FROM body_index_docsize")
        issues = json.loads(self.cli("verify").stdout)["issues"]
        self.assertEqual(issues["foreign_keys"], 1)
        self.assertEqual(issues["fts_document_ledger"], 1)
        self.assertEqual(issues["review_head_mismatch"], 1)
        with open_vault(self.source, ORIGINAL) as db:
            db.execute("DROP INDEX proposals_for_review")
        self.assertEqual(
            json.loads(self.cli("verify").stdout)["issues"]["required_schema"], 1
        )

    def test_encrypted_page_damage_is_rejected_without_publishing(self):
        with self.source.open("r+b") as file:
            # Authenticate a deliberately corrupted encrypted page away from the file header.
            file.seek(-24, os.SEEK_END)
            byte = file.read(1)
            file.seek(-1, os.SEEK_CUR)
            file.write(bytes([byte[0] ^ 1]))
        check = self.cli("verify")
        self.assertEqual(check.returncode, 1)
        self.assertEqual(json.loads(check.stdout)["issues"]["cipher_page_integrity"], 1)
        self.assertEqual(self.cli("backup", str(self.backup)).returncode, 1)
        self.assertFalse(self.backup.exists())

    def test_incremental_backup_during_committed_wal_write(self):
        with open_vault(self.source, ORIGINAL) as db:
            self.assertEqual(db.execute("PRAGMA journal_mode=WAL").fetchone()[0], "wal")
        first_step = threading.Event()
        commit_finished = threading.Event()
        second = self.make_zip("new log", "A new turn during backup.", BLOCK + 321)

        def import_during_copy():
            self.assertTrue(first_step.wait(10))
            try:
                with open_vault(self.source, ORIGINAL) as writer:
                    return self.import_zip(writer, second)
            finally:
                commit_finished.set()

        class SourceDuringCopy:
            def __init__(self, source):
                self.source = source

            def backup(self, destination, *, pages, progress, sleep):
                def with_writer(status, remaining, total):
                    if status == sql.SQLITE_OK and not first_step.is_set():
                        first_step.set()
                        if not commit_finished.wait(10):
                            raise AssertionError(
                                "The concurrent writer did not commit between page steps."
                            )
                    progress(status, remaining, total)

                return self.source.backup(
                    destination, pages=pages, progress=with_writer, sleep=sleep
                )

        with ThreadPoolExecutor(max_workers=1) as executor:
            written = executor.submit(import_during_copy)
            with open_vault(self.source, ORIGINAL, readonly=True) as source:
                report = backup_vault(
                    SourceDuringCopy(source), self.backup, REPLACEMENT
                )
            self.assertEqual(written.result(timeout=10)["snapshot"], 3)
        self.assertTrue(report["ok"])
        self.assertEqual(report["counts"]["original_files"], 3)
        self.assertEqual(
            report["counts"]["original_bytes_hashed"], len(self.payload) + len(second)
        )
        self.assertEqual(list(self.root.glob(self.backup.name + "-*")), [])
        with open_vault(self.backup, REPLACEMENT, readonly=True) as copied:
            self.assertEqual(
                copied.execute("PRAGMA journal_mode").fetchone()[0], "delete"
            )
            self.assertEqual(verify_vault(copied, deep=True), report)

    def test_busy_source_stops_copy_when_progress_stalls(self):
        with (
            open_vault(self.source, ORIGINAL, readonly=True) as source,
            open_vault(self.source, ORIGINAL) as writer,
            open_vault(self.backup, REPLACEMENT, create=True) as destination,
        ):
            writer.execute("BEGIN EXCLUSIVE")
            source.execute("PRAGMA busy_timeout=10")
            with self.assertRaisesRegex(VaultError, "stayed busy"):
                _copy_pages(source, destination, stall_timeout=0.01)
            writer.rollback()
