"""Capture exact input bytes, then index the explicitly selected provider's records."""

import io
import json
import re
import zipfile
from collections import Counter
from contextlib import contextmanager
from hashlib import sha256
from pathlib import Path, PurePosixPath

import ijson
import simplejson

from .attachments import attachment_coverage, coverage_member_names
from .chatgpt import normalize_conversation
from .code_transcripts import PROVIDER as CODE_PROVIDER
from .code_transcripts import index_transcript, normalize_transcript
from .database import BLOCK, SnapshotReader, VaultError, encode, write_transaction
from .markdown_source import (
    index_notes,
    normalize_markdown,
)
from .markdown_source import (
    validate_scope as validate_markdown_scope,
)
from .provider_sources import PROVIDERS, normalize_claude, normalize_gemini

CONVERSATIONS = re.compile(r"conversations(?:[-_]\d+)?\.json", re.IGNORECASE)
GEMINI_ACTIVITY = re.compile(r"my ?activity(?:[-_]\d+)?\.json", re.IGNORECASE)
GEMINI_DIRS = {
    ("takeout", "my activity", "gemini apps"),
    ("my activity", "gemini apps"),
    ("gemini apps",),
}
TAKEOUT_STRUCTURE_FILES = {
    ("archive_browser.html",),
    ("takeout", "archive_browser.html"),
}
DEFAULT_INDEX_BYTES = 4 * 1024**3


def report_issue(report, kind, member, ordinal=None):
    report["issues"][kind] += 1
    if len(report["examples"]) < 25:
        example = {"reason": kind, "member": member}
        if ordinal is not None:
            example["conversation_offset"] = ordinal
        report["examples"].append(example)


def canonical_source(value):
    return simplejson.dumps(
        value,
        ensure_ascii=True,
        use_decimal=True,
        sort_keys=True,
        separators=(",", ":"),
    )


def store_conversation(db, account, snapshot, member, ordinal, obj, report, provider):
    source = canonical_source(obj).encode("ascii")
    digest = sha256(
        source if provider == "chatgpt" else provider.encode() + b"\x00" + source
    ).hexdigest()
    if provider == "markdown":
        record = normalize_markdown(obj)
    elif provider == CODE_PROVIDER:
        record = normalize_transcript(obj)
    elif provider == "gemini":
        record = normalize_gemini(obj, digest)
        if record is None:
            report["coverage"]["gemini_unindexed_activity_records"] += 1
            return
    elif provider == "claude":
        record = normalize_claude(obj, digest)
    else:
        record = normalize_conversation(obj)
    if record is None:
        report_issue(report, "unindexable_conversation", member, ordinal)
        return
    version = db.execute(
        "INSERT INTO versions(account,provider,conversation,digest,title,updated_at,current_node) VALUES(?,?,?,?,?,?,?) "
        "ON CONFLICT(account,provider,conversation,digest) DO NOTHING RETURNING id",
        (
            account,
            provider,
            record["id"],
            digest,
            record["title"],
            record["updated_at"],
            record["current_node"],
        ),
    ).fetchone()
    if version:
        version_id = version[0]
        if provider == "chatgpt":
            mapping = obj["mapping"]
            original_nodes = mapping.values() if isinstance(mapping, dict) else mapping
        else:
            original_nodes = (node["raw"] for node in record["nodes"])
        db.executemany(
            "INSERT INTO nodes(version,node,parent,children,provider_message,speaker,created_at,body,raw,active,visible,attachments)"
            " VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
            (
                (
                    version_id,
                    n["id"],
                    n["parent"],
                    encode(n["children"]),
                    n["message_id"],
                    n["role"],
                    n["created_at"],
                    n["text"] or "",
                    canonical_source(original),
                    n["active"],
                    n["visible"],
                    encode(n["attachments"]),
                )
                for n, original in zip(record["nodes"], original_nodes, strict=True)
            ),
        )
        report["new_conversation_versions"] += 1
    else:
        version_id = db.execute(
            "SELECT id FROM versions WHERE account=? AND provider=? AND conversation=? AND digest=?",
            (account, provider, record["id"], digest),
        ).fetchone()[0]
    db.execute(
        "INSERT INTO appearances(snapshot,member,ordinal,version) VALUES(?,?,?,?)",
        (snapshot, member, ordinal, version_id),
    )
    report["conversations"] += 1
    report["nodes"] += len(record["nodes"])
    report["coverage"].update(record.get("coverage", {}))
    for warning in record["warnings"]:
        report["issues"]["conversation_warning"] += 1
        if len(report["examples"]) < 25:
            report["examples"].append(
                {"member": member, "conversation_offset": ordinal, "detail": warning}
            )


