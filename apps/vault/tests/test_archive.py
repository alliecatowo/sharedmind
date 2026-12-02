"""Acceptance tests for the local CLI with a real on-disk SQLCipher vault."""

import hashlib
import io
import json
import sqlite3
import stat
import tempfile
import unittest
from contextlib import closing, redirect_stderr, redirect_stdout
from pathlib import Path
from unittest.mock import patch
from zipfile import ZIP_STORED, ZipFile, ZipInfo

from sharedmind_vault.cli import main
from sharedmind_vault.database import BLOCK, open_vault

PASSPHRASE = "synthetic archive acceptance passphrase"
FIXTURE = Path(__file__).parent / "fixtures" / "chatgpt-branches.json"


def fixture():
    return json.loads(FIXTURE.read_text(encoding="utf-8"))


def conversation(identifier, text):
    return {
        "id": identifier,
        "title": "Synthetic " + identifier,
        "current_node": "node",
        "mapping": {
            "node": {
                "id": "node",
                "parent": None,
                "children": [],
                "message": {
                    "id": "message",
                    "author": {"role": "user"},
                    "content": {"parts": [text]},
                },
            },
        },
    }


def json_bytes(*records):
    return json.dumps(records, ensure_ascii=False).encode("utf-8")


class ArchiveAcceptanceTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(prefix="sharedmind-archive-test-")
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.vault = self.root / "archive.smvault"
        self.cli("init")

    def cli(self, command, *args, expected=0, passphrase=PASSPHRASE):
        stdout = io.StringIO()
        stderr = io.StringIO()
        argv = [
            "--vault",
            str(self.vault),
            "--passphrase-stdin",
            command,
            *map(str, args),
        ]
        with (
            patch("sys.stdin", io.StringIO(passphrase + "\n")),
            redirect_stdout(stdout),
            redirect_stderr(stderr),
        ):
            status = main(argv)
        self.assertEqual(status, expected, stderr.getvalue())
        if expected:
            self.assertEqual(stdout.getvalue(), "")
            self.assertTrue(stderr.getvalue().startswith("Vault error:"))
            return stderr.getvalue()
        self.assertEqual(stderr.getvalue(), "")
        return json.loads(stdout.getvalue())

    def zip(self, filename, members):
        path = self.root / filename
        with ZipFile(path, "w", compression=ZIP_STORED) as bundle:
            bundle.comment = b"synthetic source archive comment"
            for name, body in members:
                info = ZipInfo(name, (2025, 4, 12, 10, 30, 0))
                info.comment = b"member metadata"
                bundle.writestr(info, body)
        return path

    def table_counts(self):
        with open_vault(self.vault, PASSPHRASE) as db:
            tables = ("snapshots", "source_blocks", "appearances", "versions", "nodes")
            return {
                table: db.execute(f"SELECT count(*) FROM {table}").fetchone()[0]
                for table in tables
            }

    def test_init_encryption_rejects_default_sqlite_and_wrong_passphrase(self):
        source_marker = "archiveencryptionmarker"
        source = self.root / "conversations.json"
        source.write_bytes(json_bytes(conversation("encrypted", source_marker)))
        self.cli("import", source)
        self.assertEqual(stat.S_IMODE(self.vault.stat().st_mode), 0o600)
        before = self.vault.read_bytes()
        self.assertFalse(before.startswith(b"SQLite format 3\x00"))
        self.assertNotIn(source_marker.encode(), before)
        with (
            closing(
                sqlite3.connect(f"{self.vault.as_uri()}?mode=ro", uri=True)
            ) as default_db,
            self.assertRaises(sqlite3.DatabaseError),
        ):
            default_db.execute("SELECT name FROM sqlite_master").fetchall()
        with open_vault(self.vault, PASSPHRASE) as db:
            self.assertTrue(db.execute("PRAGMA cipher_version").fetchone()[0])
        bad_passphrase = "not the synthetic archive passphrase"
        output = self.cli("snapshots", expected=1, passphrase=bad_passphrase)
        self.assertIn("Could not unlock vault", output)
        self.assertNotIn(bad_passphrase, output)
        self.assertIn("already exists", self.cli("init", expected=1))
        self.assertEqual(self.vault.read_bytes(), before)
        self.assertEqual(len(self.cli("search", source_marker)), 1)

    def test_exact_zip_round_trip_and_explicit_hidden_and_alternate_search(self):
        record = fixture()
        record["mapping"]["alternate"]["children"] = ["alternate-hidden"]
        record["mapping"]["alternate-hidden"] = {
            "id": "alternate-hidden",
            "parent": "alternate",
            "children": [],
            "message": {
                "id": "m-alternate-hidden",
                "author": {"role": "tool"},
                "content": {"parts": ["alternativeprivatephrase"]},
                "metadata": {"is_visually_hidden_from_conversation": True},
            },
        }
        attachment = hashlib.shake_256(b"synthetic ZIP attachment").digest(BLOCK + 37)
        imported = self.zip(
            "full-export.zip",
            [
                ("account/conversations.json", json_bytes(record)),
                ("assets/synthetic-file.bin", attachment),
                ("../untrusted-filename.bin", b"preserved as archive data"),
                ("account/preferences.json", b'{"fixture":true}'),
            ],
        )
        original = imported.read_bytes()
        receipt = self.cli("import", imported)
        self.assertEqual(receipt["sha256"], hashlib.sha256(original).hexdigest())
        self.assertFalse(receipt["already_imported"])
        self.assertEqual(receipt["report"]["members"], 4)
        self.assertEqual(receipt["report"]["conversations"], 1)
        self.assertEqual(receipt["report"]["nodes"], len(record["mapping"]))
        self.assertGreaterEqual(self.table_counts()["source_blocks"], 2)

        [user_hit] = self.cli("search", "lentils")
        self.assertEqual(
            (user_hit["node"], user_hit["active"], user_hit["visible"]), ("user", 1, 1)
        )
        shown = self.cli("show", user_hit["ref"])
        self.assertEqual(shown["raw"], record["mapping"]["user"])
        self.assertEqual(
            set(shown["attachments"]),
            {"file-service://synthetic-image", "synthetic-file"},
        )
        self.assertEqual(
            shown["sources"],
            [
                {
                    "snapshot": receipt["snapshot"],
                    "member": "account/conversations.json",
                    "conversation_offset": 0,
                }
            ],
        )
        read = self.cli("conversation", user_hit["version"])
        self.assertEqual(
            {node["node"] for node in read["nodes"]}, set(record["mapping"])
        )
        self.assertEqual(self.cli("search", "Alternate answer"), [])
        [alternate] = self.cli("search", "Alternate answer", "--include-alternates")
        self.assertEqual(
            (alternate["node"], alternate["active"], alternate["visible"]),
            ("alternate", 0, 1),
        )
        self.assertEqual(self.cli("search", "System context"), [])
        [system] = self.cli("search", "System context", "--include-hidden")
        self.assertEqual(
            (system["node"], system["active"], system["visible"]), ("system", 1, 0)
        )
        for flag in ("--include-alternates", "--include-hidden"):
            self.assertEqual(self.cli("search", "alternativeprivatephrase", flag), [])
        [both] = self.cli(
            "search",
            "alternativeprivatephrase",
            "--include-alternates",
            "--include-hidden",
        )
        self.assertEqual(
            (both["node"], both["active"], both["visible"]), ("alternate-hidden", 0, 0)
        )

        imported.unlink()
        target = self.root / "restored.zip"
        exported = self.cli("export", receipt["snapshot"], target)
        self.assertTrue(exported["checksum_verified"])
        self.assertEqual(target.read_bytes(), original)
        with ZipFile(target) as bundle:
            self.assertEqual(bundle.read("assets/synthetic-file.bin"), attachment)
            self.assertEqual(
                bundle.read("../untrusted-filename.bin"), b"preserved as archive data"
            )
        self.assertFalse((self.root / "untrusted-filename.bin").exists())
        self.assertEqual(
            self.cli("reindex", receipt["snapshot"])["nodes"], len(record["mapping"])
        )
        self.assertEqual(self.cli("search", "lentils")[0]["ref"], user_hit["ref"])

        self.cli(
            "forget",
            receipt["snapshot"],
            "--confirm-snapshot",
            receipt["snapshot"] + 1,
            expected=1,
        )
        self.assertEqual(self.cli("search", "lentils")[0]["ref"], user_hit["ref"])
        self.cli(
            "forget", receipt["snapshot"], "--confirm-snapshot", receipt["snapshot"]
        )
        self.assertEqual(self.cli("snapshots"), [])
        self.assertEqual(self.cli("search", "lentils"), [])
        self.cli("show", user_hit["ref"], expected=1)
        self.assertEqual(set(self.table_counts().values()), {0})

    def test_repeated_import_versions_and_identical_bytes_across_accounts(self):
        original = conversation("same-conversation", "initialmaterial")
        source = self.root / "initial.json"
        source.write_bytes(json_bytes(original))
        first = self.cli("import", source)
        repeated = self.cli("import", source)
        self.assertTrue(repeated["already_imported"])
        self.assertEqual(repeated["snapshot"], first["snapshot"])
        self.assertEqual(repeated["report"], first["report"])
        other_account = "separate/β"
        other = self.cli("import", source, "--account", other_account)
        self.assertFalse(other["already_imported"])
        self.assertEqual(first["sha256"], other["sha256"])
        self.assertNotEqual(first["snapshot"], other["snapshot"])

        [first_hit] = self.cli("search", "initialmaterial")
        [other_hit] = self.cli("search", "initialmaterial", "--account", other_account)
        self.assertNotEqual(first_hit["ref"], other_hit["ref"])
        self.assertNotEqual(first_hit["version"], other_hit["version"])
        self.assertEqual(first_hit["digest"], other_hit["digest"])
        self.cli(
            "conversation", first_hit["version"], "--account", other_account, expected=1
        )
        self.assertEqual(
            self.cli("show", other_hit["ref"])["sources"][0]["snapshot"],
            other["snapshot"],
        )

        repack = self.zip(
            "repacked.zip",
            [("conversations.json", json_bytes(original)), ("metadata.json", b"{}")],
        )
        repeated_version = self.cli("import", repack)
        self.assertEqual(repeated_version["report"]["new_conversation_versions"], 0)
        self.assertEqual(
            self.cli("search", "initialmaterial")[0]["ref"], first_hit["ref"]
        )
        second_file = self.root / "second.json"
        second_file.write_bytes(
            json_bytes(conversation("same-conversation", "changedmaterial"))
        )
        second = self.cli("import", second_file)
        [second_hit] = self.cli("search", "changedmaterial")
        self.assertEqual(self.cli("conversations")[0]["version"], second_hit["version"])
        self.assertNotEqual(first_hit["ref"], second_hit["ref"])
        self.assertEqual(self.cli("search", "initialmaterial"), [])
        self.assertEqual(
            self.cli("search", "changedmaterial", "--account", other_account), []
        )
        self.assertEqual(
            [
                item["snapshot"]
                for item in self.cli("show", first_hit["ref"])["sources"]
            ],
            [first["snapshot"], repeated_version["snapshot"]],
        )

        self.cli("forget", first["snapshot"], "--confirm-snapshot", first["snapshot"])
        self.assertEqual(
            self.cli("show", first_hit["ref"])["sources"][0]["snapshot"],
            repeated_version["snapshot"],
        )
        self.cli("forget", second["snapshot"], "--confirm-snapshot", second["snapshot"])
        self.assertEqual(
            self.cli("search", "initialmaterial")[0]["ref"], first_hit["ref"]
        )
        self.cli(
            "forget",
            repeated_version["snapshot"],
            "--confirm-snapshot",
            repeated_version["snapshot"],
        )
        self.cli("show", first_hit["ref"], expected=1)
        self.assertEqual(
            self.cli("search", "initialmaterial", "--account", other_account)[0]["ref"],
            other_hit["ref"],
        )

    def test_malformed_members_report_partial_index_with_original_still_restorable(
        self,
    ):
        good = json_bytes(
            conversation("good", "usableconversation"), {"id": "missing-mapping"}
        )
        partial = json_bytes(conversation("partial", "partialconversation"))[:-1] + b","
        bad_member = "damaged/conversations-7.json"
        with self.assertWarnsRegex(UserWarning, "Duplicate name"):
            path = self.zip(
                "malformed.zip",
                [
                    ("conversations.json", good),
                    ("nested/conversations_2.json", b'{"unexpected": "shape"}'),
                    ("conversations-3.json", partial),
                    ("ignored.json", b"not a conversation"),
                    (
                        "conversations.json",
                        json_bytes(conversation("duplicate", "notmixedintorecords")),
                    ),
                    (
                        bad_member,
                        json_bytes(conversation("damaged", "crcneverindexed")),
                    ),
                ],
            )
        with ZipFile(path) as bundle:
            member = bundle.getinfo(bad_member)
            start = (
                member.header_offset
                + 30
                + len(member.filename.encode())
                + len(member.extra)
            )
        with path.open("r+b") as raw:
            raw.seek(start)
            raw.write(b"?")
        original = path.read_bytes()
        saved = self.cli("import", path)
        report = saved["report"]
        self.assertEqual(report["members"], 6)
        self.assertEqual(report["conversations"], 2)
        self.assertEqual(report["nodes"], 2)
        self.assertEqual(
            report["issues"],
            {
                "duplicate_member_name": 1,
                "expected_conversation_array": 1,
                "incomplete_json_index": 1,
                "unindexable_conversation": 1,
                "unreadable_zip_member": 1,
            },
        )
        self.assertEqual(
            {item["member"] for item in report["examples"]},
            {
                "conversations.json",
                "nested/conversations_2.json",
                "conversations-3.json",
                bad_member,
            },
        )
        self.assertEqual(len(self.cli("search", "usableconversation")), 1)
        self.assertEqual(len(self.cli("search", "partialconversation")), 1)
        self.assertEqual(self.cli("search", "notmixedintorecords"), [])
        self.assertEqual(self.cli("search", "crcneverindexed"), [])
        exported = self.root / "restored-malformed.zip"
        self.cli("export", saved["snapshot"], exported)
        self.assertEqual(exported.read_bytes(), original)

    def test_export_checks_checksum_and_never_replaces_destination(self):
        source = self.root / "single.json"
        source.write_bytes(json_bytes(conversation("checksum", "checksum test")))
        saved = self.cli("import", source)
        path = self.root / "existing-export.json"
        path.write_bytes(b"keep this destination")
        self.assertIn(
            "Choose a new destination",
            self.cli("export", saved["snapshot"], path, expected=1),
        )
        self.assertEqual(path.read_bytes(), b"keep this destination")
        dangling = self.root / "dangling-export.json"
        absent = self.root / "does-not-exist.json"
        dangling.symlink_to(absent)
        self.cli("export", saved["snapshot"], dangling, expected=1)
        self.assertTrue(dangling.is_symlink())
        self.assertFalse(absent.exists())

        with open_vault(self.vault, PASSPHRASE) as db:
            [block] = db.execute(
                "SELECT data FROM source_blocks WHERE snapshot=? AND ordinal=0",
                (saved["snapshot"],),
            ).fetchone()
            tampered = bytes([block[0] ^ 1]) + block[1:]
            db.execute(
                "UPDATE source_blocks SET data=? WHERE snapshot=? AND ordinal=0",
                (tampered, saved["snapshot"]),
            )
        destination = self.root / "unpublished-export.json"
        self.assertIn(
            "source checksum mismatch",
            self.cli("export", saved["snapshot"], destination, expected=1),
        )
        self.assertFalse(destination.exists())
        self.assertEqual(list(self.root.glob(".sharedmind-export-*")), [])

    def test_failed_import_rolls_back_raw_and_derived_rows_then_allows_retry(self):
        old = self.root / "old.json"
        old.write_bytes(json_bytes(conversation("retained", "priortransaction")))
        self.cli("import", old)
        baseline = self.table_counts()
        before = self.cli("snapshots")
        failing = self.zip(
            "fails-midway.zip",
            [
                (
                    "conversations.json",
                    json_bytes(
                        conversation("first", "insertedbeforefailure"),
                        conversation("second", "simulatedfailure"),
                    ),
                )
            ],
        )
        with open_vault(self.vault, PASSPHRASE) as db:
            db.execute("""
                CREATE TRIGGER acceptance_abort_insert BEFORE INSERT ON nodes
                WHEN NEW.body = 'simulatedfailure' BEGIN
                SELECT RAISE(ABORT, 'synthetic import write failure');
                END
            """)
        self.assertIn(
            "synthetic import write failure", self.cli("import", failing, expected=1)
        )
        self.assertEqual(self.table_counts(), baseline)
        self.assertEqual(self.cli("snapshots"), before)
        self.assertEqual(self.cli("search", "insertedbeforefailure"), [])
        self.assertEqual(len(self.cli("search", "priortransaction")), 1)
        with open_vault(self.vault, PASSPHRASE) as db:
            db.execute("DROP TRIGGER acceptance_abort_insert")
        receipt = self.cli("import", failing)
        self.assertFalse(receipt["already_imported"])
        self.assertEqual(receipt["report"]["conversations"], 2)
        self.assertEqual(len(self.cli("search", "insertedbeforefailure")), 1)

    def test_reindex_recovers_budget_excluded_records_and_rolls_back_failed_rebuild(
        self,
    ):
        large = json_bytes(conversation("large", "budgetedmaterial")) + b" " * (
            BLOCK + 1
        )
        source = self.zip("needs-reindex.zip", [("conversations.json", large)])
        original = source.read_bytes()
        saved = self.cli("import", source, "--index-mib", 1)
        self.assertEqual(saved["report"]["conversations"], 0)
        self.assertEqual(saved["report"]["issues"]["index_byte_budget_exceeded"], 1)
        self.assertEqual(self.cli("search", "budgetedmaterial"), [])
        source.unlink()
        restored = self.cli("reindex", saved["snapshot"], "--index-mib", 2)
        self.assertEqual(restored["conversations"], 1)
        self.assertEqual(restored["issues"], {})
        [hit] = self.cli("search", "budgetedmaterial")
        before = self.cli("snapshots")
        with open_vault(self.vault, PASSPHRASE) as db:
            db.execute("""
                CREATE TRIGGER acceptance_abort_rebuild BEFORE INSERT ON appearances BEGIN
                SELECT RAISE(ABORT, 'synthetic index write failure');
                END
            """)
        self.assertIn(
            "synthetic index write failure",
            self.cli("reindex", saved["snapshot"], "--index-mib", 2, expected=1),
        )
        self.assertEqual(self.cli("snapshots"), before)
        self.assertEqual(self.cli("search", "budgetedmaterial"), [hit])
        self.assertEqual(
            self.cli("show", hit["ref"])["sources"][0]["snapshot"], saved["snapshot"]
        )
        exported = self.root / "restored-reindex.zip"
        self.cli("export", saved["snapshot"], exported)
        self.assertEqual(exported.read_bytes(), original)


if __name__ == "__main__":
    unittest.main()
