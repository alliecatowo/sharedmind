"""Exercises explicit bank grants against the encrypted archive and its CLI."""

import hashlib
import io
import json
import stat
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
from unittest.mock import patch

from sharedmind_vault.banks import (
    BANK_FORMAT,
    add_to_bank,
    create_bank,
    export_bank,
    list_banks,
    remove_from_bank,
    show_bank,
)
from sharedmind_vault.cli import main
from sharedmind_vault.database import VaultError, forget_snapshot, open_vault
from sharedmind_vault.ingest import import_file
from sharedmind_vault.review import compile_and_store, decide

PASSPHRASE = "synthetic memory bank test passphrase"


class BankTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.path = self.root / "test.smvault"
        self.db = self.enterContext(open_vault(self.path, PASSPHRASE, create=True))
        self.imports = 0

    def imported(
        self,
        identifier,
        text,
        *,
        account="personal",
        title="Private conversation title",
        prefix="",
    ):
        self.imports += 1
        source = self.root / f"conversation-{self.imports}.json"
        source.write_text(
            prefix
            + json.dumps(
                [
                    {
                        "id": identifier,
                        "title": title,
                        "current_node": "message",
                        "mapping": {
                            "message": {
                                "id": "message",
                                "parent": None,
                                "children": [],
                                "message": {
                                    "id": "provider-id",
                                    "author": {"role": "user"},
                                    "content": {"parts": [text]},
                                },
                            }
                        },
                    }
                ],
                ensure_ascii=False,
            ),
            encoding="utf-8",
        )
        receipt = import_file(self.db, source, account)
        version = self.db.execute(
            "SELECT version FROM appearances WHERE snapshot=?",
            (receipt["snapshot"],),
        ).fetchone()[0]
        [entry] = compile_and_store(self.db, account, version)["candidates"]
        return receipt["snapshot"], entry

    def cli(self, *args, expected=0):
        stdout, stderr = io.StringIO(), io.StringIO()
        argv = ["--vault", str(self.path), "--passphrase-stdin", *map(str, args)]
        with (
            patch("sys.stdin", io.StringIO(PASSPHRASE + "\n")),
            redirect_stdout(stdout),
            redirect_stderr(stderr),
        ):
            status = main(argv)
        self.assertEqual(status, expected, stderr.getvalue())
        if expected:
            self.assertEqual(stdout.getvalue(), "")
            return stderr.getvalue()
        self.assertEqual(stderr.getvalue(), "")
        return json.loads(stdout.getvalue())

    def test_only_explicit_current_kept_candidates_are_added_to_named_banks(self):
        _, candidate = self.imported("formatting", "I prefer concise formatting.")
        _, no_bank = self.imported("ignored", "I prefer the unbanked option.")
        self.assertEqual(list_banks(self.db, "personal"), [])
        self.assertEqual(
            create_bank(self.db, "personal", "Personal"),
            {"name": "Personal", "count": 0},
        )
        create_bank(self.db, "personal", "Professional")
        with self.assertRaisesRegex(VaultError, "already exists"):
            create_bank(self.db, "personal", "Personal")
        with self.assertRaisesRegex(VaultError, "current review"):
            add_to_bank(self.db, "personal", "Personal", candidate["id"])
        decide(self.db, "personal", candidate["id"], "kept")
        decide(self.db, "personal", no_bank["id"], "kept")
        self.assertEqual(show_bank(self.db, "personal", "Personal")["memories"], [])
        self.assertTrue(
            add_to_bank(self.db, "personal", "Personal", candidate["id"])["added"]
        )
        self.assertFalse(
            add_to_bank(self.db, "personal", "Personal", candidate["id"])["added"]
        )
        [entry] = show_bank(self.db, "personal", "Personal")["memories"]
        self.assertEqual(entry["candidateId"], candidate["id"])
        self.assertEqual(entry["title"], "Preference")
        self.assertEqual(entry["text"], candidate["quote"])
        self.assertEqual(show_bank(self.db, "personal", "Professional")["memories"], [])
        self.assertEqual(
            list_banks(self.db, "personal"),
            [
                {"name": "Personal", "count": 1},
                {"name": "Professional", "count": 0},
            ],
        )
        self.assertTrue(
            remove_from_bank(self.db, "personal", "Personal", candidate["id"])[
                "removed"
            ]
        )
        self.assertFalse(
            remove_from_bank(self.db, "personal", "Personal", candidate["id"])[
                "removed"
            ]
        )
        self.assertEqual(show_bank(self.db, "personal", "Personal")["memories"], [])

    def test_cli_exports_only_the_selected_bank_and_its_deliberate_source_refs(self):
        quoted = "I prefer spatial maps."
        _, personal = self.imported("personal", quoted)
        _, work = self.imported("work", "I prefer professional-only drafts.")
        private_wording = "Use spatial maps.\nDraw landmarks in blue. 🌊"
        title = "Map notes"
        decide(self.db, "personal", personal["id"], "kept", title, private_wording)
        decide(self.db, "personal", work["id"], "kept")
        self.cli("bank", "create", "Personal")
        self.cli("bank", "create", "Professional")
        self.cli("bank", "add", "Personal", personal["id"])
        self.cli("bank", "add", "Professional", work["id"])
        path = self.root / "personal-bank.json"
        self.assertEqual(self.cli("bank", "export", "Personal", path)["exported"], 1)
        self.assertEqual(stat.S_IMODE(path.stat().st_mode), 0o600)
        original = path.read_bytes()
        document = json.loads(original)
        self.assertEqual(document, self.cli("bank", "show", "Personal"))
        self.assertEqual(set(document), {"format", "bank", "memories"})
        self.assertEqual(document["format"], BANK_FORMAT)
        expected_digest = hashlib.sha256(
            json.dumps(
                [title, private_wording], ensure_ascii=False, separators=(",", ":")
            ).encode()
        ).hexdigest()
        self.assertEqual(
            document["memories"],
            [
                {
                    "candidateId": personal["id"],
                    "title": title,
                    "text": private_wording,
                    "wording_sha256": expected_digest,
                    "source": {
                        "ref": personal["source"]["ref"],
                        "start": 0,
                        "end": len(quoted),
                        "message_sha256": hashlib.sha256(quoted.encode()).hexdigest(),
                        "quote_sha256": hashlib.sha256(quoted.encode()).hexdigest(),
                    },
                }
            ],
        )
        for private in (
            quoted,
            "professional-only",
            "Private conversation title",
            "provider-id",
        ):
            self.assertNotIn(private.encode(), original)
        self.assertIn(
            "new destination", self.cli("bank", "export", "Personal", path, expected=1)
        )
        self.assertEqual(path.read_bytes(), original)
        with open_vault(self.path, PASSPHRASE, readonly=True) as reader:
            self.assertEqual(show_bank(reader, "personal", "Personal"), document)

    def test_rejects_other_account_add_and_keeps_same_named_banks_separate(self):
        _, first = self.imported("same", "I prefer personal notes.")
        _, second = self.imported("same", "I prefer work notes.", account="work")
        create_bank(self.db, "personal", "Notes")
        create_bank(self.db, "work", "Notes")
        decide(self.db, "personal", first["id"], "kept")
        decide(self.db, "work", second["id"], "kept")
        with self.assertRaisesRegex(VaultError, "current review"):
            add_to_bank(self.db, "work", "Notes", first["id"])
        with self.assertRaisesRegex(VaultError, "current review"):
            add_to_bank(self.db, "personal", "Notes", second["id"])
        add_to_bank(self.db, "personal", "Notes", first["id"])
        add_to_bank(self.db, "work", "Notes", second["id"])
        self.assertFalse(
            remove_from_bank(self.db, "work", "Notes", first["id"])["removed"]
        )
        self.assertEqual(
            show_bank(self.db, "personal", "Notes")["memories"][0]["candidateId"],
            first["id"],
        )
        self.assertEqual(
            self.cli("bank", "show", "Notes", "--account", "work")["memories"][0][
                "candidateId"
            ],
            second["id"],
        )
        path = self.root / "wrong-account.json"
        with self.assertRaisesRegex(VaultError, "not found in this account"):
            export_bank(self.db, "another", "Notes", path)
        self.assertFalse(path.exists())

    def test_review_edits_and_dismissal_clear_membership_instead_of_regranting(self):
        _, proposal = self.imported("editing", "I prefer reviewed text.")
        candidate = proposal["id"]
        create_bank(self.db, "personal", "Notes")
        create_bank(self.db, "personal", "Other")
        decide(self.db, "personal", candidate, "kept", "Draft", "Approved first text.")
        add_to_bank(self.db, "personal", "Notes", candidate)
        add_to_bank(self.db, "personal", "Other", candidate)
        decide(self.db, "personal", candidate, "kept", "Draft", "Approved first text.")
        self.assertEqual(len(show_bank(self.db, "personal", "Notes")["memories"]), 1)
        decide(
            self.db, "personal", candidate, "kept", "Draft", "Revised approved text."
        )
        for bank in ("Notes", "Other"):
            self.assertEqual(show_bank(self.db, "personal", bank)["memories"], [])
        decide(self.db, "personal", candidate, "kept", "Draft", "Approved first text.")
        self.assertEqual(show_bank(self.db, "personal", "Notes")["memories"], [])
        add_to_bank(self.db, "personal", "Notes", candidate)
        decide(self.db, "personal", candidate, "dismissed")
        self.assertEqual(show_bank(self.db, "personal", "Notes")["memories"], [])
        with self.assertRaisesRegex(VaultError, "current review"):
            add_to_bank(self.db, "personal", "Notes", candidate)
        decide(self.db, "personal", candidate, "kept", "Draft", "Approved first text.")
        self.assertEqual(show_bank(self.db, "personal", "Notes")["memories"], [])

    def test_replaced_source_stays_invalidated_if_an_older_version_returns(self):
        old, original = self.imported("versioned", "I prefer older text.")
        candidate = original["id"]
        create_bank(self.db, "personal", "Notes")
        decide(self.db, "personal", candidate, "kept")
        add_to_bank(self.db, "personal", "Notes", candidate)
        self.cli("reindex", old)
        self.assertEqual(len(show_bank(self.db, "personal", "Notes")["memories"]), 1)
        latest, replacement = self.imported("versioned", "I prefer newer text.")
        self.assertNotEqual(replacement["id"], candidate)
        self.assertEqual(show_bank(self.db, "personal", "Notes")["memories"], [])
        forget_snapshot(self.db, latest)
        self.assertEqual(show_bank(self.db, "personal", "Notes")["memories"], [])
        with self.assertRaisesRegex(VaultError, "current review"):
            add_to_bank(self.db, "personal", "Notes", candidate)
        decide(self.db, "personal", candidate, "kept")
        self.assertEqual(show_bank(self.db, "personal", "Notes")["memories"], [])
        add_to_bank(self.db, "personal", "Notes", candidate)
        self.assertEqual(len(show_bank(self.db, "personal", "Notes")["memories"]), 1)
        forget_snapshot(self.db, old)
        self.assertEqual(show_bank(self.db, "personal", "Notes")["memories"], [])
        with self.assertRaisesRegex(VaultError, "current review"):
            add_to_bank(self.db, "personal", "Notes", candidate)

    def test_forgetting_latest_appearance_revokes_a_still_retained_version(self):
        _, original = self.imported("versioned", "I prefer original text.")
        newer, _ = self.imported("versioned", "I prefer against this other style.")
        restored, repeated = self.imported(
            "versioned",
            "I prefer original text.",
            prefix="\n",
        )
        candidate = original["id"]
        self.assertEqual(repeated["id"], candidate)
        create_bank(self.db, "personal", "Notes")
        decide(self.db, "personal", candidate, "kept")
        add_to_bank(self.db, "personal", "Notes", candidate)
        forget_snapshot(self.db, restored)
        self.assertEqual(show_bank(self.db, "personal", "Notes")["memories"], [])
        forget_snapshot(self.db, newer)
        with self.assertRaisesRegex(VaultError, "current review"):
            add_to_bank(self.db, "personal", "Notes", candidate)

    def test_bank_export_refuses_to_publish_a_snapshot_with_a_bad_wording_checksum(
        self,
    ):
        _, proposal = self.imported("tamper", "I prefer intact wording.")
        create_bank(self.db, "personal", "Notes")
        decide(self.db, "personal", proposal["id"], "kept")
        add_to_bank(self.db, "personal", "Notes", proposal["id"])
        self.db.execute("UPDATE memory_bank_entries SET wording_sha256=?", ("0" * 64,))
        path = self.root / "tampered.json"
        with self.assertRaisesRegex(VaultError, "wording checksum mismatch"):
            export_bank(self.db, "personal", "Notes", path)
        self.assertFalse(path.exists())
        self.assertEqual(list(self.root.glob(".sharedmind-export-*")), [])


if __name__ == "__main__":
    unittest.main()