def index_member(db, stream, account, snapshot, member, report, provider):
    buffered = io.BufferedReader(stream)
    if buffered.peek(3).startswith(b"\xef\xbb\xbf"):
        buffered.read(3)
    while buffered.peek(1)[:1] in (b" ", b"\t", b"\r", b"\n"):
        buffered.read(1)
    if buffered.peek(1)[:1] != b"[":
        reason = (
            "expected_gemini_activity_array"
            if provider == "gemini"
            else "expected_conversation_array"
        )
        report_issue(report, reason, member)
        return False
    try:
        for index, obj in enumerate(ijson.items(buffered, "item")):
            store_conversation(
                db, account, snapshot, member, index, obj, report, provider
            )
    except (ijson.JSONError, UnicodeError, OverflowError, RecursionError):
        report_issue(report, "incomplete_json_index", member)
        return False
    return True


def _safe_zip_parts(entry):
    name = entry.orig_filename
    if name != entry.filename or "\\" in name:
        return ()
    parts = tuple(part.casefold() for part in name.removesuffix("/").split("/"))
    if any(part in ("", ".", "..") for part in parts):
        return ()
    return parts


def _gemini_member(entry):
    parts = _safe_zip_parts(entry)
    return (
        parts[:-1] in GEMINI_DIRS
        and not entry.is_dir()
        and GEMINI_ACTIVITY.fullmatch(parts[-1])
    )


def _gemini_scope(entry):
    parts = _safe_zip_parts(entry)
    return bool(parts) and (
        parts in TAKEOUT_STRUCTURE_FILES
        or any(parts[: len(root)] == root for root in GEMINI_DIRS)
        or (entry.is_dir() and any(root[: len(parts)] == parts for root in GEMINI_DIRS))
    )


def _has_takeout_paths(entries):
    return any(
        entry.orig_filename.replace("\\", "/").lstrip("/").split("/", 1)[0].casefold()
        in {"takeout", "my activity", "gemini apps"}
        for entry in entries
    )


def _validate_capture_scope(data, provider, name, allow_multi_product):
    suffix = PurePosixPath(name).suffix.casefold()
    if provider == CODE_PROVIDER:
        data.seek(0)
        try:
            if suffix != ".jsonl" or zipfile.is_zipfile(data):
                raise VaultError("Choose a plain Claude Code session .jsonl file.")
        finally:
            data.seek(0)
        return
    if suffix == ".jsonl":
        raise VaultError(
            "Select --provider claude-code explicitly for a Claude Code session."
        )
    if provider == "markdown":
        validate_markdown_scope(data, name)
        return
    if suffix == ".md":
        raise VaultError("Select --provider markdown explicitly for a Markdown note.")
    # Before plaintext member data is read, inspect the ZIP directory for scope.
    data.seek(0)
    try:
        if zipfile.is_zipfile(data):
            try:
                with zipfile.ZipFile(data) as archive:
                    entries = archive.infolist()
            except (zipfile.BadZipFile, ValueError, NotImplementedError) as exc:
                raise VaultError(
                    "Could not inspect the archive directory before capture."
                ) from exc
            if provider != "gemini":
                if _has_takeout_paths(entries):
                    raise VaultError(
                        "This looks like Google Takeout. Select --provider gemini for Gemini Apps activity."
                    )
                return
            if not any(_gemini_member(entry) for entry in entries):
                raise VaultError(
                    "No supported Gemini Apps activity JSON member found in this ZIP."
                )
            if not allow_multi_product and any(
                not _gemini_scope(entry) for entry in entries
            ):
                raise VaultError(
                    "This Takeout ZIP contains entries outside the Gemini Apps activity folder. "
                    "Choose a Gemini-only export, or explicitly use --allow-multi-product "
                    "to capture the entire archive while indexing only Gemini Apps activity."
                )
        elif provider == "gemini":
            if Path(name).suffix.casefold() == ".zip":
                raise VaultError("This Takeout ZIP could not be inspected.")
            data.seek(0)
            if data.read(3) != b"\xef\xbb\xbf":
                data.seek(0)
            while chunk := data.read(8192):
                prefix = chunk.lstrip(b" \r\n\t")
                if prefix:
                    if prefix.startswith(b"["):
                        return
                    break
            raise VaultError(
                "Choose a Gemini Apps activity JSON array or a Takeout ZIP containing one."
            )
    finally:
        data.seek(0)


