"""Selected synthetic images only; no user archives and no extracted image files."""

import copy
import json
import platform
import stat
import struct
import subprocess
import tempfile
import unittest
import zipfile
import zlib
from contextlib import ExitStack, contextmanager
from hashlib import sha256
from io import BytesIO
from pathlib import Path
from unittest.mock import patch

from sharedmind_vault import ocr, query, suggestions
from sharedmind_vault.database import BLOCK, VaultError, open_vault, write_transaction
from sharedmind_vault.ingest import import_file
from sharedmind_vault.recovery import backup_vault, verify_vault


def png(width=4, height=4):
    def chunk(kind, data):
        return (
            struct.pack(">I", len(data))
            + kind
            + data
            + struct.pack(">I", zlib.crc32(kind + data))
        )

    return (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0))
        + chunk(
            b"IDAT",
            zlib.compress((b"\x00" + b"\xff\xff\xff" * min(width, 4)) * min(height, 4)),
        )
        + chunk(b"IEND", b"")
    )


def archive(entries):
    output = BytesIO()
    with zipfile.ZipFile(output, "w") as z:
        for name, data in entries:
            z.writestr(name, data)
    return output.getvalue()


def add_snapshot(db, entries, account="Image account", filename="synthetic.zip"):
    data = archive(entries)
    with write_transaction(db):
        snapshot = db.execute(
            "INSERT INTO snapshots(account,digest,filename,byte_size) VALUES(?,?,?,?) RETURNING id",
            (account, sha256(data).hexdigest(), filename, len(data)),
        ).fetchone()[0]
        db.executemany(
            "INSERT INTO source_blocks VALUES(?,?,?)",
            (
                (snapshot, i // BLOCK, data[i : i + BLOCK])
                for i in range(0, len(data), BLOCK)
            ),
        )
    return snapshot


def result(proof, text="I prefer green tea."):
    return {
        "engine": "apple_vision",
        "revision": 3,
        "format": proof["format"],
        "width": proof["width"],
        "height": proof["height"],
        "orientation": 1,
        "image_sha256": proof["member_sha256"],
        "text": text,
        "coordinate_space": "normalized_bottom_left",
        "language_correction": False,
        "lines": [
            {
                "index": 0,
                "text": text,
                "start": 0,
                "end": len(text),
                "confidence": 0.9,
                "box": {"x": 0.1, "y": 0.2, "width": 0.8, "height": 0.1},
            }
        ],
    }


class OCRTests(unittest.TestCase):
    def setUp(self):
        self.stack = ExitStack()
        self.addCleanup(self.stack.close)
        self.root = Path(self.stack.enter_context(tempfile.TemporaryDirectory()))
        self.path = self.root / "synthetic.smvault"
        self.db = self.stack.enter_context(
            open_vault(self.path, "synthetic OCR only", create=True)
        )

    def test_selected_member_proof_owner_and_no_plaintext_file(self):
        data = png()
        first = add_snapshot(self.db, [("images/receipt.png", data)])
        second = add_snapshot(
            self.db, [("images/receipt.png", data)], filename="second.zip"
        )
        other = add_snapshot(self.db, [("images/receipt.png", data)], account="Other")
        before = set(self.root.iterdir())
        for snapshot, account in (
            (first, "Image account"),
            (second, "Image account"),
            (other, "Other"),
        ):
            original, proof = ocr.read_image(
                self.db, account, snapshot, "images/receipt.png"
            )
            self.assertEqual(original, data)
            self.assertEqual(proof["snapshot"], snapshot)
            self.assertEqual(proof["account"], account)
            self.assertEqual(proof["member_sha256"], sha256(data).hexdigest())
        self.assertEqual(before, set(self.root.iterdir()))
        for method, args in (
            (ocr.read_image, ("Image account", other, "images/receipt.png")),
            (ocr.inventory, ("Other", first)),
        ):
            with self.assertRaises(VaultError):
                method(self.db, *args)

    def test_path_type_case_unicode_and_size_limits(self):
        special = zipfile.ZipInfo("link.png")
        special.create_system = 3
        special.external_attr = (stat.S_IFLNK | 0o777) << 16
        for entries, member in [
            ([("../escape.png", png())], "../escape.png"),
            ([("A.png", png()), ("a.png", png())], "A.png"),
            ([("é.png", png()), ("e\u0301.png", png())], "é.png"),
            ([(special, png())], "link.png"),
            ([("fake.png", b"<svg onload='alert(1)'/>")], "fake.png"),
            ([("large.png", png(6001, 1))], "large.png"),
            ([("large.png", png(4000, 4000))], "large.png"),
            ([("many.png", b"x" * (ocr.MAX_BYTES + 1))], "many.png"),
            ([("wrong.jpg", png())], "wrong.jpg"),
        ]:
            snapshot = add_snapshot(
                self.db, entries, filename=f"case-{self.db.total_changes}.zip"
            )
            with self.subTest(member=member), self.assertRaises(VaultError):
                ocr.read_image(self.db, "Image account", snapshot, member)

    def test_corruption_animation_and_invalid_geometry_are_rejected(self):
        data = bytearray(png())
        data[-1] ^= 1
        with self.assertRaises(VaultError):
            ocr.image_header(data)
        data = png()
        body = struct.pack(">II", 2, 0)
        chunk = (
            struct.pack(">I", 8)
            + b"acTL"
            + body
            + struct.pack(">I", zlib.crc32(b"acTL" + body))
        )
        with self.assertRaises(VaultError):
            ocr.image_header(data[:33] + chunk + data[33:])
        snapshot = add_snapshot(self.db, [("a.png", png())])
        _, proof = ocr.read_image(self.db, "Image account", snapshot, "a.png")
        good = result(proof, "😀 café")
        self.assertEqual(ocr.validate_result(good, proof), good)
        for mutate in [
            lambda r: r.update(image_sha256="0" * 64),
            lambda r: r["lines"][0].update(end=8),
            lambda r: r["lines"][0].update(confidence=float("nan")),
            lambda r: r["lines"][0]["box"].update(width=0.99),
            lambda r: r.update(language_correction=True),
            lambda r: r.update(text="different"),
            lambda r: r.update(lines=[]),
            lambda r: r.update(text="x" * 30001),
        ]:
            bad = copy.deepcopy(good)
            mutate(bad)
            with self.assertRaises(VaultError):
                ocr.validate_result(bad, proof)

    def test_ephemeral_boundary_timeout_readonly_reopen_backup_and_no_discovery(self):
        snapshot = add_snapshot(self.db, [("a.png", png())])
        _, proof = ocr.read_image(self.db, "Image account", snapshot, "a.png")

        @contextmanager
        def binary(_):
            yield Path("/synthetic-fixed-helper")

        before = self.db.total_changes
        completed = subprocess.CompletedProcess(
            [], 0, json.dumps(result(proof)).encode(), b""
        )
        with (
            patch.object(ocr, "available", return_value=True),
            patch.object(ocr, "_binary", binary),
            patch.object(ocr.subprocess, "run", return_value=completed) as native,
        ):
            packet = ocr.recognize(self.db, "Image account", snapshot, "a.png")
            self.assertFalse(packet["persisted"])
            self.assertEqual(packet["role"], "attachment_transcription")
            self.assertEqual(native.call_args.kwargs["timeout"], 30)
            self.assertIn(b'"image":', native.call_args.kwargs["input"])
            self.assertEqual(self.db.total_changes, before)
        self.assertEqual(self.db.execute("SELECT count(*) FROM nodes").fetchone()[0], 0)
        self.assertEqual(
            self.db.execute("SELECT count(*) FROM proposals").fetchone()[0], 0
        )
        self.assertEqual(query.search(self.db, "Image account", "green tea"), [])
        # There is no indexed source eligible for even explicitly enabled model discovery.
        self.assertEqual(query.list_conversations(self.db, "Image account"), [])
        # Even when the owner explicitly runs discovery on a conversation in the
        # same archive/account, the temporary OCR packet is not an input source.
        source = self.root / "conversation.json"
        source.write_text(
            json.dumps(
                [
                    {
                        "id": "source",
                        "mapping": {
                            "a": {
                                "id": "a",
                                "message": {
                                    "author": {"role": "assistant"},
                                    "content": {
                                        "parts": [
                                            "Synthetic quoted image, not owner identity."
                                        ]
                                    },
                                },
                            }
                        },
                        "current_node": "a",
                    }
                ]
            )
        )
        import_file(self.db, source, "Image account")
        version = query.list_conversations(self.db, "Image account")[0]["version"]
        with patch.object(
            suggestions,
            "_model",
            side_effect=AssertionError("Image transcription must not reach a model"),
        ) as classifier:
            suggestions.suggest(self.db, "Image account", version, classify=classifier)
            classifier.assert_not_called()
        self.assertEqual(
            self.db.execute("SELECT count(*) FROM proposals").fetchone()[0], 0
        )
        with (
            patch.object(ocr, "available", return_value=True),
            patch.object(ocr, "_binary", binary),
            patch.object(
                ocr.subprocess, "run", side_effect=subprocess.TimeoutExpired([], 15)
            ),
            self.assertRaisesRegex(VaultError, "30-second"),
        ):
            ocr.recognize(self.db, "Image account", snapshot, "a.png")
        with open_vault(self.path, "synthetic OCR only", readonly=True) as reopened:
            self.assertTrue(verify_vault(reopened, deep=True)["ok"])
            report = backup_vault(
                reopened, self.root / "backup.smvault", "different synthetic secret"
            )
            self.assertTrue(report["ok"])
        with open_vault(
            self.root / "backup.smvault", "different synthetic secret", readonly=True
        ) as backup:
            self.assertEqual(
                ocr.read_image(backup, "Image account", snapshot, "a.png")[0], png()
            )

    @unittest.skipUnless(
        platform.system() == "Darwin", "actual Apple Vision acceptance requires macOS"
    )
    def test_actual_apple_vision_png_and_jpeg_acceptance(self):
        from ocr_fixture import image_bytes

        for kind in ("png", "jpeg"):
            image = image_bytes(kind)
            member = f"synthetic/{kind}.{kind}"
            snapshot = add_snapshot(self.db, [(member, image)], filename=f"{kind}.zip")
            before = self.db.total_changes
            packet = ocr.recognize(self.db, "Image account", snapshot, member)
            self.assertIn("4827", packet["result"]["text"])
            self.assertIn("green tea", packet["result"]["text"].lower())
            self.assertEqual(
                packet["source"]["member_sha256"], sha256(image).hexdigest()
            )
            self.assertEqual(self.db.total_changes, before)
            self.assertGreaterEqual(len(packet["result"]["lines"]), 2)
            self.assertLessEqual(len(packet["result"]["lines"]), 500)
            self.assertFalse(packet["result"]["language_correction"])


if __name__ == "__main__":
    unittest.main()
