"""Local import integration for separately selected synthetic provider layouts."""

import io
import json
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
from unittest.mock import patch
from zipfile import ZipFile

from sharedmind_vault.cli import main

FIXTURES = Path(__file__).parent / "fixtures"
CLAUDE = FIXTURES / "claude-export-v1.json"
GEMINI = FIXTURES / "gemini-activity-v1.json"
ACTIVITY = "Takeout/My Activity/Gemini Apps/MyActivity.json"


class ProviderSourceTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.vault = self.root / "synthetic.smvault"
        self.cli("init")

    def cli(self, command, *arguments, failure=False):
        out, err = io.StringIO(), io.StringIO()
        with (
            patch("sys.stdin", io.StringIO("synthetic importer test passphrase\n")),
            redirect_stdout(out),
            redirect_stderr(err),
        ):
            status = main(
                [
                    "--vault",
                    str(self.vault),
                    "--passphrase-stdin",
                    command,
                    *map(str, arguments),
                ]
            )
        self.assertEqual(status, int(failure), err.getvalue())
        return err.getvalue() if failure else json.loads(out.getvalue())

    def zip(self, entries):
        archive = self.root / "synthetic.zip"
        with ZipFile(archive, "w") as bundle:
            for name, payload in entries:
                bundle.writestr(name, payload)
        return archive

    def test_claude_json_preserves_message_sources_and_withholds_unresolved_forks(self):
        result = self.cli("import", CLAUDE, "--provider", "claude")
        report = result["report"]
        self.assertEqual(result["provider"], "claude")
        self.assertEqual((report["conversations"], report["nodes"]), (2, 6))
        self.assertEqual(report["coverage"]["claude_unresolved_branches"], 1)
        self.assertEqual(report["coverage"]["claude_unindexed_content_blocks"], 2)
        self.assertEqual(
            report["coverage"]["claude_unambiguous_visible_user_messages"], 1
        )
        [match] = self.cli("search", "tea prefer jasmine")
        self.assertEqual(match["conversation"], "claude:synthetic-linear")
        self.assertEqual(match["provider"], "claude")
        evidence = self.cli("show", match["ref"])
        original = json.loads(CLAUDE.read_bytes())[0]["chat_messages"][0]
        self.assertEqual(evidence["raw"], original)
        self.assertEqual(evidence["provider_message"], original["uuid"])
        self.assertEqual(evidence["created_at"], "2025-05-14T10:00:00+00:00")
        self.assertEqual(
            evidence["sources"],
            [
                {
                    "snapshot": result["snapshot"],
                    "member": CLAUDE.name,
                    "conversation_offset": 0,
                }
            ],
        )
        for hidden_text in (
            "unindexedsyntheticimage",
            "unindexedsyntheticthought",
            "forkedoolong",
            "internalpacket",
        ):
            self.assertEqual(self.cli("search", hidden_text), [])
        [internal] = self.cli("search", "internalpacket", "--include-hidden")
        self.assertEqual(internal["role"], "system")
        [fork] = self.cli("search", "forkedoolong", "--include-alternates")
        fork_view = self.cli("conversation", fork["version"])
        self.assertIsNone(fork_view["current_node"])
        self.assertEqual(
            [node["parent"] for node in fork_view["nodes"]],
            [None, "message-0", "message-0"],
        )
        outcome = self.cli("compile", "--all")
        self.assertEqual(outcome["counts"]["candidates"], 1)
        [candidate] = self.cli("candidates")
        self.assertEqual(candidate["quote"], "For tea, I prefer jasmine.")
        restored = self.root / "claude-restored.json"
        self.cli("export", result["snapshot"], restored)
        self.assertEqual(restored.read_bytes(), CLAUDE.read_bytes())

    def test_same_archive_bytes_remain_independent_when_provider_changes(self):
        # A deliberately hybrid synthetic record exercises provider namespace boundaries.
        [claude, _] = json.loads(CLAUDE.read_bytes())
        claude["id"] = "claude:synthetic-linear"
        claude["current_node"] = "synthetic-human"
        claude["mapping"] = {
            "synthetic-human": {
                "id": "synthetic-human",
                "children": [],
                "parent": None,
                "message": {
                    "id": "same-message-id",
                    "author": {"role": "user"},
                    "content": {"parts": ["For tea, I prefer jasmine."]},
                },
            },
        }
        # Keep the additional ChatGPT active-leaf key compatible with Claude's recorded end.
        claude["chat_messages"] = [claude["chat_messages"][0]]
        path = self.zip(
            [
                ("export/conversations.json", json.dumps([claude])),
                ("unknown/voice.bin", b"synthetic preserved bytes"),
            ]
        )
        original = self.cli("import", path)
        selected = self.cli("import", path, "--provider", "claude")
        self.assertNotEqual(selected["snapshot"], original["snapshot"])
        self.assertEqual(selected["sha256"], original["sha256"])
        self.assertEqual(selected["report"]["nodes"], 1)
        self.assertEqual(len(self.cli("snapshots")), 2)
        hits = self.cli("search", "jasmine")
        self.assertEqual({hit["provider"] for hit in hits}, {"chatgpt", "claude"})
        self.assertEqual(len({hit["ref"] for hit in hits}), 2)
        self.assertEqual(
            {hit["conversation"] for hit in hits}, {"claude:synthetic-linear"}
        )
        self.assertEqual(
            self.cli("reindex", selected["snapshot"])["provider"], "claude"
        )
        self.assertTrue(
            self.cli("import", path, "--provider", "claude")["already_imported"]
        )
        for row in hits:
            self.assertEqual(self.cli("show", row["ref"])["provider"], row["provider"])
        restored = self.root / "claude-restored.zip"
        self.cli("export", selected["snapshot"], restored)
        self.assertEqual(restored.read_bytes(), path.read_bytes())

    def test_gemini_activity_json_is_searchable_without_inventing_dialogue(self):
        result = self.cli("import", GEMINI, "--provider", "gemini")
        coverage = result["report"]["coverage"]
        self.assertEqual(coverage["gemini_activity_records"], 2)
        self.assertEqual(coverage["gemini_prompt_title_records"], 1)
        self.assertEqual(coverage["gemini_unindexed_activity_records"], 3)
        [hit] = self.cli("search", "synthetic jasmine")
        self.assertEqual(hit["provider"], "gemini")
        self.assertTrue(hit["conversation"].startswith("gemini:activity-"))
        self.assertEqual(hit["role"], "activity")
        raw = self.cli("show", hit["ref"])
        self.assertEqual(raw["raw"], json.loads(GEMINI.read_bytes())[0])
        self.assertEqual(raw["created_at"], "2025-05-14T12:00:00.543219+00:00")
        for excluded in (
            "unrelatedsearchmarker",
            "unindexedgeminidetail",
            "unindexedgeminireply",
            "mixedlabelmarker",
            "missingproductmarker",
        ):
            self.assertEqual(self.cli("search", excluded), [])
        self.assertEqual(self.cli("compile", "--all")["counts"]["candidates"], 0)

    def test_multi_product_takeout_requires_opt_in_and_excludes_other_members(self):
        outside = json.dumps(
            [{"header": "Gemini Apps", "title": "Prompted outsidefoldermarker"}]
        )
        archive = self.zip(
            [
                ("Takeout/archive_browser.html", "synthetic index"),
                (ACTIVITY, GEMINI.read_bytes()),
                ("Takeout/My Activity/Search/MyActivity.json", outside),
                ("Takeout/Mail/archive.mbox", "synthetic withheld mail"),
            ]
        )
        self.assertIn("--provider gemini", self.cli("import", archive, failure=True))
        self.assertIn(
            "--allow-multi-product",
            self.cli("import", archive, "--provider", "gemini", failure=True),
        )
        self.assertEqual(self.cli("snapshots"), [])
        result = self.cli(
            "import", archive, "--provider", "gemini", "--allow-multi-product"
        )
        self.assertEqual(result["report"]["indexed_members"], 1)
        self.assertEqual(
            result["report"]["coverage"]["gemini_unindexed_zip_members"], 3
        )
        self.assertEqual(self.cli("search", "outsidefoldermarker"), [])
        [note] = self.cli("search", "synthetic jasmine")
        self.assertEqual(
            self.cli("show", note["ref"])["sources"],
            [
                {
                    "snapshot": result["snapshot"],
                    "member": ACTIVITY,
                    "conversation_offset": 0,
                }
            ],
        )
        self.assertEqual(
            self.cli("reindex", result["snapshot"])["coverage"][
                "gemini_activity_records"
            ],
            2,
        )
        restored = self.root / "gemini-restored.zip"
        self.cli("export", result["snapshot"], restored)
        self.assertEqual(restored.read_bytes(), archive.read_bytes())

    def test_gemini_only_zip_accepts_scoped_assets_but_not_escaping_paths(self):
        path = self.zip(
            [
                ("archive_browser.html", "synthetic manifest"),
                ("Takeout/My Activity/Gemini Apps/", b""),
                (ACTIVITY, GEMINI.read_bytes()),
                ("Takeout/My Activity/Gemini Apps/media/synthetic.bin", b"asset"),
            ]
        )
        result = self.cli("import", path, "--provider", "gemini")
        self.assertEqual(result["report"]["indexed_members"], 1)
        bad_path = self.zip(
            [
                (ACTIVITY, GEMINI.read_bytes()),
                ("Takeout/My Activity/Gemini Apps/../Search/hidden.txt", b"synthetic"),
            ]
        )
        self.assertIn(
            "--allow-multi-product",
            self.cli("import", bad_path, "--provider", "gemini", failure=True),
        )
        self.assertEqual(len(self.cli("snapshots")), 1)

    def test_gemini_html_only_zip_does_not_capture(self):
        path = self.zip(
            [("Takeout/My Activity/Gemini Apps/MyActivity.html", b"<p>fixture</p>")]
        )
        self.assertIn(
            "No supported Gemini Apps activity JSON",
            self.cli("import", path, "--provider", "gemini", failure=True),
        )
        self.assertEqual(self.cli("snapshots"), [])
