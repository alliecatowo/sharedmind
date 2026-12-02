"""Ephemeral Apple Vision transcription of one explicitly selected encrypted member.

No source files are extracted, no transcript is persisted, and no review/bank is
created. Source bytes and derived results are bounded independently.
"""

import base64
import json
import math
import platform
import struct
import subprocess
import unicodedata
import zipfile
import zlib
from hashlib import sha256

from .apple_model import _binary
from .attachments import _kind, _snapshot_zip
from .database import VaultError, source_info
from .markdown_source import logical_path

MAX_BYTES = 8 * 1024**2
MAX_PIXELS = 12_000_000
MAX_DIMENSION = 6000
MAX_LINES = 500
MAX_TEXT = 30_000
TIMEOUT = 30


def available():
    return platform.system() == "Darwin"


def _dimensions(width, height):
    if not (
        1 <= width <= MAX_DIMENSION
        and 1 <= height <= MAX_DIMENSION
        and width * height <= MAX_PIXELS
    ):
        raise VaultError(
            "Choose an image up to 6,000 pixels per side and 12 megapixels."
        )
    return width, height


def image_header(data):
    """Reject unsafe dimensions/unsupported structures before image decode or preview."""
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        offset, dimensions, ended = 8, None, False
        while offset + 12 <= len(data):
            size, kind = struct.unpack_from(">I4s", data, offset)
            end = offset + 12 + size
            if end > len(data):
                break
            body = data[offset + 8 : offset + 8 + size]
            crc = struct.unpack_from(">I", data, offset + 8 + size)[0]
            if zlib.crc32(kind + body) != crc:
                raise VaultError("This PNG failed its integrity check.")
            if offset == 8:
                if kind != b"IHDR" or size != 13:
                    break
                dimensions = _dimensions(*struct.unpack_from(">II", body))
            elif kind == b"IHDR":
                break
            if kind == b"acTL":
                raise VaultError(
                    "Animated images are not supported for text recognition."
                )
            if kind == b"IEND":
                ended = size == 0 and end == len(data)
                break
            offset = end
        if dimensions and ended:
            return "png", *dimensions
    elif data.startswith(b"\xff\xd8"):
        offset, dimensions = 2, None
        while offset < len(data):
            if data[offset] != 0xFF:
                break
            while offset < len(data) and data[offset] == 0xFF:
                offset += 1
            if offset >= len(data):
                break
            marker = data[offset]
            offset += 1
            if marker in (0xD8, 0xD9, 0, 1) or 0xD0 <= marker <= 0xD7:
                break
            if offset + 2 > len(data):
                break
            size = struct.unpack_from(">H", data, offset)[0]
            if size < 2 or offset + size > len(data):
                break
            if marker in (0xC0, 0xC1, 0xC2):
                if dimensions or size < 8:
                    break
                height, width = struct.unpack_from(">HH", data, offset + 3)
                dimensions = _dimensions(width, height)
            elif marker in (0xC3, 0xC5, 0xC6, 0xC7, 0xC9, 0xCA, 0xCB, 0xCD, 0xCE, 0xCF):
                break
            if marker == 0xDA:
                if dimensions and data.endswith(b"\xff\xd9"):
                    return "jpeg", *dimensions
                break
            offset += size
    raise VaultError("Choose a complete, static PNG or JPEG image.")


def _owner(db, account, snapshot):
    info = source_info(db, snapshot)
    if not isinstance(account, str) or not account or info["account"] != account:
        raise VaultError("Choose a snapshot from the selected local account.")
    return info


def inventory(db, account, snapshot, query="", limit=30, offset=0):
    from .attachments import list_members

    _owner(db, account, snapshot)
    if (
        not isinstance(query, str)
        or len(query) > 256
        or not 1 <= limit <= 30
        or not 0 <= offset <= 2_147_483_647
    ):
        raise VaultError("Choose a bounded attachment inventory page.")
    return list_members(db, snapshot, query, limit, offset)


