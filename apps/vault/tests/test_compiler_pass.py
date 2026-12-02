import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from uuid import uuid4

from sharedmind_vault import compiler_pass, database
from sharedmind_vault.compiler import MODEL_EXCERPT_VERSION
from sharedmind_vault.database import VaultError, forget_snapshot, open_vault
from sharedmind_vault.demo import conversation
from sharedmind_vault.ingest import import_file
from sharedmind_vault.query import list_conversations
from sharedmind_vault.recovery import verify_vault
from sharedmind_vault.review import candidate_evidence, compile_and_store
from sqlcipher3 import dbapi2 as sql

_OWNER = "Synthetic pass owner"
_OTHER = "Synthetic other owner"
_KEY = "synthetic key only"


def _selection(packets):
    return [{"status": "ok", "number": 1, "kind": "routine"} for _ in packets]


class CompilerPassTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.path = self.root / "archive.smvault"
        self.db = self.enterContext(open_vault(self.path, _KEY, create=True))
        self.source = 0

    def add(self, account, name, turns, *, hidden=None, alternate=False, db=None):
        database = self.db if db is None else db
        self.source += 1
        path = self.root / f"capture-{self.source}.json"
        document = conversation(name, name, turns)
        if hidden:
            document["mapping"][f"node-{hidden}"]["message"]["metadata"] = {
                "is_visually_hidden_from_conversation": True
            }
        if alternate:
            branch = conversation(
                "spare", "Spare", [("user", "Je bois du thé alternatif.")]
            )
            document["mapping"]["detached"] = {
                **branch["mapping"]["node-1"],
                "id": "detached",
                "parent": None,
            }
        path.write_text(json.dumps([document], ensure_ascii=False), encoding="utf-8")
        result = import_file(database, path, account)
        version = next(
            row["version"]
            for row in list_conversations(database, account)
            if row["conversation"] == name
        )
        return result["snapshot"], version

    def selected(self, *versions, turns=120):
        return {
            "scope": "selected",
            "versions": list(versions),
            "turns": turns,
            "conversations": len(versions),
        }

    def start(self, spec):
        preview = compiler_pass.preview(self.db, _OWNER, spec)
        return compiler_pass.start(
            self.db, _OWNER, spec, preview["fingerprint"], str(uuid4())
        )

    def advance(self, run, **options):
        return compiler_pass.batch(
            self.db, _OWNER, run["id"], run["revision"], **options
        )

    def proposals(self):
        return list(
            self.db.execute(
                "SELECT id,version,quote,review FROM proposals WHERE rules=?",
                (MODEL_EXCERPT_VERSION,),
            )
        )

    def test_explicit_subset_budget_and_database_restart(self):
        first_turns = [
            ("user", "I prefer paper maps."),
            ("assistant", "Je bois du thé assistant."),
            ("user", "Je bois du thé caché."),
            ("user", "Je bois du thé blanc chaque matin."),
            ("user", "Je bois du thé vert chaque matin."),
            ("user", "Je bois du thé violet chaque matin."),
            ("user", "Je bois du thé sombre chaque matin."),
        ]
        _, first = self.add(_OWNER, "First", first_turns, hidden=3, alternate=True)
        _, second = self.add(
            _OWNER,
            "Second",
            [
                ("user", f"Je bois du thé {kind} chaque soir.")
                for kind in ("mauve", "argent", "brun", "roux", "jaune")
            ],
        )
        self.add(_OWNER, "Unselected", [("user", "Je bois du thé hors sélection.")])
        _, other = self.add(_OTHER, "Other", [("user", "Je bois du thé autre compte.")])
        compile_and_store(self.db, _OWNER, first)
        spec = self.selected(first, second, turns=7)
        for bad in (self.selected(first, other), self.selected(first, first)):
            with self.assertRaises(VaultError):
                compiler_pass.preview(self.db, _OWNER, bad)
        preview = compiler_pass.preview(self.db, _OWNER, spec)
        self.assertEqual(
            (preview["turns"], preview["conversations"], preview["more"]), (7, 2, True)
        )
        self.assertEqual(compiler_pass.list_passes(self.db, _OWNER), [])
        identifier = str(uuid4())
        run = compiler_pass.start(
            self.db, _OWNER, spec, preview["fingerprint"], identifier
        )
        self.assertEqual(
            run,
            compiler_pass.start(
                self.db, _OWNER, spec, preview["fingerprint"], identifier
            ),
        )
        with self.assertRaisesRegex(VaultError, "Resume or cancel"):
            self.start(self.selected(first))
        self.assertEqual(compiler_pass.list_passes(self.db, _OTHER), [])
        with self.assertRaises(VaultError):
            compiler_pass.batch(self.db, _OTHER, identifier, 0, classify=self.fail)
        packets = []

        def observe(group):
            packets.extend(group)
            return _selection(group)

        partial = self.advance(run, classify=observe)
        self.assertEqual((partial["checked"], partial["state"]), (5, "ready"))
        self.assertEqual(self.advance(run, classify=self.fail), partial)
        with open_vault(self.path, _KEY) as reopened:
            self.assertEqual(compiler_pass.list_passes(reopened, _OWNER), [partial])
            complete = compiler_pass.batch(
                reopened, _OWNER, identifier, partial["revision"], classify=observe
            )
            self.assertEqual((complete["checked"], complete["state"]), (7, "complete"))
            self.assertEqual(
                compiler_pass.batch(
                    reopened,
                    _OWNER,
                    identifier,
                    complete["revision"],
                    classify=self.fail,
                ),
                complete,
            )
        self.assertEqual(len(packets), 7)
        sent = json.dumps(packets, ensure_ascii=False)
        for wording in (
            "assistant",
            "caché",
            "alternatif",
            "autre compte",
            "hors sélection",
            "paper maps",
        ):
            self.assertNotIn(wording, sent)
        self.assertEqual({row["version"] for row in self.proposals()}, {first, second})
        self.assertTrue(all(row["review"] == "pending" for row in self.proposals()))
        for row in self.proposals():
            evidence = candidate_evidence(self.db, _OWNER, row["id"])
            self.assertEqual(evidence["quote"], row["quote"])
            self.assertTrue(evidence["verified"])
        self.assertEqual(
            self.db.execute("SELECT COUNT(*) FROM memory_bank_entries").fetchone()[0], 0
        )
        verified = verify_vault(self.db, deep=True)
        self.assertTrue(verified["ok"], verified)
        self.assertEqual(verified["counts"]["compiler_pass_proposal_refs"], 7)
        remaining = compiler_pass.preview(self.db, _OWNER, spec)
        self.assertEqual((remaining["turns"], remaining["more"]), (2, False))

    def test_failure_retry_expiry_and_cancellation_are_revision_fenced(self):
        _, version = self.add(
            _OWNER, "Recovery", [("user", "Je bois du thé noir chaque matin.")]
        )
        run = self.start(self.selected(version))

        def unavailable(_):
            raise VaultError("private model diagnostic")

        failed = self.advance(run, classify=unavailable)
        self.assertEqual(
            (failed["checked"], failed["failures"], failed["issue"]),
            (0, 1, "model_unavailable"),
        )
        self.assertNotIn("private model diagnostic", str(failed))
        self.assertEqual(self.advance(run, classify=self.fail), failed)
        with self.assertRaisesRegex(VaultError, "expired"):
            self.advance(failed, classify=self.fail, review_deadline=0)
        self.assertEqual(compiler_pass.list_passes(self.db, _OWNER), [failed])

        def cancel_during_inference(packets):
            with open_vault(self.path, _KEY) as other:
                changed = compiler_pass.cancel(
                    other, _OWNER, run["id"], failed["revision"]
                )
                self.assertEqual(changed["state"], "cancelled")
            return _selection(packets)

        cancelled = self.advance(failed, classify=cancel_during_inference)
        self.assertEqual((cancelled["state"], cancelled["checked"]), ("cancelled", 0))
        self.assertEqual(self.proposals(), [])
        self.assertEqual(
            compiler_pass.cancel(self.db, _OWNER, run["id"], failed["revision"]),
            cancelled,
        )
        replacement = self.start(self.selected(version))
        self.assertEqual(
            self.advance(replacement, classify=_selection)["counts"], {"proposed": 1}
        )

    def test_plan_and_batch_do_not_follow_a_changed_version(self):
        _, changed = self.add(_OWNER, "Changing", [("user", "Je bois du thé rouge.")])
        _, stable = self.add(
            _OWNER, "Stable", [("user", "Je bois du thé doré chaque soir.")]
        )
        preview = compiler_pass.preview(self.db, _OWNER, self.selected(changed))
        _, refreshed = self.add(_OWNER, "Changing", [("user", "Je bois du thé vert.")])
        with self.assertRaisesRegex(VaultError, "changed"):
            compiler_pass.start(
                self.db,
                _OWNER,
                self.selected(changed),
                preview["fingerprint"],
                str(uuid4()),
            )
        run = self.start(self.selected(refreshed, stable))

        def update(packets):
            self.assertEqual(len(packets), 2)
            with open_vault(self.path, _KEY) as other:
                self.add(
                    _OWNER,
                    "Changing",
                    [("user", "Je bois du thé bleu maintenant.")],
                    db=other,
                )
            return _selection(packets)

        outcome = self.advance(run, classify=update)
        self.assertEqual(outcome["counts"], {"proposed": 1, "version_changed": 1})
        self.assertEqual({row["version"] for row in self.proposals()}, {stable})

    def test_work_commits_once_and_rolls_back_on_expiry_or_write_error(self):
        _, version = self.add(
            _OWNER, "Atomic", [("user", "Je bois du thé violet chaque matin.")]
        )
        initial = self.start(self.selected(version))
        seconds = 10

        def expire(packets):
            nonlocal seconds
            seconds = 30
            return _selection(packets)

        with (
            patch.object(compiler_pass.time, "monotonic", lambda: seconds),
            self.assertRaisesRegex(VaultError, "expired"),
        ):
            self.advance(initial, classify=expire, review_deadline=20)
        self.db.execute("""CREATE TEMP TRIGGER test_write_failure BEFORE UPDATE ON compiler_passes
                           BEGIN SELECT RAISE(ABORT, 'synthetic failed write'); END;""")
        with self.assertRaises(sql.IntegrityError):
            self.advance(initial, classify=_selection)
        self.db.execute("DROP TRIGGER test_write_failure")
        self.assertEqual(self.proposals(), [])
        self.assertEqual(compiler_pass.list_passes(self.db, _OWNER), [initial])
        self.assertFalse(self.db.in_transaction)
        completed = self.advance(initial, classify=_selection)
        self.assertEqual(self.advance(initial, classify=self.fail), completed)
        self.assertEqual(completed["counts"], {"proposed": 1})

    def test_individual_model_failure_is_reported_and_can_enter_a_later_pass(self):
        _, version = self.add(
            _OWNER, "Retry turn", [("user", "Je bois du thé orange chaque dimanche.")]
        )
        spec = self.selected(version)
        failed = self.advance(
            self.start(spec), classify=lambda _: [{"status": "generation_failed"}]
        )
        self.assertEqual(failed["counts"], {"model_skipped": 1})
        self.assertEqual(failed["state"], "complete")
        self.assertEqual(
            self.advance(self.start(spec), classify=_selection)["counts"],
            {"proposed": 1},
        )
        self.assertEqual(compiler_pass.preview(self.db, _OWNER, spec)["turns"], 0)

    def test_embedded_nul_cannot_hide_an_oversized_source_body(self):
        _, version = self.add(
            _OWNER, "Long imported turn", [("user", "Je bois du thé.\x00" + "x" * 8000)]
        )
        done = self.advance(self.start(self.selected(version)), classify=self.fail)
        self.assertEqual(done["counts"], {"turn_too_long": 1})

    def test_prior_vault_opens_in_review_and_preserves_the_captured_source(self):
        earlier = self.root / "previous-release.smvault"
        with (
            patch.object(database, "SCHEMA_VERSION", 4),
            open_vault(earlier, _KEY, create=True) as previous,
        ):
            snapshot, version = self.add(
                _OWNER,
                "Existing archive",
                [("user", "Je bois du thé vert.")],
                db=previous,
            )
            self.assertEqual(verify_vault(previous, deep=True)["schema_version"], 4)
        copied = self.root / "restored.json"
        with open_vault(earlier, _KEY) as review:
            database.export_snapshot(review, snapshot, copied)
            report = verify_vault(review, deep=True)
            self.assertTrue(report["ok"], report)
            self.assertEqual(report["schema_version"], database.SCHEMA_VERSION)
            self.assertEqual(
                compiler_pass.preview(review, _OWNER, self.selected(version))["turns"],
                1,
            )
        self.assertEqual(
            copied.read_bytes(), (self.root / "capture-1.json").read_bytes()
        )

    def test_forgotten_source_is_never_sent_and_last_source_clears_pass_records(self):
        capture, removed = self.add(
            _OWNER, "Remove", [("user", "Je bois du thé supprimé.")]
        )
        preserved, stay = self.add(_OWNER, "Keep", [("user", "Je bois du thé stable.")])
        run = self.start(self.selected(removed, stay))
        forget_snapshot(self.db, capture)

        def observe(packets):
            self.assertEqual(packets, [{"sentences": ["Je bois du thé stable."]}])
            return _selection(packets)

        done = self.advance(run, classify=observe)
        self.assertEqual(done["counts"], {"source_forgotten": 1, "proposed": 1})
        self.assertTrue(verify_vault(self.db, deep=True)["ok"])
        forget_snapshot(self.db, preserved)
        self.assertEqual(compiler_pass.list_passes(self.db, _OWNER), [])

    @unittest.skipUnless(
        sys.platform == "darwin" and os.getenv("SHAREDMIND_TEST_COMPILER_APPLE") == "1",
        "optional real Apple system model",
    )
    def test_native_model_runs_a_real_bounded_pass(self):
        self.add(
            _OWNER, "French notebook", [("user", "Je bois du thé blanc chaque matin.")]
        )
        self.add(_OWNER, "Japanese notebook", [("user", "私はいつも赤い紙を使う。")])
        run = self.start(
            {"scope": "account", "conversations": 5, "turns": 8, "versions": []}
        )
        done = self.advance(run)
        self.assertEqual(
            (done["checked"], done["state"], done["issue"]), (2, "complete", None), done
        )
        self.assertGreater(done["counts"].get("proposed", 0), 0, done)
        self.assertTrue(verify_vault(self.db, deep=True)["ok"])
        print(f"Synthetic native compiler outcomes: {done['counts']}")
