"""Capture exact input bytes, then index recognized ChatGPT conversations from that capture."""

import io
import json
import re
import zipfile
from collections import Counter
from contextlib import closing
from hashlib import sha256
from pathlib import Path, PurePosixPath

import ijson
import simplejson

from .attachments import attachment_coverage, coverage_member_names
from .chatgpt import normalize_conversation
from .database import BLOCK, SnapshotReader, VaultError, encode, write_transaction

CONVERSATIONS = re.compile(r"conversations(?:[-_]\d+)?\.json", re.IGNORECASE)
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
        value, ensure_ascii=True, use_decimal=True, sort_keys=True, separators=(",", ":")
    )


def store_conversation(db, account, snapshot, member, ordinal, obj, report):
    record = normalize_conversation(obj)
    if record is None:
        report_issue(report, "unindexable_conversation", member, ordinal)
        return
    digest = sha256(canonical_source(obj).encode('ascii')).hexdigest()
    version = db.execute(
        "INSERT INTO versions(account,conversation,digest,title,updated_at,current_node) VALUES(?,?,?,?,?,?) "
        "ON CONFLICT(account,conversation,digest) DO NOTHING RETURNING id",
        (
            account,
            record["id"],
            digest,
            record["title"],
            record["updated_at"],
            record["current_node"],
        ),
    ).fetchone()
    if version:
        version_id = version[0]
        mapping = obj["mapping"]
        original_nodes = mapping.values() if isinstance(mapping, dict) else mapping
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
            "SELECT id FROM versions WHERE account=? AND conversation=? AND digest=?",
            (account, record["id"], digest),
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


def index_member(db, stream, account, snapshot, member, report):
    buffered = io.BufferedReader(stream)
    if buffered.peek(3).startswith(b"\xef\xbb\xbf"):
        buffered.read(3)
    while buffered.peek(1)[:1] in (b" ", b"\t", b"\r", b"\n"):
        buffered.read(1)
    if buffered.peek(1)[:1] != b"[":
        report_issue(report, "expected_conversation_array", member)
        return False
    try:
        for index, obj in enumerate(ijson.items(buffered, "item")):
            store_conversation(db, account, snapshot, member, index, obj, report)
    except (ijson.JSONError, UnicodeError, OverflowError, RecursionError):
        report_issue(report, "incomplete_json_index", member)
        return False
    return True


def index_snapshot(db, snapshot, size, name, account, budget):
    report = {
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
    with closing(SnapshotReader(db, snapshot, size)) as reader:
        archive = zipfile.is_zipfile(reader)
        reader.seek(0)
        if not archive:
            if size > budget:
                report_issue(report, "index_byte_budget_exceeded", name)
            else:
                report["indexed_members"] = 1
                report["fully_parsed_members"] += int(
                    index_member(db, reader, account, snapshot, name, report)
                )
        else:
            with zipfile.ZipFile(reader) as bundle:
                entries = bundle.infolist()
                names = coverage_member_names(entries)
                files = [item for item in entries if not item.is_dir()]
                report["members"] = len(files)
                candidates = [
                    f
                    for f in files
                    if CONVERSATIONS.fullmatch(PurePosixPath(f.filename).name)
                    and "__MACOSX" not in PurePosixPath(f.filename).parts
                ]
                if not candidates:
                    report_issue(report, "no_chatgpt_conversation_member", name)
                seen = set()
                for item in candidates:
                    if item.filename in seen:
                        report_issue(report, "duplicate_member_name", item.filename)
                        continue
                    seen.add(item.filename)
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
                                db, part, account, snapshot, item.filename, report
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


def import_file(db, source: Path, account: str, budget=DEFAULT_INDEX_BYTES):
    account = account.strip()
    if not account or len(account) > 100 or budget < 1:
        raise VaultError(
            "Choose an account label of 1–100 characters and a positive indexing budget."
        )
    if not source.is_file():
        raise VaultError("Choose a ChatGPT export ZIP or conversations JSON file.")
    with source.open("rb") as data:
        digest = sha256()
        while chunk := data.read(BLOCK):
            digest.update(chunk)
        hex_digest = digest.hexdigest()
        with write_transaction(db):
            seen = db.execute(
                "SELECT id,report FROM snapshots WHERE account=? AND digest=?",
                (account, hex_digest),
            ).fetchone()
            if seen:
                return {
                    "snapshot": seen["id"],
                    "sha256": hex_digest,
                    "already_imported": True,
                    "report": json.loads(seen["report"]),
                }
            snapshot = db.execute(
                "INSERT INTO snapshots(account,digest,filename) VALUES(?,?,?) RETURNING id",
                (account, hex_digest, source.name),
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
            report = index_snapshot(db, snapshot, size, source.name, account, budget)
            db.execute(
                "UPDATE snapshots SET byte_size=?,report=? WHERE id=?",
                (size, encode(report), snapshot),
            )
    return {
        "snapshot": snapshot,
        "sha256": hex_digest,
        "already_imported": False,
        "report": report,
    }