class _CheckedReader(io.RawIOBase):
    def __init__(self, source, checkpoint):
        super().__init__()
        self.source = source
        self.checkpoint = checkpoint

    def readable(self):
        return True

    def seekable(self):
        return True

    def seek(self, offset, whence=io.SEEK_SET):
        self.checkpoint()
        return self.source.seek(offset, whence)

    def tell(self):
        return self.source.tell()

    def readinto(self, target):
        self.checkpoint()
        return self.source.readinto(target)


@contextmanager
def _snapshot_reader(db, snapshot, size, checkpoint):
    with SnapshotReader(db, snapshot, size) as source:
        if checkpoint is None:
            yield source
        else:
            with _CheckedReader(source, checkpoint) as checked:
                yield checked


def index_snapshot(
    db, snapshot, size, name, account, budget, *, provider="chatgpt", checkpoint=None
):
    report = {
        "provider": provider,
        "conversations": 0,
        "nodes": 0,
        "new_conversation_versions": 0,
        "members": 1,
        "indexed_members": 0,
        "fully_parsed_members": 0,
        "coverage": Counter(),
        "issues": Counter(),
        "examples": [],
    }
    names = []
    with _snapshot_reader(db, snapshot, size, checkpoint) as reader:
        if provider == CODE_PROVIDER:
            report["attachments"] = {"represented": 0, "ambiguous": 0, "unmatched": 0}
            report["attachment_examples"] = {key: [] for key in report["attachments"]}
            return index_transcript(
                reader,
                size,
                name,
                budget,
                report,
                lambda obj, member, ordinal: store_conversation(
                    db, account, snapshot, member, ordinal, obj, report, provider
                ),
                report_issue,
            )
        if provider == "markdown":
            return index_notes(
                reader,
                size,
                name,
                budget,
                report,
                lambda obj, member, ordinal: store_conversation(
                    db, account, snapshot, member, ordinal, obj, report, provider
                ),
                report_issue,
            )
        archive = zipfile.is_zipfile(reader)
        reader.seek(0)
        if not archive:
            if size > budget:
                report_issue(report, "index_byte_budget_exceeded", name)
            else:
                report["indexed_members"] = 1
                report["fully_parsed_members"] += int(
                    index_member(db, reader, account, snapshot, name, report, provider)
                )
        else:
            with zipfile.ZipFile(reader) as bundle:
                entries = bundle.infolist()
                names = coverage_member_names(entries)
                files = [item for item in entries if not item.is_dir()]
                report["members"] = len(files)
                if provider == "gemini":
                    candidates = [item for item in files if _gemini_member(item)]
                    report["coverage"]["gemini_unindexed_zip_members"] = len(
                        files
                    ) - len(candidates)
                else:
                    candidates = [
                        item
                        for item in files
                        if CONVERSATIONS.fullmatch(PurePosixPath(item.filename).name)
                        and "__MACOSX" not in PurePosixPath(item.filename).parts
                    ]
                if not candidates:
                    reason = (
                        "no_gemini_activity_member"
                        if provider == "gemini"
                        else f"no_{provider}_conversation_member"
                    )
                    report_issue(report, reason, name)
                candidate_counts = Counter(item.filename for item in candidates)
                regular_candidates = set(names)
                seen = set()
                for item in candidates:
                    if item.filename in seen:
                        report_issue(report, "duplicate_member_name", item.filename)
                        continue
                    seen.add(item.filename)
                    if provider != "chatgpt" and candidate_counts[item.filename] > 1:
                        report_issue(report, "duplicate_member_name", item.filename)
                        continue
                    if (
                        item.orig_filename != item.filename
                        or item.filename not in regular_candidates
                    ):
                        report_issue(
                            report, "unsupported_zip_member", item.orig_filename
                        )
                        continue
                    if item.file_size > budget:
                        report_issue(
                            report, "index_byte_budget_exceeded", item.filename
                        )
                        continue
                    budget -= item.file_size
                    try:
                        with bundle.open(item) as part:
                            report["indexed_members"] += 1
                            parsed = index_member(
                                db,
                                part,
                                account,
                                snapshot,
                                item.filename,
                                report,
                                provider,
                            )
                            report["fully_parsed_members"] += int(parsed)
                    except (
                        zipfile.BadZipFile,
                        RuntimeError,
                        NotImplementedError,
                        OSError,
                    ):
                        report_issue(report, "unreadable_zip_member", item.filename)
    refs = (
        row[0]
        for row in db.execute(
            """SELECT DISTINCT ref.value FROM appearances a JOIN nodes n ON n.version=a.version,
        json_each(n.attachments) ref WHERE a.snapshot=? AND ref.type='text'""",
            (snapshot,),
        )
    )
    attachments = attachment_coverage(refs, names)
    report["attachments"] = {k: len(items) for k, items in attachments.items()}
    report["attachment_examples"] = {k: items[:15] for k, items in attachments.items()}
    return report


