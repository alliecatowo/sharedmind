"""ZIP inspection and selected export against a synthetic encrypted vault."""

import os
import stat
import tempfile
import unittest
import warnings
import zipfile
import zlib
from contextlib import ExitStack
from hashlib import sha256
from io import BytesIO
from pathlib import Path
from unittest.mock import patch

from sharedmind_vault.attachments import (
    attachment_coverage,
    coverage_member_names,
    export_member,
    list_members,
)
from sharedmind_vault.database import BLOCK, VaultError, open_vault, write_transaction


def zip_bytes(entries):
    stream = BytesIO()
    with zipfile.ZipFile(stream, "w") as archive, warnings.catch_warnings():
        # Duplicate names deliberately exercise ambiguous selection.
        warnings.filterwarnings(
            "ignore", message="Duplicate name:", category=UserWarning
        )
        for name, data in entries:
            archive.writestr(name, data)
    return stream.getvalue()


def unix_entry(name, mode):
    info = zipfile.ZipInfo(name)
    info.create_system = 3
    info.external_attr = mode << 16
    return info


class AttachmentTests(unittest.TestCase):
    def setUp(self):
        self.stack = ExitStack()
        self.addCleanup(self.stack.close)
        self.root = Path(self.stack.enter_context(tempfile.TemporaryDirectory()))
        vault = self.root / "archive.smvault"
        self.db = self.stack.enter_context(
            open_vault(vault, "synthetic passphrase", create=True)
        )

    def snapshot(self, data, name="synthetic.zip"):
        with write_transaction(self.db):
            snapshot = self.db.execute(
                "INSERT INTO snapshots(account,digest,filename,byte_size) VALUES(?,?,?,?) RETURNING id",
                ("fixture", sha256(data).hexdigest(), name, len(data)),
            ).fetchone()[0]
            self.db.executemany(
                "INSERT INTO source_blocks VALUES(?,?,?)",
                (
                    (snapshot, index // BLOCK, data[index : index + BLOCK])
                    for index in range(0, len(data), BLOCK)
                ),
            )
        return snapshot

    def test_inventory_retains_unknown_names_order_and_metadata(self):
        content = b"<div>Unknown synthetic media</div>"
        data = zip_bytes(
            [
                ("unclassified/Μήλο.HTML", content),
                ("conversations.json", b"[]"),
                ("file-service-export.bin", b"\x00\xff"),
                ("Assets/", b""),
            ]
        )
        snapshot = self.snapshot(data)
        result = list_members(self.db, snapshot, limit=2, offset=1)
        self.assertEqual(
            (result["total"], result["offset"], result["limit"]), (4, 1, 2)
        )
        self.assertEqual(
            [entry["name"] for entry in result["members"]],
            ["conversations.json", "file-service-export.bin"],
        )
        item = list_members(self.db, snapshot, query="ΜΉΛΟ.html")["members"][0]
        self.assertEqual(
            item,
            {
                "name": "unclassified/Μήλο.HTML",
                "bytes": len(content),
                "compressed_bytes": len(content),
                "crc32": f"{zlib.crc32(content):08x}",
                "kind": "file",
                "ambiguous": False,
            },
        )
        self.assertEqual(list_members(self.db, snapshot, offset=9)["members"], [])
        self.assertEqual(
            list_members(self.db, snapshot, query="assets")["members"][0]["kind"],
            "directory",
        )
        for arguments in ({"offset": -1}, {"limit": 0}):
            with self.assertRaises(VaultError):
                list_members(self.db, snapshot, **arguments)

    def test_export_streams_exact_unclassified_bytes_to_explicit_path(self):
        member = "../unexpected.bin"
        content = b"\x00\xffsynthetic" * (BLOCK // 11 + 1)
        snapshot = self.snapshot(zip_bytes([(member, content), ("empty", b"")]))
        exports = self.root / "exports"
        exports.mkdir()
        output = exports / "my-file"
        outcome = export_member(
            self.db, snapshot, member, output, max_bytes=len(content)
        )
        self.assertEqual(
            outcome,
            {
                "snapshot": snapshot,
                "member": member,
                "output": str(output),
                "bytes": len(content),
                "sha256": sha256(content).hexdigest(),
            },
        )
        self.assertEqual(output.read_bytes(), content)
        self.assertEqual(stat.S_IMODE(output.stat().st_mode) & 0o077, 0)
        self.assertFalse((self.root / "unexpected.bin").exists())
        self.assertEqual(set(exports.iterdir()), {output})
        empty = exports / "empty-output"
        export_member(self.db, snapshot, "empty", empty, max_bytes=0)
        self.assertEqual(empty.read_bytes(), b"")
        with self.assertRaisesRegex(VaultError, "Exact"):
            export_member(self.db, snapshot, "../UNEXPECTED.BIN", exports / "no-file")
        with self.assertRaisesRegex(VaultError, "byte limit"):
            export_member(
                self.db,
                snapshot,
                member,
                exports / "no-file",
                max_bytes=len(content) - 1,
            )
        uncapped = exports / "uncapped"
        export_member(self.db, snapshot, member, uncapped, max_bytes=None)
        self.assertEqual(uncapped.read_bytes(), content)

    def test_duplicate_truncated_and_non_regular_members_cannot_be_exported(self):
        data = zip_bytes(
            [
                ("repeat", b"one"),
                ("repeat", b"two"),
                ("safe", b"a"),
                ("safeXtail", b"b"),
                ("folder/", b""),
                (unix_entry("no-trailing-slash", stat.S_IFDIR | 0o755), b""),
                (unix_entry("symlink", stat.S_IFLNK | 0o777), b"synthetic-target"),
                (unix_entry("device", stat.S_IFCHR | 0o600), b""),
                (unix_entry("fifo", stat.S_IFIFO | 0o600), b""),
            ]
        ).replace(b"safeXtail", b"safe\x00tail")
        snapshot = self.snapshot(data)
        rows = list_members(self.db, snapshot)["members"]
        self.assertEqual(
            [row["name"] for row in rows if row["ambiguous"]],
            ["repeat", "repeat", "safe", "safe\x00tail"],
        )
        self.assertEqual(
            [row["kind"] for row in rows[-5:]],
            ["directory", "directory", "special", "special", "special"],
        )
        output = self.root / "must-not-exist"
        for name in ("repeat", "safe", "safe\x00tail"):
            with self.assertRaisesRegex(VaultError, "ambiguous"):
                export_member(self.db, snapshot, name, output)
        for name in ("folder/", "no-trailing-slash", "symlink", "device", "fifo"):
            with self.assertRaisesRegex(VaultError, "regular"):
                export_member(self.db, snapshot, name, output)
        self.assertFalse(output.exists())

    def test_corrupt_member_never_publishes_plaintext(self):
        data = zip_bytes([("member", b"Synthetic payload body")])
        snapshot = self.snapshot(
            data.replace(b"Synthetic payload body", b"Corrupted payload body")
        )
        self.assertEqual(list_members(self.db, snapshot)["total"], 1)
        output = self.root / "output"
        before = set(self.root.iterdir())
        with self.assertRaisesRegex(VaultError, "integrity"):
            export_member(self.db, snapshot, "member", output)
        self.assertEqual(set(self.root.iterdir()), before)

    def test_destination_collisions_never_write_through_symlinks(self):
        snapshot = self.snapshot(zip_bytes([("member", b"Original bytes")]))
        output = self.root / "existing"
        output.write_bytes(b"Existing bytes")
        live_link = self.root / "live"
        live_link.symlink_to(output)
        missing = self.root / "missing"
        dangling = self.root / "dangling"
        dangling.symlink_to(missing)
        for path in (output, live_link, dangling):
            with self.assertRaisesRegex(VaultError, "new destination"):
                export_member(self.db, snapshot, "member", path)
        self.assertEqual(output.read_bytes(), b"Existing bytes")
        self.assertTrue(live_link.is_symlink())
        self.assertTrue(dangling.is_symlink())
        self.assertFalse(missing.exists())

        raced = self.root / "raced"
        link = os.link

        def another_writer(source, destination, **kwargs):
            raced.symlink_to(missing)
            return link(source, destination, **kwargs)

        with (
            patch("sharedmind_vault.attachments.os.link", side_effect=another_writer),
            self.assertRaisesRegex(VaultError, "new destination"),
        ):
            export_member(self.db, snapshot, "member", raced)
        self.assertTrue(raced.is_symlink())
        self.assertFalse(missing.exists())
        self.assertEqual(list(self.root.glob(".sharedmind-member-*")), [])

    def test_json_snapshot_and_missing_snapshot_are_clear_errors(self):
        snapshot = self.snapshot(b"[]", "conversations.json")
        with self.assertRaisesRegex(VaultError, "readable ZIP"):
            list_members(self.db, snapshot)
        with self.assertRaisesRegex(VaultError, "not found"):
            list_members(self.db, snapshot + 1)


class AttachmentCoverageTests(unittest.TestCase):
    def test_matches_only_exact_path_and_unique_supported_file_ids(self):
        refs = [
            "nested/cover.png",
            "file-AB12",
            "sediment://file_00123",
            "file-service://synthetic-image",
            "file-NOTUNIQUE",
            "nested/duplicate",
            "pattern.txt",
            "FILE-AB12",
            "file-A",
            "https://example.com/cover.png",
            "assets/",
            "file-AB12",
        ]
        names = [
            "nested/cover.png",
            "assets/file-AB12-original.png",
            "archives/file_00123.pdf",
            "assets/synthetic-image",
            "file-NOTUNIQUE",
            "nested/file-NOTUNIQUE.png",
            "nested/duplicate",
            "nested/duplicate",
            "random/pattern.txt",
            "file-AB.png",
            "assets/",
        ]
        result = attachment_coverage(iter(refs), iter(names))
        self.assertEqual(
            result["represented"],
            [
                {
                    "ref": "nested/cover.png",
                    "member": "nested/cover.png",
                    "match": "path",
                },
                {
                    "ref": "file-AB12",
                    "member": "assets/file-AB12-original.png",
                    "match": "provider_file_id",
                },
                {
                    "ref": "sediment://file_00123",
                    "member": "archives/file_00123.pdf",
                    "match": "provider_file_id",
                },
                {
                    "ref": "file-service://synthetic-image",
                    "member": "assets/synthetic-image",
                    "match": "provider_file_id",
                },
            ],
        )
        self.assertEqual(
            result["ambiguous"],
            [
                {
                    "ref": "file-NOTUNIQUE",
                    "members": ["file-NOTUNIQUE", "nested/file-NOTUNIQUE.png"],
                },
                {
                    "ref": "nested/duplicate",
                    "members": ["nested/duplicate", "nested/duplicate"],
                },
            ],
        )
        self.assertEqual(
            result["unmatched"],
            [
                "pattern.txt",
                "FILE-AB12",
                "file-A",
                "https://example.com/cover.png",
                "assets/",
            ],
        )

    def test_inventory_candidates_preserve_file_special_collisions(self):
        data = zip_bytes(
            [
                ("eligible", b"bytes"),
                ("collision", b"bytes"),
                (unix_entry("collision", stat.S_IFLNK | 0o777), b"target"),
                (unix_entry("only-link", stat.S_IFLNK | 0o777), b"target"),
                ("directory/", b""),
            ]
        )
        with zipfile.ZipFile(BytesIO(data)) as archive:
            names = coverage_member_names(iter(archive.infolist()))
        self.assertEqual(names, ["eligible", "collision", "collision"])
        result = attachment_coverage(
            ["eligible", "collision", "only-link", "directory/"], names
        )
        self.assertEqual(len(result["represented"]), 1)
        self.assertEqual(
            result["ambiguous"],
            [{"ref": "collision", "members": ["collision", "collision"]}],
        )
        self.assertEqual(result["unmatched"], ["only-link", "directory/"])


if __name__ == "__main__":
    unittest.main()