def read_image(db, account, snapshot, member):
    """Read one checked, unambiguous regular PNG/JPEG directly into bounded memory."""
    info = _owner(db, account, snapshot)
    if (
        not isinstance(member, str)
        or not member
        or len(member) > 1024
        or logical_path(member) != member
    ):
        raise VaultError("Choose one safe, exact archive member path.")
    if member.rsplit(".", 1)[-1].lower() not in ("png", "jpg", "jpeg"):
        raise VaultError(
            "Text recognition supports selected PNG and JPEG members only."
        )
    with _snapshot_zip(db, snapshot) as archive:
        entries = archive.infolist()
        aliases = [
            e
            for e in entries
            if unicodedata.normalize("NFC", e.orig_filename).casefold()
            == member.casefold()
        ]
        if len(aliases) != 1 or aliases[0].orig_filename != member:
            raise VaultError("This archive member path is missing or ambiguous.")
        entry = aliases[0]
        member_index = entries.index(entry)
        if (
            entry.orig_filename != entry.filename
            or _kind(entry) != "file"
            or entry.flag_bits & 1
        ):
            raise VaultError("Choose an unencrypted regular image member.")
        if not 1 <= entry.file_size <= MAX_BYTES:
            raise VaultError("Choose an image no larger than 8 MiB.")
        try:
            with archive.open(entry) as source:
                data = source.read(MAX_BYTES + 1)
                if len(data) > MAX_BYTES or source.read(1):
                    raise VaultError("This image exceeds the 8 MiB limit.")
        except (
            zipfile.BadZipFile,
            RuntimeError,
            OSError,
            EOFError,
            NotImplementedError,
            zlib.error,
        ) as exc:
            raise VaultError("This image member failed its integrity check.") from exc
        if len(data) != entry.file_size or zlib.crc32(data) != entry.CRC:
            raise VaultError("This image member failed its size or CRC check.")
    kind, width, height = image_header(data)
    if (kind == "png") != member.lower().endswith(".png"):
        raise VaultError(
            "The image format does not match its archive member extension."
        )
    proof = {
        "account": account,
        "snapshot": snapshot,
        "snapshot_sha256": info["digest"],
        "provider": info["provider"],
        "member": member,
        "member_index": member_index,
        "member_sha256": sha256(data).hexdigest(),
        "crc32": f"{entry.CRC:08x}",
        "encoded_bytes": len(data),
        "format": kind,
        "width": width,
        "height": height,
    }
    return data, proof


def validate_result(result, proof):
    """Validate the fixed helper boundary; never accept user-supplied OCR output."""
    if (
        not isinstance(result, dict)
        or result.get("engine") != "apple_vision"
        or result.get("image_sha256") != proof["member_sha256"]
    ):
        raise VaultError("The text recognition source proof did not match.")
    if any(result.get(key) != proof[key] for key in ("format", "width", "height")):
        raise VaultError("The image dimensions did not match the recognition result.")
    if (
        type(result.get("revision")) is not int
        or not 1 <= result["revision"] <= 100
        or type(result.get("orientation")) is not int
        or result["orientation"] not in range(1, 9)
        or result.get("coordinate_space") != "normalized_bottom_left"
        or result.get("language_correction") is not False
    ):
        raise VaultError("The recognition metadata is unsupported.")
    text, lines = result.get("text"), result.get("lines")
    if (
        not isinstance(text, str)
        or len(text) > MAX_TEXT
        or not isinstance(lines, list)
        or len(lines) > MAX_LINES
    ):
        raise VaultError("The recognition result exceeds the transcript limits.")
    parts, offset = [], 0
    for index, line in enumerate(lines):
        if (
            not isinstance(line, dict)
            or not isinstance(line.get("text"), str)
            or not line["text"]
        ):
            raise VaultError("The recognized line was incomplete.")
        start = offset + (1 if index else 0)
        end = start + len(line["text"])
        if any(type(line.get(key)) is not int for key in ("index", "start", "end")) or (
            line["index"],
            line["start"],
            line["end"],
        ) != (index, start, end):
            raise VaultError("The recognized line offsets did not match.")
        box = line.get("box")
        if not isinstance(box, dict) or set(box) != {"x", "y", "width", "height"}:
            raise VaultError("The recognized line geometry was incomplete.")
        for number in [line.get("confidence"), *box.values()]:
            if (
                type(number) not in (int, float)
                or not math.isfinite(number)
                or not 0 <= number <= 1
            ):
                raise VaultError(
                    "The recognized line geometry or confidence was invalid."
                )
        if box["x"] + box["width"] > 1.000001 or box["y"] + box["height"] > 1.000001:
            raise VaultError("The recognized line extends outside its source image.")
        parts.append(line["text"])
        offset = end
    if "\n".join(parts) != text:
        raise VaultError("The recognized text did not match its source lines.")
    return result


def recognize(db, account, snapshot, member):
    """Return only an ephemeral transcription; this function performs no SQL writes."""
    if not available():
        raise VaultError(
            "On-device image text recognition requires a Mac with Apple Vision."
        )
    data, proof = read_image(db, account, snapshot, member)
    packet = json.dumps(
        {"image": base64.b64encode(data).decode("ascii")}, separators=(",", ":")
    ).encode()
    try:
        with _binary("recognize_text.swift") as binary:
            response = subprocess.run(
                [str(binary)],
                input=packet,
                capture_output=True,
                check=False,
                timeout=TIMEOUT,
            )
        if response.returncode or len(response.stdout) > 2 * 1024**2:
            raise VaultError(
                "Text recognition could not complete within the supported image limits."
            )
        result = validate_result(json.loads(response.stdout), proof)
    except subprocess.TimeoutExpired as exc:
        raise VaultError(
            "Image text recognition exceeded its 30-second runtime limit."
        ) from exc
    except (OSError, ValueError) as exc:
        raise VaultError("Unable to read the local text recognition result.") from exc
    return {
        "role": "attachment_transcription",
        "persisted": False,
        "source": proof,
        "result": result,
    }