def import_file(
    db,
    source: Path,
    account: str,
    budget=DEFAULT_INDEX_BYTES,
    *,
    provider="chatgpt",
    allow_multi_product=False,
):
    if not source.is_file():
        raise VaultError(
            "Choose an export, Markdown note, or Claude Code session file."
        )
    with source.open("rb") as data:
        return import_seekable(
            db,
            data,
            source.name,
            account,
            budget,
            provider=provider,
            allow_multi_product=allow_multi_product,
        )


def import_seekable(
    db,
    data,
    filename,
    account,
    budget=DEFAULT_INDEX_BYTES,
    *,
    provider="chatgpt",
    allow_multi_product=False,
    checkpoint=None,
    before_commit=None,
):
    """Capture an already-open seekable byte source without resolving a pathname."""
    account = account.strip()
    if not account or len(account) > 100 or budget < 1:
        raise VaultError(
            "Choose an account label of 1–100 characters and a positive indexing budget."
        )
    if provider not in PROVIDERS:
        raise VaultError("Choose a supported source provider.")
    if allow_multi_product and provider != "gemini":
        raise VaultError("--allow-multi-product applies to Gemini Takeout ZIPs.")
    if checkpoint:
        data = _CheckedReader(data, checkpoint)
    _validate_capture_scope(data, provider, filename, allow_multi_product)
    digest = sha256()
    while chunk := data.read(BLOCK):
        digest.update(chunk)
    hex_digest = digest.hexdigest()
    with write_transaction(db):
        standalone_note = (
            provider == "markdown"
            and PurePosixPath(filename).suffix.casefold() == ".md"
        )
        seen = db.execute(
            "SELECT id,report FROM snapshots WHERE account=? AND provider=? AND digest=?"
            + (" AND filename=?" if standalone_note else ""),
            (account, provider, hex_digest, filename)
            if standalone_note
            else (account, provider, hex_digest),
        ).fetchone()
        if seen:
            if before_commit:
                before_commit()
            return {
                "snapshot": seen["id"],
                "provider": provider,
                "sha256": hex_digest,
                "already_imported": True,
                "report": json.loads(seen["report"]),
            }
        snapshot = db.execute(
            "INSERT INTO snapshots(account,provider,digest,filename) VALUES(?,?,?,?) RETURNING id",
            (account, provider, hex_digest, filename),
        ).fetchone()[0]
        data.seek(0)
        captured, size, ordinal = sha256(), 0, 0
        while chunk := data.read(BLOCK):
            db.execute(
                "INSERT INTO source_blocks VALUES(?,?,?)",
                (snapshot, ordinal, chunk),
            )
            captured.update(chunk)
            size += len(chunk)
            ordinal += 1
        if captured.digest() != digest.digest():
            raise VaultError(
                "Input changed while reading. Retry with a stable export file."
            )
        # Apply provider policy to the exact bytes that will be committed.
        with _snapshot_reader(db, snapshot, size, checkpoint) as reader:
            _validate_capture_scope(reader, provider, filename, allow_multi_product)
        report = index_snapshot(
            db,
            snapshot,
            size,
            filename,
            account,
            budget,
            provider=provider,
            checkpoint=checkpoint,
        )
        db.execute(
            "UPDATE snapshots SET byte_size=?,report=? WHERE id=?",
            (size, encode(report), snapshot),
        )
        if before_commit:
            before_commit()
    return {
        "snapshot": snapshot,
        "provider": provider,
        "sha256": hex_digest,
        "already_imported": False,
        "report": report,
    }
