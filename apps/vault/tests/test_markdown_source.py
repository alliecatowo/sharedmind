"""Synthetic Markdown sources only: byte retention, provenance and conservative indexing."""

import stat
import tempfile
import unittest
import zipfile
from hashlib import sha256
from pathlib import Path
from unittest.mock import patch

from sharedmind_vault import banks, review
from sharedmind_vault.attachments import export_member
from sharedmind_vault.database import VaultError, export_snapshot, open_vault
from sharedmind_vault.ingest import import_file
from sharedmind_vault.markdown_source import MAX_NOTE_BYTES
from sharedmind_vault.query import (
    conversation_nodes,
    list_conversations,
    read_evidence,
    search,
)


class MarkdownSourceTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.sandbox = Path(folder.name)
        self.root = self.sandbox / "inside"
        self.root.mkdir()
        self.db = self.enterContext(
            open_vault(self.root / "test.smvault", "synthetic notes only", create=True)
        )

    def note(self, name, data):
        path = self.root / name
        path.write_bytes(data)
        return path

    def archive(self, name, entries):
        path = self.root / name
        with zipfile.ZipFile(path, "w", compression=zipfile.ZIP_DEFLATED) as bundle:
            for member, data in entries:
                bundle.writestr(member, data)
        return path

    def load(self, path, **kwargs):
        return import_file(self.db, path, "Notes", provider="markdown", **kwargs)

    def test_plain_note_retains_bytes_role_and_requires_explicit_review(self):
        original = b"\xef\xbb\xbf---\r\nauthor: Unverified Person\r\n---\r\n# Tea note\r\nI prefer jasmine tea.\r\n"
        path = self.note("tea.md", original)
        with (
            patch.object(Path, "rglob", side_effect=AssertionError("No scans")),
            patch.object(Path, "iterdir", side_effect=AssertionError("No scans")),
        ):
            receipt = self.load(path)
        [hit] = search(self.db, "Notes", "jasmine", provider="markdown", role="note")
        self.assertEqual(hit["provider"], "markdown")
        self.assertEqual(hit["role"], "note")
        evidence = read_evidence(self.db, hit["ref"])
        self.assertEqual(evidence["body"].encode("utf-8"), original)
        self.assertEqual(evidence["raw"]["sha256"], sha256(original).hexdigest())
        self.assertEqual(evidence["raw"]["logical_path"], "tea.md")
        self.assertEqual(evidence["sources"][0]["member"], "tea.md")
        self.assertEqual(hit["title"], "Tea note")
        self.assertIsNone(evidence["created_at"])
        outcome = review.compile_and_store(self.db, "Notes", hit["version"])
        self.assertEqual(outcome["counts"]["candidates"], 0)
        quote = "I prefer jasmine tea."
        start = evidence["body"].index(quote)
        selected = review.select_excerpt(
            self.db,
            "Notes",
            hit["ref"],
            start,
            start + len(quote),
            quote_sha256=sha256(quote.encode()).hexdigest(),
        )
        self.assertTrue(selected["added"])
        self.assertEqual(selected["source"]["role"], "note")
        candidate = review.get_candidate(self.db, "Notes", selected["id"])
        self.assertEqual((candidate["review"], candidate["role"]), ("pending", "note"))
        banks.create_bank(self.db, "Notes", "Deliberate")
        with self.assertRaises(VaultError):
            banks.add_to_bank(self.db, "Notes", "Deliberate", candidate["id"])
        review.decide(
            self.db,
            "Notes",
            candidate["id"],
            "kept",
            "Reviewed quotation",
            quote,
            expected_revision=0,
        )
        banks.add_to_bank(
            self.db, "Notes", "Deliberate", candidate["id"], expected_revision=1
        )
        export_snapshot(self.db, receipt["snapshot"], self.root / "recovered.md")
        self.assertEqual((self.root / "recovered.md").read_bytes(), original)
        with self.assertRaises(VaultError):
            import_file(self.db, path, "Notes")

    def test_same_bytes_distinct_names_and_renamed_zip_deduplication(self):
        first = self.load(self.note("one.md", b"# Same note\nUnattributed source."))
        second = self.load(self.note("two.md", b"# Same note\nUnattributed source."))
        self.assertFalse(second["already_imported"])
        self.assertNotEqual(first["snapshot"], second["snapshot"])
        self.assertEqual(first["sha256"], second["sha256"])
        self.assertEqual(len(list_conversations(self.db, "Notes")), 2)
        paths = search(self.db, "Notes", "Unattributed")
        self.assertEqual(
            len({row["digest"] for row in list_conversations(self.db, "Notes")}), 2
        )
        self.assertEqual(
            {
                read_evidence(self.db, row["ref"])["raw"]["logical_path"]
                for row in paths
            },
            {"one.md", "two.md"},
        )
        self.assertTrue(self.load(self.root / "one.md")["already_imported"])
        source = self.archive(
            "notes.zip",
            [
                ("Vault/one.md", b"# ZIP note\nAlpha."),
                ("Vault/two.md", b"# Another\nBeta."),
            ],
        )
        third = self.load(source)
        renamed = self.note("renamed.zip", source.read_bytes())
        self.assertTrue(self.load(renamed)["already_imported"])
        self.assertEqual(self.load(renamed)["snapshot"], third["snapshot"])
        nested = self.archive(
            "nested.zip", [("folder/one.md", (self.root / "one.md").read_bytes())]
        )
        self.load(nested)
        paths = search(self.db, "Notes", "Unattributed")
        self.assertEqual(len({row["ref"] for row in paths}), 3)
        self.assertEqual(
            {
                read_evidence(self.db, row["ref"])["raw"]["logical_path"]
                for row in paths
            },
            {"one.md", "two.md", "folder/one.md"},
        )

    def test_edit_one_note_creates_only_its_new_version_and_revokes_old_bank_entry(
        self,
    ):
        source = self.archive(
            "notes.zip",
            [("a.md", b"# A\nOld wording."), ("b.md", b"# B\nUnchanged wording.")],
        )
        first = self.load(source)
        old = search(self.db, "Notes", "Old")[0]
        selected = review.select_excerpt(self.db, "Notes", old["ref"], 0, 5)
        review.decide(
            self.db,
            "Notes",
            selected["id"],
            "kept",
            "Old",
            "Old wording.",
            expected_revision=0,
        )
        banks.create_bank(self.db, "Notes", "Review")
        banks.add_to_bank(self.db, "Notes", "Review", selected["id"])
        newer = self.archive(
            "notes-next.zip",
            [("a.md", b"# A\nNew wording."), ("b.md", b"# B\nUnchanged wording.")],
        )
        second = self.load(newer)
        self.assertEqual(second["report"]["new_conversation_versions"], 1)
        self.assertEqual(
            self.db.execute("SELECT COUNT(*) FROM versions").fetchone()[0], 3
        )
        self.assertEqual(search(self.db, "Notes", "Old"), [])
        self.assertEqual(
            search(self.db, "Notes", "Old", at_snapshot=first["snapshot"])[0]["ref"],
            old["ref"],
        )
        self.assertIn("Old wording.", read_evidence(self.db, old["ref"])["body"])
        self.assertEqual(
            banks.list_banks(self.db, "Notes"), [{"name": "Review", "count": 0}]
        )
        with self.assertRaises(VaultError):
            review.select_excerpt(self.db, "Notes", old["ref"], 0, 5)
        export_snapshot(self.db, first["snapshot"], self.root / "original.zip")
        self.assertEqual((self.root / "original.zip").read_bytes(), source.read_bytes())

    def test_zip_member_policies_and_unsupported_attachments_are_reported(self):
        link = zipfile.ZipInfo("linked.md")
        link.create_system = 3
        link.external_attr = (stat.S_IFLNK | 0o777) << 16
        note = b"# Safe\n![[assets/picture.png]]\n![missing](missing.pdf)\n![remote](https://example.invalid/p.png)\n"
        path = self.archive(
            "policy.zip",
            [
                ("safe.md", note),
                ("assets/picture.png", b"synthetic png"),
                ("../outside.md", b"bad"),
                ("/absolute.md", b"bad"),
                ("C:/drive.md", b"bad"),
                ("back\\slash.md", b"bad"),
                ("Case.md", b"first"),
                ("case.md", b"second"),
                (".obsidian/plugins/x/README.md", b"Plugin not a note"),
                ("invalid.md", b"\xff\xfe"),
                (link, b"../target"),
            ],
        )
        receipt = self.load(path)
        report = receipt["report"]
        self.assertEqual(report["members"], 11)
        self.assertEqual(report["fully_parsed_members"], 1)
        self.assertEqual(report["markdown_member_counts"]["unsafe_path"], 4)
        self.assertEqual(report["markdown_member_counts"]["ambiguous_path"], 2)
        self.assertEqual(report["markdown_member_counts"]["unsupported_entry"], 1)
        self.assertEqual(report["markdown_member_counts"]["configuration_unindexed"], 1)
        self.assertEqual(report["markdown_member_counts"]["attachment_unindexed"], 1)
        self.assertEqual(report["markdown_member_counts"]["invalid_utf8"], 1)
        self.assertEqual(
            report["attachments"], {"represented": 1, "ambiguous": 0, "unmatched": 1}
        )
        self.assertEqual(report["coverage"]["markdown_unresolved_embeds"], 1)
        self.assertFalse((self.sandbox / "outside.md").exists())
        export_member(
            self.db,
            receipt["snapshot"],
            "assets/picture.png",
            self.root / "picture.copy",
        )
        self.assertEqual((self.root / "picture.copy").read_bytes(), b"synthetic png")
        [current] = list_conversations(self.db, "Notes")
        self.assertEqual(current["conversation"], "markdown:safe.md")

    def test_size_budget_encoding_and_bounded_member_diagnostics(self):
        path = self.archive(
            "budget.zip",
            [
                ("too-big.md", b"x" * (MAX_NOTE_BYTES + 1)),
                ("budget.md", b"123456"),
                ("small.md", b"tiny"),
            ],
        )
        receipt = self.load(path, budget=4)
        self.assertEqual(
            receipt["report"]["markdown_member_counts"],
            {"note_size_limit": 1, "index_budget": 1, "indexed": 1},
        )
        many = self.archive(
            "many.zip", [(f"note-{i}.md", b"source") for i in range(205)]
        )
        report = self.load(many)["report"]
        self.assertEqual(report["conversations"], 205)
        self.assertEqual(len(report["member_diagnostics"]), 200)
        self.assertEqual(report["member_diagnostics_omitted"], 5)
        invalid = self.load(self.note("bad.md", b"\xff"))
        self.assertEqual(
            invalid["report"]["markdown_member_counts"], {"invalid_utf8": 1}
        )
        with self.assertRaises(VaultError):
            self.load(self.note("not-markdown.txt", b"# text"))
        with self.assertRaises(VaultError):
            self.load(self.archive("attachments-only.zip", [("photo.png", b"data")]))

    def test_unicode_aliases_and_exact_attachment_inventory_names(self):
        path = self.archive(
            "unicode.zip",
            [
                ("Café.md", b"one"),
                ("Cafe\u0301.md", b"two"),
                (
                    "folder/safe.md",
                    b"# Safe\n![image](../assets/Caf%C3%A9.png)\n![unsafe](../../outside.png)",
                ),
                ("assets/Cafe\u0301.png", b"synthetic"),
            ],
        )
        report = self.load(path)["report"]
        self.assertEqual(report["markdown_member_counts"]["ambiguous_path"], 2)
        self.assertEqual(report["conversations"], 1)
        self.assertEqual(
            report["attachment_examples"]["represented"][0]["member"],
            "assets/Cafe\u0301.png",
        )
        self.assertEqual(report["coverage"]["markdown_unresolved_embeds"], 1)

    def test_reference_metadata_is_bounded_without_dropping_note_text(self):
        text = ("![[asset.png]]\n" * 1005).encode()
        report = self.load(self.note("dense.md", text))["report"]
        [version] = list_conversations(self.db, "Notes")
        [node] = conversation_nodes(self.db, "Notes", version["version"])["nodes"]
        evidence = read_evidence(self.db, node["ref"])
        self.assertEqual(evidence["body"].encode(), text)
        self.assertEqual(len(evidence["raw"]["embed_references"]), 1000)
        self.assertEqual(report["coverage"]["markdown_omitted_embed_references"], 5)

    def test_malformed_markers_are_bounded_and_never_drop_source(self):
        text = ("![[" * 100_000 + "\n").encode()
        report = self.load(self.note("malformed.md", text))["report"]
        [version] = list_conversations(self.db, "Notes")
        [node] = conversation_nodes(self.db, "Notes", version["version"])["nodes"]
        self.assertEqual(read_evidence(self.db, node["ref"])["body"].encode(), text)
        self.assertEqual(report["coverage"]["markdown_unparsed_embed_markers"], 1000)
        self.assertEqual(
            report["coverage"]["markdown_omitted_embed_references"], 99_000
        )


if __name__ == "__main__":
    unittest.main()
