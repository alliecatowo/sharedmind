"""Synthetic Claude Code on-disk records, based on the official Agent SDK fixtures."""

import io
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from sharedmind_vault.database import VaultError, export_snapshot, open_vault
from sharedmind_vault.ingest import import_seekable
from sharedmind_vault.query import (
    conversation_nodes,
    list_conversations,
    read_evidence,
    search,
)
from sharedmind_vault.reconcile import carry_forward, version_changes
from sharedmind_vault.recovery import verify_vault
from sharedmind_vault.review import compile_account, compile_and_store, select_excerpt
from sharedmind_vault.suggestions import suggest

PASSWORD = "synthetic-only session password"
OWNER = "Synthetic session owner"
PROVIDER = "claude-code"


def uid(number):
    return f"00000000-0000-4000-8000-{number:012x}"


def entry(number, parent, kind, content=None, session=1, **flags):
    result = {
        "type": kind,
        "uuid": uid(number),
        "parentUuid": uid(parent) if parent else None,
        "sessionId": uid(session),
        "timestamp": "2026-01-01T13:00:00.155Z",
        **flags,
    }
    if content is not None:
        result["message"] = {"role": kind, "content": content}
    return result


def transcript(*entries, newline=b"\n"):
    return b"".join(
        json.dumps(record, ensure_ascii=False).encode() + newline for record in entries
    )


