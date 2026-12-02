"""Inspect recorded ZIP metadata and export one explicitly selected regular file."""

import lzma
import os
import re
import stat
import struct
import tempfile
import zipfile
import zlib
from collections import Counter, defaultdict
from collections.abc import Iterable
from contextlib import contextmanager
from hashlib import sha256
from pathlib import Path

from .database import BLOCK, SnapshotReader, VaultError, source_info

DEFAULT_MEMBER_BYTES = 1024**3
_FILE_ID = re.compile(r"file[-_][A-Za-z0-9]+")
_NAMED_FILE_ID = re.compile(r"(?P<id>file[-_][A-Za-z0-9]+)(?=$|[-.])")
_PROVIDER_POINTER = re.compile(
    r"(?:file-service|sediment)://([A-Za-z0-9][A-Za-z0-9_-]*)"
)
_SCHEME = re.compile(r"[A-Za-z][A-Za-z0-9+.-]*:")


@contextmanager
def _snapshot_zip(db, snapshot):
    info = source_info(db, snapshot)
    with SnapshotReader(db, snapshot, info["byte_size"]) as reader:
        try:
            archive = zipfile.ZipFile(reader)
        except (
            zipfile.BadZipFile,
            ValueError,
            struct.error,
            NotImplementedError,
        ) as exc:
            raise VaultError("This snapshot is not a readable ZIP archive.") from exc
        with archive:
            yield archive


def _kind(entry: zipfile.ZipInfo) -> str:
    mode = stat.S_IFMT(entry.external_attr >> 16)
    # The lower attributes can declare a DOS volume, device, or reparse point.
    if mode not in (0, stat.S_IFREG, stat.S_IFDIR) or entry.external_attr & 0x448:
        return "special"
    if entry.is_dir() or mode == stat.S_IFDIR or entry.external_attr & 0x10:
        return "directory"
    return "file"


def _ambiguous(entry: zipfile.ZipInfo, counts: Counter) -> bool:
    # orig_filename retains names that ZipInfo truncates at NUL or translates.
    return entry.orig_filename != entry.filename or counts[entry.filename] != 1


def list_members(db, snapshot, query="", limit=50, offset=0):
    """Return decoded names in central-directory order, including unexportable entries."""
    if limit < 1 or offset < 0:
        raise VaultError("Choose a positive ZIP member limit and a nonnegative offset.")
    with _snapshot_zip(db, snapshot) as archive:
        entries = archive.infolist()
        counts = Counter(entry.filename for entry in entries)
        needle = query.casefold()
        selected = [
            entry for entry in entries if needle in entry.orig_filename.casefold()
        ]
        return {
            "snapshot": snapshot,
            "total": len(selected),
            "offset": offset,
            "limit": limit,
            "members": [
                {
                    "name": entry.orig_filename,
                    "bytes": entry.file_size,
                    "compressed_bytes": entry.compress_size,
                    "crc32": f"{entry.CRC:08x}",
                    "kind": _kind(entry),
                    "ambiguous": _ambiguous(entry, counts),
                }
                for entry in selected[offset : offset + limit]
            ],
        }


def export_member(
    db, snapshot, member, output: Path, *, max_bytes=DEFAULT_MEMBER_BYTES
):
    """Verify one exact archive entry and publish its bytes to a new user-chosen path."""
    if not isinstance(member, str) or not member:
        raise VaultError("Specify an exact ZIP member name from the inventory.")
    if max_bytes is not None and max_bytes < 0:
        raise VaultError("Choose a nonnegative ZIP member byte limit.")
    output = output.expanduser()
    with _snapshot_zip(db, snapshot) as archive:
        entries = archive.infolist()
        entry = next((item for item in entries if item.orig_filename == member), None)
        if entry is None:
            raise VaultError("Exact ZIP member name not found. Check the inventory.")
        counts = Counter(item.filename for item in entries)
        if _ambiguous(entry, counts):
            raise VaultError("This ZIP member name is ambiguous.")
        if _kind(entry) != "file":
            raise VaultError("Only regular ZIP members can be exported.")
        if entry.flag_bits & 1:
            raise VaultError(
                "An encrypted ZIP member cannot be exported by this command."
            )
        if max_bytes is not None and entry.file_size > max_bytes:
            raise VaultError("This ZIP member exceeds the export byte limit.")
        if os.path.lexists(output):
            raise VaultError("Choose a new destination for the exported member.")
        byte_count, digest = _write_member(archive, entry, output, max_bytes)
    return {
        "snapshot": snapshot,
        "member": member,
        "output": str(output),
        "bytes": byte_count,
        "sha256": digest,
    }


