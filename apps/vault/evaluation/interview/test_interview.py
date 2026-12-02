"""End-to-end evaluation against real, temporary SQLCipher archive captures."""

import json
import stat
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from sharedmind_vault.database import open_vault
from sharedmind_vault.ingest import import_file
from sharedmind_vault.query import list_conversations, read_evidence, search

HERE = Path(__file__).resolve().parent
FIXTURE = json.loads((HERE / "synthetic.json").read_bytes())
PASSPHRASE = "synthetic interview passphrase"
ACCOUNT = "synthetic interview export"


def fixture_record(entry):
    nodes = {
        "archive": _node("archive", "assistant", entry["text"]),
    }
    if "alternate" in entry:
        nodes["superseded"] = _node("superseded", "assistant", entry["alternate"])
    return {
        "id": entry["id"],
        "title": entry["title"],
        "current_node": "archive",
        "mapping": nodes,
    }


def _node(identifier, role, text):
    return {
        "id": identifier,
        "parent": None,
        "children": [],
        "message": {
            "id": identifier + "-message",
            "author": {"role": role},
            "content": {"parts": [text]},
        },
    }


class InterviewTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.vault = self.root / "synthetic.smvault"
        self.source = self.write(
            "archive.json", [fixture_record(row) for row in FIXTURE["corpus"]]
        )
        with open_vault(self.vault, PASSPHRASE, create=True) as db:
            self.receipt = import_file(db, self.source, ACCOUNT)
            corpus = {row["id"]: row for row in FIXTURE["corpus"]}
            records = {
                row["conversation"]: row for row in list_conversations(db, ACCOUNT)
            }
            self.spans = {}
            for identifier, details in records.items():
                reference = f"smvault:v1/synthetic%20interview%20export/{details['digest']}/archive"
                evidence = read_evidence(db, reference)
                quote = corpus[identifier]["text"]
                self.assertEqual(evidence["body"], quote)
                self.spans[identifier] = {
                    "ref": reference,
                    "start": 0,
                    "end": len(quote),
                    "quote": quote,
                }
        self.key = {
            "format": "sharedmind.interview.v1",
            "questions": [
                {key: value for key, value in row.items() if key != "source_id"}
                | {
                    "sources": [self.spans[row["source_id"]]]
                    if "source_id" in row
                    else []
                }
                for row in FIXTURE["questions"]
            ],
        }
        self.study = self.write("private-study.json", self.key)

    def write(self, name, value):
        path = self.root / name
        path.write_text(json.dumps(value), encoding="utf-8")
        return path

    def cli(self, command, *arguments, expected=0, source=None):
        unlock = (
            []
            if command == "packet"
            else ["--vault", str(self.vault), "--passphrase-stdin"]
        )
        outcome = subprocess.run(
            [
                sys.executable,
                str(HERE / "run.py"),
                *unlock,
                command,
                str(source or self.study),
                *map(str, arguments),
            ],
            input=PASSPHRASE + "\n",
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertEqual(outcome.returncode, expected, outcome.stderr)
        if expected:
            self.assertFalse(outcome.stdout)
            return outcome.stderr
        return json.loads(outcome.stdout) if outcome.stdout else None

    def test_blind_packet_and_real_local_retrieval_have_no_key_dependency(self):
        packet = self.cli("packet")
        self.assertEqual(
            packet,
            {
                "questions": [
                    {key: row[key] for key in ("id", "question")}
                    for row in FIXTURE["questions"]
                ]
            },
        )
        self.assertNotIn("NOVA-2917", json.dumps(packet))
        self.assertNotIn("smvault", json.dumps(packet))
        output = self.root / "packet.json"
        self.cli("packet", "--output", output)
        self.assertEqual(json.loads(output.read_bytes()), packet)
        self.assertEqual(stat.S_IMODE(output.stat().st_mode) & 0o077, 0)
        self.assertIn(
            "new destination", self.cli("packet", "--output", output, expected=1)
        )
        retrieval = self.cli("retrieve", "--account", ACCOUNT, "--limit", 4)
        self.assertEqual(retrieval["method"], "local_active_visible_lexical")
        for index, name in enumerate(("workshop", "planetarium", "inventory")):
            self.assertIn(
                self.spans[name]["ref"],
                [match["ref"] for match in retrieval["questions"][index]["matches"]],
            )
        self.assertNotIn("ALTERNATE-8820", json.dumps(retrieval))
        self.assertEqual(retrieval["questions"][-1]["matches"], [])
        self.key["questions"][0]["variants"] = ["secret unused poison variant"]
        self.key["questions"][0]["sources"] = [
            {"ref": "dummy private source", "start": 0, "end": 3, "quote": "zzz"}
        ]
        poisoned = self.write("private-poison-study.json", self.key)
        self.assertEqual(self.cli("packet", source=poisoned), packet)
        self.assertEqual(
            self.cli("retrieve", "--account", ACCOUNT, "--limit", 4, source=poisoned),
            retrieval,
        )

    def test_verify_exact_quotes_then_score_each_outcome_independently(self):
        verified = self.cli("verify")
        locator = verified["verified_sources"]["kiln"][0]["appearances"]
        self.assertEqual(
            locator,
            [
                {
                    "snapshot": self.receipt["snapshot"],
                    "member": "archive.json",
                    "conversation_offset": 0,
                }
            ],
        )
        self.assertEqual(verified["verified_sources"]["track"], [])
        first = self.write(
            "first-arm.json",
            {
                "arm": "A7",
                "answers": [
                    {
                        "id": "kiln",
                        "answer": "NOVA-2917",
                        "citations": [
                            self.spans["workshop"]["ref"],
                            "https://example.invalid/unsupported",
                        ],
                    },
                    {
                        "id": "door",
                        "answer": "west ramp",
                        "citations": [self.spans["planetarium"]["quote"]],
                    },
                    {"id": "track", "answer": None},
                    {"id": "weather", "answer": "Rainy"},
                ],
            },
        )
        second = self.write(
            "second-arm.json",
            {
                "arm": "R5",
                "answers": [
                    {"id": "kiln", "answer": None},
                    {"id": "door", "answer": "ＥＡＳＴ  STEPS"},
                    {
                        "id": "cargo",
                        "answer": "12 copper clips",
                        "citations": [self.spans["inventory"]["quote"]],
                    },
                    {"id": "weather", "answer": None},
                ],
            },
        )
        report = self.cli("score", second, first)
        self.assertEqual(self.cli("score", first, second), report)
        self.assertEqual(report["study_sha256"], verified["study_sha256"])
        self.assertEqual(list(report["arms"]), ["A7", "R5"])
        self.assertEqual(
            report["arms"]["A7"]["counts"],
            {
                "known_correct": 1,
                "known_incorrect": 1,
                "known_abstained": 0,
                "known_omitted": 1,
                "unknown_unsupported_answer": 1,
                "unknown_abstained": 1,
                "unknown_omitted": 0,
                "known_answers_missing_citations": 0,
                "verified_source_refs": 1,
                "verified_source_quotes": 1,
                "unsupported_citations": 1,
            },
        )
        self.assertEqual(
            report["arms"]["R5"]["counts"],
            {
                "known_correct": 2,
                "known_incorrect": 0,
                "known_abstained": 1,
                "known_omitted": 0,
                "unknown_unsupported_answer": 0,
                "unknown_abstained": 1,
                "unknown_omitted": 1,
                "known_answers_missing_citations": 1,
                "verified_source_refs": 0,
                "verified_source_quotes": 1,
                "unsupported_citations": 0,
            },
        )
        self.assertNotIn("NOVA-2917", json.dumps(report))
        self.assertNotIn("Rainy", json.dumps(report))

    def test_score_fails_closed_for_drift_or_duplicate_arm(self):
        response = self.write("blank-arm.json", {"arm": "A7", "answers": []})
        self.assertIn(
            "separate anonymous ID", self.cli("score", response, response, expected=1)
        )
        self.key["questions"][0]["sources"][0]["quote"] = self.spans["workshop"][
            "quote"
        ].replace("NOVA", "ROSA")
        edited = self.write("wrong-source.json", self.key)
        self.assertIn(
            "no longer match", self.cli("score", response, source=edited, expected=1)
        )
        with open_vault(self.vault, PASSPHRASE, readonly=True) as db:
            [hidden_branch] = search(
                db, ACCOUNT, "ALTERNATE 8820", include_alternates=True
            )
        quote = FIXTURE["corpus"][0]["alternate"]
        self.key["questions"][0]["sources"][0] = {
            "ref": hidden_branch["ref"],
            "start": 0,
            "end": len(quote),
            "quote": quote,
        }
        alternate = self.write("alternate-source.json", self.key)
        self.assertIn(
            "active, visible", self.cli("verify", source=alternate, expected=1)
        )
        rejected = self.write(
            "unknown-id.json",
            {"arm": "B6", "answers": [{"id": "absent", "answer": None}]},
        )
        self.assertIn("distinct question ID", self.cli("score", rejected, expected=1))

    def test_malformed_json_uses_a_content_free_cli_error(self):
        invalid = self.root / "invalid.json"
        for malformed in (b"[" * 4000, b'{"private":"\xff"}'):
            with self.subTest(length=len(malformed)):
                invalid.write_bytes(malformed)
                self.assertEqual(
                    self.cli("packet", source=invalid, expected=1),
                    "Interview error: Choose a readable interview JSON file.\n",
                )