class ClaudeCodeTranscriptTests(unittest.TestCase):
    def setUp(self):
        folder = self.enterContext(tempfile.TemporaryDirectory())
        self.dir = Path(folder)
        self.vault = self.dir / "test.smvault"
        self.db = self.enterContext(open_vault(self.vault, PASSWORD, create=True))

    def ingest(self, data, **kwargs):
        return import_seekable(
            self.db,
            io.BytesIO(data),
            kwargs.pop("filename", "Test.jsonl"),
            OWNER,
            provider=kwargs.pop("provider", PROVIDER),
            **kwargs,
        )

    def search(self, text, **kwargs):
        return search(self.db, OWNER, text, provider=PROVIDER, **kwargs)

    def test_visible_turns_source_positions_and_archive_only_review(self):
        entries = [
            entry(10, None, "user", "I prefer blue-tinted folders."),
            entry(
                11,
                10,
                "assistant",
                [
                    {"type": "text", "text": "I can help with folders. 鍵"},
                    {"type": "thinking", "thinking": "Private thinking marker."},
                    {
                        "type": "tool_use",
                        "id": "tool-123",
                        "name": "Synthetic",
                        "input": {"command": "magic payload"},
                    },
                ],
            ),
            entry(
                12,
                11,
                "user",
                [
                    {"type": "text", "text": "I prefer tool generated text."},
                    {
                        "type": "tool_result",
                        "tool_use_id": "tool-123",
                        "content": "Hidden result marker.",
                    },
                ],
            ),
            entry(13, 12, "progress"),
            entry(14, 13, "user", "I prefer injected context.", isMeta=True),
            entry(
                15,
                14,
                "user",
                "I prefer hook-inspired text.",
                toolUseResult="Fixture tool metadata",
            ),
            entry(
                16,
                15,
                "user",
                "<system-reminder>I prefer unread reminders.</system-reminder>",
            ),
            entry(17, 16, "user", "/summarize synthetic pasted command"),
            entry(
                18, 17, "user", "I prefer compacted summaries.", isCompactSummary=True
            ),
            entry(19, 11, "assistant", "Hidden sidechain marker.", isSidechain=True),
            entry(
                20,
                18,
                "assistant",
                [{"type": "text", "text": "The main thread continues."}],
            ),
            {"type": "custom-title", "title": "System supplied title"},
        ]
        original = b"\xef\xbb\xbf" + transcript(*entries, newline=b"\r\n")
        published = self.ingest(original)
        self.assertEqual(
            published["report"]["coverage"]["claude_code_visible_turns"], 3
        )
        details = conversation_nodes(self.db, OWNER, 1)
        self.assertEqual(details["provider"], PROVIDER)
        self.assertEqual(details["conversation"], f"claude-code:{uid(1)}")
        self.assertEqual(details["current_node"], uid(20))
        record = next(n for n in details["nodes"] if n["node"] == uid(11))
        self.assertEqual(record["role"], "assistant")
        self.assertEqual(record["parent"], uid(10))
        proof = read_evidence(self.db, record["ref"], account_scope=OWNER)
        self.assertEqual(proof["sources"][0]["member"], "Test.jsonl")
        raw = proof["raw"]
        self.assertEqual(raw["line"], 2)
        self.assertEqual(
            json.loads(
                original[raw["byte_offset"] : raw["byte_offset"] + raw["byte_length"]]
            ),
            entries[1],
        )
        self.assertNotIn("Private thinking", json.dumps(proof))
        self.assertEqual(self.search("folders", role="user")[0]["node"], uid(10))
        for term in (
            "thinking",
            "payload",
            "injected",
            "result",
            "sidechain",
            "reminders",
            "summaries",
            "pasted",
            "hook-inspired",
        ):
            self.assertFalse(
                self.search(term, include_hidden=True, include_alternates=True), term
            )
        result = compile_and_store(self.db, OWNER, 1)
        self.assertEqual(result["candidates"], [])
        self.assertEqual(result["counts"]["by_reason"], {"archive_only_source": 11})
        self.assertEqual(compile_account(self.db, OWNER)["counts"]["candidates"], 0)
        with self.assertRaisesRegex(VaultError, "source browsing only"):
            select_excerpt(self.db, OWNER, details["nodes"][0]["ref"], 0, 4)
        with self.assertRaisesRegex(VaultError, "source browsing only"):
            suggest(self.db, OWNER, 1, classify=self.fail)
        with self.assertRaisesRegex(VaultError, "source browsing only"):
            carry_forward(self.db, OWNER, 1, "fake candidate")
        self.assertTrue(verify_vault(self.db, deep=True)["ok"])
        output = self.dir / "restored.jsonl"
        export_snapshot(self.db, published["snapshot"], output)
        self.assertEqual(output.read_bytes(), original)

    def test_updated_reimport_retains_old_provenance_and_stable_ids(self):
        starting = transcript(
            entry(10, None, "user", "Sample notebook."),
            entry(11, 10, "assistant", "Sample response."),
        )
        first = self.ingest(starting)
        self.assertTrue(
            self.ingest(starting, filename="renamed.JSONL")["already_imported"]
        )
        first_turn = conversation_nodes(self.db, OWNER, 1)["nodes"][0]
        second = self.ingest(
            starting + transcript(entry(12, 11, "user", "Later appended prompt."))
        )
        self.assertNotEqual(first["snapshot"], second["snapshot"])
        [current] = list_conversations(self.db, OWNER)
        self.assertEqual(current["version"], 2)
        current_turn = conversation_nodes(self.db, OWNER, 2)["nodes"][0]
        self.assertEqual(current_turn["node"], first_turn["node"])
        self.assertNotEqual(current_turn["ref"], first_turn["ref"])
        self.assertEqual(
            read_evidence(self.db, first_turn["ref"])["sources"][0]["snapshot"], 1
        )
        self.assertEqual(
            read_evidence(self.db, current_turn["ref"])["raw"],
            read_evidence(self.db, first_turn["ref"])["raw"],
        )
        self.assertEqual(version_changes(self.db, OWNER, 2)["counts"]["added"], 1)

    def test_partial_file_conflicts_and_branches_remain_conservative(self):
        source = (
            transcript(
                entry(10, None, "user", "First searchable sentence."),
                entry(11, 10, "assistant", "Spare fork one."),
                entry(12, 10, "assistant", "Spare fork two."),
                entry(12, 10, "assistant", "Conflicting text is never indexed."),
            )
            + b'{"type":"user"'
        )
        receipt = self.ingest(source)
        issues = receipt["report"]["issues"]
        self.assertEqual(issues["claude_code_invalid_line"], 1)
        self.assertEqual(issues["claude_code_conflicting_turn_id"], 1)
        self.assertEqual(issues["claude_code_unconfirmed_branch"], 1)
        self.assertFalse(self.search("searchable"))
        self.assertTrue(self.search("searchable", include_alternates=True))
        self.assertFalse(
            self.search("conflicting", include_hidden=True, include_alternates=True)
        )
        normal_fork = transcript(
            entry(20, None, "user", "Fictional ROOT.", session=2),
            entry(21, 20, "assistant", "Branch one.", session=2),
            entry(22, 20, "assistant", "Branch two.", session=2),
            entry(22, 20, "assistant", "Branch two.", session=2),
        )
        report = self.ingest(normal_fork)["report"]
        self.assertEqual(report["coverage"]["claude_code_duplicate_records"], 1)
        self.assertIsNone(conversation_nodes(self.db, OWNER, 2)["current_node"])
        self.assertEqual(len(self.search("branch", include_alternates=True)), 2)

    def test_mixed_or_other_jsonl_stays_unindexed_and_size_budget_preserves_bytes(self):
        arbitrary = b'{"role":"user","content":"I prefer unrelated generic rows."}\n'
        with self.assertRaisesRegex(
            VaultError, "Select --provider claude-code explicitly"
        ):
            self.ingest(arbitrary, provider="claude")
        with self.assertRaisesRegex(VaultError, "plain Claude Code"):
            self.ingest(arbitrary, filename="Export.json")
        self.assertEqual(self.ingest(arbitrary)["report"]["conversations"], 0)
        mixed = transcript(
            entry(10, None, "user", "First session"),
            entry(11, None, "assistant", "Other one", session=2),
        )
        self.assertEqual(
            self.ingest(mixed)["report"]["issues"], {"claude_code_multiple_sessions": 1}
        )
        session = transcript(entry(10, None, "user", "Not indexed under tiny budget"))
        over = self.ingest(session, budget=8)
        self.assertEqual(over["report"]["issues"], {"index_byte_budget_exceeded": 1})
        output = self.dir / "budget.jsonl"
        export_snapshot(self.db, over["snapshot"], output)
        self.assertEqual(output.read_bytes(), session)

    def test_overlong_and_duplicate_key_lines_do_not_disrupt_physical_offsets(self):
        primary = transcript(entry(10, None, "user", "Fictional starting marker."))
        large = b"{" + b"x" * 1000 + b"}\n"
        duplicate_keys = b'{"type":"user","type":"assistant"}\n'
        last = transcript(entry(11, 10, "assistant", "Fictional later marker."))
        with patch("sharedmind_vault.code_transcripts.MAX_LINE_BYTES", 300):
            report = self.ingest(primary + large + duplicate_keys + last)["report"]
        issues = report["issues"]
        self.assertEqual(issues["claude_code_oversized_line"], 1)
        self.assertEqual(issues["claude_code_invalid_line"], 1)
        result = self.search("later", include_alternates=True)[0]
        raw = read_evidence(self.db, result["ref"])["raw"]
        self.assertEqual(raw["line"], 4)
        self.assertEqual(raw["byte_offset"], len(primary + large + duplicate_keys))

    def test_cli_import_search_and_reindex(self):
        path = self.dir / "Case.jsonl"
        path.write_bytes(transcript(entry(10, None, "user", "I prefer lime paper.")))

        def cli(*args):
            ready = subprocess.run(
                [
                    sys.executable,
                    "-m",
                    "sharedmind_vault.cli",
                    "--vault",
                    str(self.vault),
                    "--passphrase-stdin",
                    *args,
                ],
                input=PASSWORD + "\n",
                capture_output=True,
                text=True,
                timeout=20,
                check=True,
            )
            return json.loads(ready.stdout)

        self.assertEqual(
            cli("import", str(path), "--provider", PROVIDER)["report"]["conversations"],
            1,
        )
        old = cli("search", "lime", "--provider", PROVIDER)[0]["ref"]
        cli("reindex", "1")
        self.assertEqual(cli("search", "lime", "--provider", PROVIDER)[0]["ref"], old)
