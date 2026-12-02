"""Exercise import differences and explicit re-review using synthetic archives."""

import copy
import io
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from sharedmind_vault.banks import add_to_bank, create_bank, list_bank_items
from sharedmind_vault.database import VaultError, forget_snapshot, open_vault
from sharedmind_vault.demo import conversation
from sharedmind_vault.ingest import import_seekable
from sharedmind_vault.query import evidence_ref
from sharedmind_vault.reconcile import carry_forward, version_changes
from sharedmind_vault.recovery import verify_vault
from sharedmind_vault.review import (
    compile_and_store,
    decide,
    get_candidate,
    review_history,
    select_excerpt,
)

OWNER = "synthetic review owner"
PASSPHRASE = "synthetic reconciliation key"
ANCHOR = "For tea, I prefer jasmine."


class ReconciliationTests(unittest.TestCase):
    def setUp(self):
        temporary = self.enterContext(tempfile.TemporaryDirectory())
        self.path = Path(temporary) / "archive.smvault"
        self.db = self.enterContext(open_vault(self.path, PASSPHRASE, create=True))
        self.original = conversation(
            "notebook",
            "Synthetic notebook",
            [
                ("user", "Tea menu context."),
                ("user", ANCHOR),
                ("assistant", "Saved for this session."),
            ],
        )
        self.capture(self.original)
        self.prior = self.keep(1, "node-2")

    def capture(self, document, account=OWNER):
        return self.capture_many([document], account)

    def capture_many(self, documents, account=OWNER):
        return import_seekable(
            self.db,
            io.BytesIO(json.dumps(documents).encode()),
            "fixture.json",
            account,
        )

    def keep(
        self, version, node, account=OWNER, wording="Jasmine tea is my preference."
    ):
        digest = self.db.execute(
            "SELECT digest FROM versions WHERE id=?", (version,)
        ).fetchone()[0]
        ref = evidence_ref(account, digest, node)
        saved = select_excerpt(self.db, account, ref, 0, len(ANCHOR))
        decide(self.db, account, saved["id"], "kept", "Tea", wording)
        return saved["id"]

    def cli(self, *args):
        return subprocess.run(
            [
                sys.executable,
                "-m",
                "sharedmind_vault.cli",
                "--vault",
                str(self.path),
                "--passphrase-stdin",
                *args,
                "--account",
                OWNER,
            ],
            input=PASSPHRASE + "\n",
            text=True,
            capture_output=True,
            timeout=20,
            check=True,
        )

    def test_cli_append_preview_and_apply_once_with_separate_bank_membership(self):
        create_bank(self.db, OWNER, "Tea choices")
        add_to_bank(self.db, OWNER, "Tea choices", self.prior)
        self.assertEqual(len(list_bank_items(self.db, OWNER, "Tea choices")), 1)
        updated = conversation(
            "notebook",
            "Synthetic notebook",
            [
                ("user", "Tea menu context."),
                ("user", ANCHOR),
                ("assistant", "Saved for this session."),
                ("user", "New tasting event."),
            ],
        )
        self.capture(updated)
        changes = json.loads(self.cli("changes", "2", "--limit", "1").stdout)
        self.assertEqual(changes["previous_version"], 1)
        self.assertEqual(changes["counts"]["added"], 1)
        self.assertEqual(changes["counts"]["child_order"], 1)
        self.assertEqual(changes["next_offset"], 1)
        self.assertEqual(changes["prior_reviews"]["items"][0]["id"], self.prior)
        plan = json.loads(self.cli("carry-forward", "2", self.prior).stdout)
        self.assertTrue(plan["eligible"], plan)
        self.assertEqual(plan["previous"]["quote"], ANCHOR)
        self.assertEqual(plan["current"]["quote"], ANCHOR)
        self.assertNotEqual(plan["previous"]["ref"], plan["current"]["ref"])
        self.assertEqual(plan["previous"]["wording"], "Jasmine tea is my preference.")
        apply_args = (
            "carry-forward",
            "2",
            self.prior,
            "--confirm",
            plan["confirmation"],
        )
        first = json.loads(self.cli(*apply_args).stdout)
        repeat = json.loads(self.cli(*apply_args).stdout)
        self.assertFalse(first["already_applied"])
        self.assertTrue(repeat["already_applied"])
        self.assertEqual(first["candidate"], repeat["candidate"])
        [entry] = review_history(self.db, OWNER, first["candidate"])
        self.assertEqual(entry["event"], "carry_forward")
        self.assertEqual(entry["related"], self.prior)
        self.assertEqual(entry["wording"], "Jasmine tea is my preference.")
        self.assertEqual(list_bank_items(self.db, OWNER, "Tea choices"), [])
        self.assertTrue(verify_vault(self.db, deep=True)["ok"])
        forget_snapshot(self.db, 1)
        self.assertIsNone(
            review_history(self.db, OWNER, first["candidate"])[0]["related"]
        )
        self.assertTrue(verify_vault(self.db, deep=True)["ok"])

    def test_edited_hidden_and_alternate_evidence_never_carries(self):
        edited = copy.deepcopy(self.original)
        edited["mapping"]["node-2"]["message"]["content"]["parts"] = [
            "For tea, I prefer oolong."
        ]
        self.capture(edited)
        plan = carry_forward(self.db, OWNER, 2, self.prior)
        self.assertEqual(plan["reason"], "content_changed")
        self.assertNotIn("confirmation", plan)
        self.assertEqual(plan["current"]["quote"], "For tea, I prefer oolong.")

        hidden = copy.deepcopy(self.original)
        hidden["mapping"]["node-2"]["message"]["metadata"] = {
            "is_visually_hidden_from_conversation": True
        }
        hidden["mapping"]["node-2"]["message"]["content"]["parts"] = [
            "Hidden synthetic marker"
        ]
        self.capture(hidden)
        diff = version_changes(self.db, OWNER, 3)
        self.assertEqual(diff["counts"]["visibility"], 1)
        self.assertNotIn("Hidden synthetic marker", json.dumps(diff))
        self.assertIn(
            "Hidden synthetic marker",
            json.dumps(version_changes(self.db, OWNER, 3, include_hidden=True)),
        )

        fork = copy.deepcopy(self.original)
        fork["current_node"] = "node-1"
        fork["mapping"]["node-2"]["message"]["content"]["parts"] = [
            "Alternate synthetic marker"
        ]
        self.capture(fork)
        diff = version_changes(self.db, OWNER, 4)
        self.assertGreaterEqual(diff["counts"]["branch"], 1)
        self.assertNotIn("Alternate synthetic marker", json.dumps(diff))
        self.assertIn(
            "Alternate synthetic marker",
            json.dumps(version_changes(self.db, OWNER, 4, include_alternates=True)),
        )

    def test_role_and_reordered_ancestry_require_new_review(self):
        role = copy.deepcopy(self.original)
        role["mapping"]["node-2"]["message"]["author"]["role"] = "assistant"
        self.capture(role)
        self.assertEqual(
            carry_forward(self.db, OWNER, 2, self.prior)["reason"], "role_changed"
        )
        alternative = copy.deepcopy(role["mapping"]["node-3"])
        alternative["id"] = "alternate"
        alternative["message"]["id"] = "alternate"
        alternative["parent"] = "node-1"
        role["mapping"]["alternate"] = alternative
        role["mapping"]["node-1"]["children"].append("alternate")
        self.capture(role)
        prior = self.keep(3, "node-2")
        role["mapping"]["node-1"]["children"].reverse()
        self.capture(role)
        self.assertEqual(
            carry_forward(self.db, OWNER, 4, prior)["reason"], "ancestry_changed"
        )

    def test_stale_preview_cross_account_and_existing_review_block_overrides(self):
        appended = conversation(
            "notebook",
            "Synthetic notebook",
            [
                ("user", "Tea menu context."),
                ("user", ANCHOR),
                ("assistant", "Saved for this session."),
                ("user", "An additional turn."),
            ],
        )
        self.capture(appended)
        initial = carry_forward(self.db, OWNER, 2, self.prior)
        with self.assertRaises(VaultError):
            carry_forward(self.db, "other synthetic account", 2, self.prior)
        target = self.keep(2, "node-2", wording="An independent choice.")
        with self.assertRaises(VaultError):
            carry_forward(
                self.db, OWNER, 2, self.prior, confirmation=initial["confirmation"]
            )
        self.assertEqual(
            get_candidate(self.db, OWNER, target)["edited_text"],
            "An independent choice.",
        )
        appended["title"] = "A newer import"
        self.capture(appended)
        with self.assertRaises(VaultError):
            carry_forward(
                self.db, OWNER, 2, self.prior, confirmation=initial["confirmation"]
            )
        self.assertEqual(version_changes(self.db, OWNER, 3)["previous_version"], 2)

    def test_reuses_exact_pending_compiler_candidate_and_rejects_new_revision(self):
        updated = copy.deepcopy(self.original)
        updated["title"] = "New import"
        self.capture(updated)
        outcome = compile_and_store(self.db, OWNER, 2)
        [candidate] = outcome["candidates"]
        preview = carry_forward(self.db, OWNER, 2, self.prior)
        self.assertEqual(preview["target_candidate"], candidate["id"])
        result = carry_forward(
            self.db, OWNER, 2, self.prior, confirmation=preview["confirmation"]
        )
        self.assertEqual(result["candidate"], candidate["id"])
        decide(
            self.db,
            OWNER,
            candidate["id"],
            "kept",
            "Different title",
            "Later independent wording.",
        )
        with self.assertRaises(VaultError):
            carry_forward(
                self.db, OWNER, 2, self.prior, confirmation=preview["confirmation"]
            )
        self.assertTrue(verify_vault(self.db, deep=True)["ok"])

    def test_removed_turn_and_changed_prior_revision_after_recapture(self):
        newest = conversation(
            "notebook",
            "Synthetic notebook",
            [
                ("user", "Tea menu context."),
                ("user", ANCHOR),
            ],
        )
        self.capture(newest)
        [removed] = [
            item
            for item in version_changes(self.db, OWNER, 2)["items"]
            if item["state"] == "removed"
        ]
        self.assertEqual(removed["previous"]["excerpt"], "Saved for this session.")
        self.assertIsNone(removed["current"])
        old_plan = carry_forward(self.db, OWNER, 2, self.prior)
        control = conversation(
            "control", "Synthetic control", [("user", "Other topic")]
        )
        self.capture_many([self.original, control])
        decide(
            self.db,
            OWNER,
            self.prior,
            "kept",
            "Tea",
            "Reviewed wording revised before recapture.",
        )
        self.capture_many([newest, control])
        replacement = carry_forward(self.db, OWNER, 2, self.prior)
        self.assertEqual(replacement["prior_revision"], 2)
        self.assertEqual(replacement["current_version"], old_plan["current_version"])
        self.assertNotEqual(replacement["confirmation"], old_plan["confirmation"])
        with self.assertRaisesRegex(VaultError, "Preview again"):
            carry_forward(
                self.db, OWNER, 2, self.prior, confirmation=old_plan["confirmation"]
            )
        self.assertTrue(
            carry_forward(
                self.db, OWNER, 2, self.prior, confirmation=replacement["confirmation"]
            )["candidate"]
        )

    def test_matching_hidden_turn_has_no_current_quote_or_confirmation(self):
        updated = copy.deepcopy(self.original)
        updated["mapping"]["node-2"]["message"]["metadata"] = {
            "is_visually_hidden_from_conversation": True
        }
        self.capture(updated)
        preview = carry_forward(self.db, OWNER, 2, self.prior)
        self.assertFalse(preview["eligible"])
        self.assertEqual(preview["reason"], "audience_changed")
        self.assertNotIn("quote", preview["current"])
        self.assertNotIn("confirmation", preview)