def _write_member(archive, entry, output, max_bytes):
    digest = sha256()
    crc = byte_count = 0
    with tempfile.NamedTemporaryFile(
        dir=output.parent,
        prefix=".sharedmind-member-",
        delete_on_close=False,
    ) as dest:
        try:
            with archive.open(entry) as source:
                while chunk := source.read(BLOCK):
                    byte_count += len(chunk)
                    if max_bytes is not None and byte_count > max_bytes:
                        raise VaultError(
                            "This ZIP member exceeds the export byte limit."
                        )
                    crc = zlib.crc32(chunk, crc)
                    digest.update(chunk)
                    dest.write(chunk)
        except (
            zipfile.BadZipFile,
            EOFError,
            RuntimeError,
            NotImplementedError,
            struct.error,
            lzma.LZMAError,
            zlib.error,
        ) as exc:
            raise VaultError(
                "The ZIP member is unsupported or failed its integrity check."
            ) from exc
        if byte_count != entry.file_size or crc != entry.CRC:
            raise VaultError("The ZIP member failed its size or CRC check.")
        dest.flush()
        os.fsync(dest.fileno())
        dest.close()
        try:
            # A concurrent creator or a dangling destination symlink also makes link fail.
            os.link(dest.name, output, follow_symlinks=False)
        except FileExistsError as exc:
            raise VaultError(
                "Choose a new destination for the exported member."
            ) from exc
    return byte_count, digest.hexdigest()


def coverage_member_names(entries: Iterable[zipfile.ZipInfo]) -> list[str]:
    """Select names with a regular candidate, retaining all aliases of each candidate."""
    entries = list(entries)
    regular_names = {
        entry.filename
        for entry in entries
        if entry.orig_filename == entry.filename and _kind(entry) == "file"
    }
    return [entry.filename for entry in entries if entry.filename in regular_names]


def attachment_coverage(refs: Iterable[str], member_names: Iterable[str]):
    """Classify distinct explicit refs by exact path or an unambiguous provider file ID.

    Pass candidate file names in archive order, retaining duplicate occurrences.
    A match describes archive inventory only. The member's bytes are checked on export.
    """
    by_name = Counter(name for name in member_names if name and not name.endswith("/"))
    by_id: defaultdict[str, list[str]] = defaultdict(list)
    for name, count in by_name.items():
        basename = name.rsplit("/", 1)[-1]
        # A known ID may be followed by a literal hyphen or dot in package filenames.
        match = _NAMED_FILE_ID.match(basename)
        by_id[match["id"] if match else basename].extend([name] * count)

    report = {"represented": [], "ambiguous": [], "unmatched": []}
    for ref in dict.fromkeys(refs):
        pointer = _PROVIDER_POINTER.fullmatch(ref)
        if pointer or _FILE_ID.fullmatch(ref):
            matches = by_id.get(pointer[1] if pointer else ref, [])
            method = "provider_file_id"
        elif not _SCHEME.match(ref):
            matches = [ref] * by_name[ref]
            method = "path"
        else:
            matches = []
            method = "path"
        if len(matches) == 1:
            report["represented"].append(
                {"ref": ref, "member": matches[0], "match": method}
            )
        elif matches:
            report["ambiguous"].append({"ref": ref, "members": matches.copy()})
        else:
            report["unmatched"].append(ref)
    return report
