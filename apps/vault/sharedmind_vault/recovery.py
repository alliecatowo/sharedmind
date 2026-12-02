"""Read-only Vault integrity checks and independently keyed local backups."""

import json
import os
import re
import tempfile
import time
from collections import Counter
from hashlib import sha256
from pathlib import Path
from urllib.parse import unquote

from sqlcipher3 import dbapi2 as sql

from .compiler import OWNER_EXCERPT_VERSION, RULES_VERSION
from .database import BLOCK, VaultError, encode, open_vault
from .query import evidence_ref

_DIGEST = re.compile(r"[0-9a-f]{64}")
_MODEL_EXCERPT = "apple-excerpt-v1"
_BATCH_PREFIX = _MODEL_EXCERPT + "/batch/"
_BATCH_CURSOR = re.compile(r"[0-9]{20}")
_REQUIRED_SCHEMA = {
    "table": (
        "snapshots",
        "source_blocks",
        "versions",
        "appearances",
        "nodes",
        "body_index",
        "body_index_docsize",
        "compilations",
        "proposals",
    ),
    "index": ("appearances_by_version", "proposals_for_review"),
    "view": ("latest_versions",),
    "trigger": ("index_node", "unindex_node"),
}
_BANK_SCHEMA = {
    "table": (
        "memory_banks",
        "memory_bank_entries",
        "memory_bank_review_required",
    ),
    "index": ("memory_bank_entries_by_candidate",),
    "view": ("stale_memory_bank_candidates", "current_memory_bank_entries"),
    "trigger": (
        "memory_bank_remove_on_review_change",
        "memory_bank_confirm_current_review",
        "memory_bank_prune_after_snapshot_index",
        "memory_bank_prune_after_snapshot_forget",
    ),
}
_PASS_SCHEMA = {
    "table": ("compiler_passes", "compiler_pass_turns"),
    "index": (
        "compiler_passes_by_account",
        "compiler_one_active_pass",
        "compiler_pass_turns_by_node",
        "compiler_proposals_by_turn",
    ),
    "trigger": ("compiler_pass_forget_account",),
}
_LEDGER_CHECKS = {
    "appearance_owner": """SELECT COUNT(*) FROM appearances a
        JOIN snapshots s ON s.id=a.snapshot JOIN versions v ON v.id=a.version
        WHERE s.account!=v.account OR a.ordinal<0""",
    "unreferenced_version": """SELECT COUNT(*) FROM versions v WHERE NOT EXISTS
        (SELECT 1 FROM appearances a WHERE a.version=v.id)""",
    "version_digest_metadata": """SELECT COUNT(*) FROM versions
        WHERE length(digest)!=64 OR digest GLOB '*[^0-9a-f]*'""",
    # FTS stores a document size for each nonempty inserted body, even for punctuation only.
    "fts_document_ledger": """SELECT
        (SELECT COUNT(*) FROM nodes n WHERE n.body!='' AND NOT EXISTS
            (SELECT 1 FROM body_index_docsize d WHERE d.id=n.id)) +
        (SELECT COUNT(*) FROM body_index_docsize d WHERE NOT EXISTS
            (SELECT 1 FROM nodes n WHERE n.id=d.id AND n.body!=''))""",
}
_REVIEW_CHECKS = {
    "review_revision_gap": """SELECT COUNT(*) FROM
        (SELECT candidate FROM review_history GROUP BY candidate HAVING COUNT(*)!=MAX(revision))""",
    "review_head_mismatch": """SELECT COUNT(*) FROM proposals p LEFT JOIN review_history h
        ON h.candidate=p.id AND h.revision=(SELECT MAX(r.revision) FROM review_history r WHERE r.candidate=p.id)
        WHERE CASE WHEN h.candidate IS NULL THEN p.review!='pending' OR p.reviewed_at IS NOT NULL
        ELSE p.review!=h.decision OR p.edited_title IS NOT h.title OR p.reviewed_at IS NULL OR
             h.wording IS NOT CASE WHEN p.review='kept' THEN COALESCE(p.edited_text,p.quote) END END""",
    "carry_forward_receipt": """SELECT COUNT(*) FROM review_history h
        JOIN proposals c ON c.id=h.candidate JOIN versions v ON v.id=c.version
        LEFT JOIN proposals p ON p.id=h.related LEFT JOIN versions prior ON prior.id=p.version
        WHERE h.event='carry_forward' AND (h.revision!=1 OR h.decision!='kept' OR (
            h.related IS NOT NULL AND (prior.id IS NULL OR prior.id=v.id OR prior.account!=v.account
                OR prior.provider!=v.provider OR prior.conversation!=v.conversation OR p.quote!=c.quote
                OR CASE WHEN json_valid(p.source) AND json_valid(c.source) THEN
                    json_extract(p.source,'$.message_id') IS NOT json_extract(c.source,'$.message_id')
                    OR json_extract(p.source,'$.start') IS NOT json_extract(c.source,'$.start')
                    OR json_extract(p.source,'$.end') IS NOT json_extract(c.source,'$.end')
                    OR json_extract(p.source,'$.message_sha256') IS NOT json_extract(c.source,'$.message_sha256')
                    ELSE 1 END)))""",
}


def _verify_originals(db, deep, counts, issues):
    data_column = (
        ", CASE WHEN length(data)<=? AND typeof(data)='blob' THEN data END AS data"
        if deep
        else ""
    )
    query = (
        "SELECT ordinal,length(data) AS size,typeof(data) AS storage"
        + data_column
        + " FROM source_blocks WHERE snapshot=? ORDER BY ordinal"
    )
    for snapshot in db.execute("SELECT id,byte_size,digest FROM snapshots ORDER BY id"):
        counts["original_files"] += 1
        size = snapshot["byte_size"]
        valid_size = type(size) is int and size >= 0
        if valid_size:
            counts["original_bytes"] += size
        valid_digest = isinstance(snapshot["digest"], str) and _DIGEST.fullmatch(
            snapshot["digest"]
        )
        if not valid_digest:
            issues["original_digest_metadata"] += 1
        position = 0
        layout_ok = valid_size
        digest = sha256() if deep else None
        args = (BLOCK, snapshot["id"]) if deep else (snapshot["id"],)
        for ordinal, block in enumerate(db.execute(query, args)):
            counts["source_blocks"] += 1
            if (
                not valid_size
                or block["ordinal"] != ordinal
                or block["storage"] != "blob"
                or not 0 < block["size"] == min(BLOCK, size - position)
            ):
                layout_ok = False
            position += block["size"]
            if deep and block["data"] is not None:
                counts["original_bytes_hashed"] += block["size"]
                digest.update(block["data"])
        if not layout_ok or position != size:
            issues["original_byte_layout"] += 1
        elif deep and valid_digest and digest.hexdigest() != snapshot["digest"]:
            issues["original_sha256"] += 1


def _hash_text(value):
    # Match the compiler's encoding even for source text with malformed Unicode.
    return sha256(value.encode("utf-8", errors="surrogatepass")).hexdigest()


def _json_object(value):
    try:
        obj = json.loads(value)
    except (ValueError, TypeError, RecursionError):
        return {}
    return obj if isinstance(obj, dict) else {}


def _source_matches(db, row, candidate):
    try:
        source = candidate["source"]
        node = source["message_id"]
        start, end = source["start"], source["end"]
        if not isinstance(node, str) or type(start) is not int or type(end) is not int:
            return False
        turn = db.execute(
            "SELECT body,speaker FROM nodes WHERE version=? AND node=?",
            (row["version"], node),
        ).fetchone()
        if turn is None:
            return False
        body = turn["body"]
        quote = body[start:end]
        return (
            0 <= start < end <= len(body)
            and quote == candidate["quote"]
            and source["ref"] == evidence_ref(row["account"], row["digest"], node)
            and source["message_sha256"] == _hash_text(body)
            and source["quote_sha256"] == _hash_text(quote)
            and _source_context_matches(row, source, turn["speaker"])
        )
    except (TypeError, KeyError, ValueError, OverflowError):
        return False


def _source_context_matches(row, source, speaker):
    conversation = f"{row['account']}/{row['digest']}"
    if row["rules"] == RULES_VERSION:
        return source.get("conversation_id") == conversation
    if row["rules"] == _MODEL_EXCERPT:
        return source.get("role") == speaker == "user"
    if row["rules"] == OWNER_EXCERPT_VERSION:
        return "role" in source and source["role"] == speaker
    return (
        source.get("role", speaker) == speaker
        and source.get("conversation_id", conversation) == conversation
    )


def _verify_evidence(db, counts, issues):
    for (
        row
    ) in db.execute("""SELECT p.version,p.rules,p.quote,p.source,v.account,v.digest
        FROM proposals p JOIN versions v ON v.id=p.version"""):
        counts["proposal_spans"] += 1
        if not _source_matches(
            db, row, {"quote": row["quote"], "source": _json_object(row["source"])}
        ):
            issues["proposal_source_span"] += 1

    for row in db.execute(
        """SELECT c.version,c.rules,v.account,v.digest,j.type,j.value
        FROM compilations c JOIN versions v ON v.id=c.version,
            json_each(CASE WHEN json_valid(c.outcome) THEN c.outcome END,'$.candidates') j
        WHERE c.rules=?""",
        (RULES_VERSION,),
    ):
        counts["compiled_spans"] += 1
        candidate = _json_object(row["value"]) if row["type"] == "object" else {}
        if not _source_matches(db, row, candidate):
            issues["compiled_source_span"] += 1
            continue
        candidate_id = candidate.get("id")
        proposal = (
            db.execute(
                "SELECT kind,quote,source FROM proposals WHERE id=? AND version=? AND rules=?",
                (candidate_id, row["version"], row["rules"]),
            ).fetchone()
            if isinstance(candidate_id, str)
            else None
        )
        if (
            proposal is None
            or candidate.get("kind") != proposal["kind"]
            or candidate["quote"] != proposal["quote"]
            or candidate["source"] != _json_object(proposal["source"])
        ):
            issues["compiled_proposal_ledger"] += 1

    for row in db.execute(
        """SELECT c.version,v.account,v.digest,j.type,j.value
        FROM compilations c JOIN versions v ON v.id=c.version,
            json_each(CASE WHEN json_valid(c.outcome) THEN c.outcome END,'$.coverage') j
        WHERE c.rules=?""",
        (RULES_VERSION,),
    ):
        counts["compiled_turns"] += 1
        if row["type"] != "object":
            issues["compiled_turn_sha256"] += 1
            continue
        item = _json_object(row["value"])
        node = item.get("message_id")
        turn = (
            db.execute(
                "SELECT body FROM nodes WHERE version=? AND node=?",
                (row["version"], node),
            ).fetchone()
            if isinstance(node, str)
            else None
        )
        if (
            turn is None
            or item.get("conversation_id") != f"{row['account']}/{row['digest']}"
            or item.get("message_sha256") != _hash_text(turn["body"])
        ):
            issues["compiled_turn_sha256"] += 1


def _suggestion_turn_id(db, version, report, item):
    ref = item.get("ref")
    if not isinstance(ref, str):
        return None
    node = unquote(ref.rsplit("/", 1)[-1])
    if ref != evidence_ref(report["account"], report["digest"], node):
        return None
    turn = db.execute(
        "SELECT id FROM nodes WHERE version=? AND node=?", (version, node)
    ).fetchone()
    if turn is None:
        return None
    candidate = item.get("candidate")
    if candidate is not None:
        if not isinstance(candidate, str) or item.get("reason") not in (
            "proposed",
            "already_proposed",
        ):
            return None
        proposal = db.execute(
            "SELECT rules,source FROM proposals WHERE version=? AND id=?",
            (version, candidate),
        ).fetchone()
        if proposal is None or _json_object(proposal["source"]).get("ref") != ref:
            return None
        if item["reason"] == "proposed" and proposal["rules"] != _MODEL_EXCERPT:
            return None
    elif item.get("reason") in ("proposed", "already_proposed"):
        return None
    return turn["id"]


def _verify_suggestions(db, counts, issues, has_passes):
    from .suggestions import _EMPTY_PROGRESS

    issues["suggestion_batch_without_progress"] = db.execute(
        """SELECT COUNT(*) FROM compilations batch
        WHERE batch.rules GLOB ? AND NOT EXISTS (SELECT 1 FROM compilations progress
            WHERE progress.version=batch.version AND progress.rules=?)""",
        (_BATCH_PREFIX + "*", _MODEL_EXCERPT),
    ).fetchone()[0]
    for report in db.execute(
        """SELECT c.version,c.outcome,v.account,v.digest
        FROM compilations c JOIN versions v ON v.id=c.version WHERE c.rules=?""",
        (_MODEL_EXCERPT,),
    ):
        version = report["version"]
        progress = _json_object(report["outcome"])
        if (
            has_passes
            and progress == _EMPTY_PROGRESS
            and db.execute(
                """SELECT 1 FROM proposals p JOIN compiler_pass_turns t
               ON t.candidate=p.id WHERE p.version=? AND p.rules=? AND t.reason='proposed'
               AND NOT EXISTS(SELECT 1 FROM compilations c WHERE c.version=p.version AND c.rules GLOB ?)""",
                (version, _MODEL_EXCERPT, _BATCH_PREFIX + "*"),
            ).fetchone()
        ):
            continue
        expected = progress.get("counts")
        after = progress.get("after")
        if (
            not isinstance(expected, dict)
            or not expected
            or any(type(value) is not int or value <= 0 for value in expected.values())
            or type(after) is not int
            or not 0 < after <= 2**63 - 1
            or type(progress.get("complete")) is not bool
        ):
            issues["suggestion_progress"] += 1
            continue
        tally = Counter()
        previous = 0
        for batch in db.execute(
            """SELECT rules,outcome FROM compilations
            WHERE version=? AND rules GLOB ? ORDER BY rules""",
            (version, _BATCH_PREFIX + "*"),
        ):
            counts["suggestion_batches"] += 1
            suffix = batch["rules"].removeprefix(_BATCH_PREFIX)
            turns = _json_object(batch["outcome"]).get("turns")
            if (
                not _BATCH_CURSOR.fullmatch(suffix)
                or not isinstance(turns, list)
                or not 1 <= len(turns) <= 30
            ):
                issues["suggestion_batch"] += 1
                continue
            for item in turns:
                counts["suggestion_turns"] += 1
                reason = item.get("reason") if isinstance(item, dict) else None
                node_id = (
                    _suggestion_turn_id(db, version, report, item)
                    if isinstance(reason, str)
                    else None
                )
                if (
                    not isinstance(reason, str)
                    or reason not in expected
                    or node_id is None
                    or previous >= node_id
                ):
                    issues["suggestion_turn_ref"] += 1
                    continue
                tally[reason] += 1
                previous = node_id
            if previous != int(suffix):
                issues["suggestion_batch"] += 1
        visited, total = db.execute(
            "SELECT COUNT(*) FILTER(WHERE id<=?), COUNT(*) FROM nodes WHERE version=?",
            (after, version),
        ).fetchone()
        if (
            previous != after
            or tally != expected
            or tally.total() != visited
            or progress["complete"] != (visited == total)
        ):
            issues["suggestion_progress"] += 1


def _verify_banks(db, deep, counts, issues):
    counts["memory_banks"] = db.execute("SELECT COUNT(*) FROM memory_banks").fetchone()[
        0
    ]
    counts["memory_bank_entries"] = db.execute(
        "SELECT COUNT(*) FROM memory_bank_entries"
    ).fetchone()[0]
    issues["inactive_bank_entry"] = (
        db.execute("""SELECT COUNT(*) FROM memory_bank_entries e
        WHERE NOT EXISTS (SELECT 1 FROM current_memory_bank_entries c
            WHERE c.bank=e.bank AND c.candidate=e.candidate)""").fetchone()[0]
    )
    issues["bank_source_metadata"] = (
        db.execute("""SELECT COUNT(*) FROM memory_bank_entries WHERE
        CASE WHEN json_valid(source) THEN json_type(source)!='object' ELSE 1 END""").fetchone()[
            0
        ]
    )
    if not deep:
        return
    for row in db.execute("""SELECT e.title,e.text,e.wording_sha256,e.source,p.source AS proposal_source
        FROM memory_bank_entries e JOIN proposals p ON p.id=e.candidate"""):
        counts["bank_entries_hashed"] += 1
        source = _json_object(row["source"])
        proposal = _json_object(row["proposal_source"])
        fields = ("ref", "start", "end", "message_sha256", "quote_sha256")
        if row["wording_sha256"] != _hash_text(
            encode([row["title"], row["text"]])
        ) or any(
            key not in source or source[key] != proposal.get(key) for key in fields
        ):
            issues["bank_entry_sha256"] += 1


def _verify_ledger(db, deep, counts, issues, version, has_banks):
    for code, query in _LEDGER_CHECKS.items():
        issues[code] = db.execute(query).fetchone()[0]
    if version >= 2:
        issues["appearance_provider"] = db.execute("""SELECT COUNT(*) FROM appearances a
            JOIN snapshots s ON s.id=a.snapshot JOIN versions v ON v.id=a.version
            WHERE s.provider!=v.provider""").fetchone()[0]
    if version >= 3:
        for code, query in _REVIEW_CHECKS.items():
            issues[code] = db.execute(query).fetchone()[0]
        counts["review_history"] = db.execute(
            "SELECT COUNT(*) FROM review_history"
        ).fetchone()[0]
    for table in (
        "versions",
        "appearances",
        "nodes",
        "compilations",
        "proposals",
    ):
        counts[table] = db.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0]
    for code, table, column in (
        ("snapshot_report", "snapshots", "report"),
        ("proposal_source_metadata", "proposals", "source"),
    ):
        issues[code] = db.execute(f"""SELECT COUNT(*) FROM {table} WHERE
            CASE WHEN json_valid({column}) THEN json_type({column})!='object' ELSE 1 END""").fetchone()[0]
    issues["compilation_metadata"] = db.execute(
        """SELECT COUNT(*) FROM compilations WHERE
        CASE WHEN NOT json_valid(outcome) THEN 1
             WHEN json_type(outcome)!='object' THEN 1
             WHEN rules=? THEN json_extract(outcome,'$.method') IS NOT 'owner_selection'
             WHEN rules=? THEN json_extract(outcome,'$.rules_version') IS NOT rules
                OR json_type(outcome,'$.coverage') IS NOT 'array'
                OR json_type(outcome,'$.candidates') IS NOT 'array'
                OR json_array_length(outcome,'$.coverage') IS NOT json_extract(outcome,'$.counts.messages')
                OR json_array_length(outcome,'$.candidates') IS NOT json_extract(outcome,'$.counts.candidates')
             ELSE 0 END""",
        (OWNER_EXCERPT_VERSION, RULES_VERSION),
    ).fetchone()[0]
    _verify_originals(db, deep, counts, issues)
    if version >= 5:
        _verify_compiler_passes(db, counts, issues, deep)
    if deep:
        _verify_evidence(db, counts, issues)
        _verify_suggestions(db, counts, issues, version >= 5)
    if has_banks:
        _verify_banks(db, deep, counts, issues)


def _verify_compiler_passes(db, counts, issues, deep):
    counts["compiler_passes"] = db.execute(
        "SELECT COUNT(*) FROM compiler_passes"
    ).fetchone()[0]
    counts["compiler_pass_turns"] = db.execute(
        "SELECT COUNT(*) FROM compiler_pass_turns WHERE reason IS NOT NULL"
    ).fetchone()[0]
    issues["compiler_pass_progress"] = db.execute(
        """SELECT COUNT(*) FROM (SELECT r.id FROM compiler_passes r LEFT JOIN compiler_pass_turns t ON t.pass=r.id
        GROUP BY r.id HAVING COUNT(t.position)!=r.planned OR MIN(t.position) IS NOT 0
          OR MAX(t.position) IS NOT r.planned-1 OR r.conversations>r.planned
          OR SUM(t.reason IS NULL)!=0 AND r.state='complete'
          OR SUM(t.reason IS NULL)=0 AND r.state='ready'
          OR MAX(CASE WHEN t.reason IS NOT NULL THEN t.position ELSE -1 END)
             > MIN(CASE WHEN t.reason IS NULL THEN t.position ELSE r.planned END)
          OR r.method!=? OR length(r.plan_sha256)!=64 OR r.plan_sha256 GLOB '*[^0-9a-f]*'
          OR (r.last_issue IS NOT NULL AND (r.last_issue!='model_unavailable' OR r.failures=0))
          OR NOT EXISTS(SELECT 1 FROM snapshots WHERE account=r.account))""",
        (_MODEL_EXCERPT,),
    ).fetchone()[0]
    issues["compiler_pass_evidence"] = db.execute(
        """SELECT COUNT(*) FROM compiler_pass_turns t JOIN compiler_passes r ON r.id=t.pass
        LEFT JOIN nodes n ON n.id=t.node LEFT JOIN versions v ON v.id=n.version
        LEFT JOIN proposals p ON p.id=t.candidate
        WHERE (n.id IS NOT NULL AND (v.account IS NOT r.account OR n.speaker IS NOT 'user'
              OR n.active!=1 OR n.visible!=1 OR v.provider IN ('markdown','claude-code')))
           OR (t.reason IS NULL) != (t.macos IS NULL)
           OR (t.candidate IS NOT NULL AND (t.reason IS NOT 'proposed' OR n.id IS NULL
              OR p.version IS NOT n.version OR p.rules IS NOT r.method
              OR CASE WHEN json_valid(p.source) THEN json_extract(p.source,'$.message_id') IS NOT n.node ELSE 1 END))
           OR (t.reason='proposed' AND n.id IS NOT NULL AND t.candidate IS NULL)"""
    ).fetchone()[0]
    if deep:
        counts["compiler_pass_proposal_refs"] = db.execute(
            "SELECT COUNT(*) FROM compiler_pass_turns WHERE candidate IS NOT NULL"
        ).fetchone()[0]


def _snapshot_identity_index(db, version):
    expected = (
        ("account", "digest") if version == 1 else ("account", "provider", "digest")
    )
    if version >= 4:
        expected += ("filename",)
    indexes = db.execute(
        "SELECT name FROM pragma_index_list('snapshots') WHERE [unique]=1 AND partial=0"
    )
    return any(
        tuple(
            row[0]
            for row in db.execute(
                "SELECT name FROM pragma_index_info(?) ORDER BY seqno", (index[0],)
            )
        )
        == expected
        for index in indexes
    )


def verify_vault(db, *, deep=False):
    """Check one stable read transaction and return only counts and fixed issue names."""
    counts = Counter(original_files=0, original_bytes=0, source_blocks=0)
    if deep:
        counts.update(
            {
                "original_bytes_hashed": 0,
                "proposal_spans": 0,
                "compiled_spans": 0,
                "compiled_turns": 0,
                "bank_entries_hashed": 0,
                "suggestion_batches": 0,
                "suggestion_turns": 0,
            }
        )
    issues = Counter()
    version = None
    db.execute("BEGIN")
    try:
        # The first schema read also establishes the SQLite snapshot before checking the envelope.
        schema = {
            (row["type"], row["name"])
            for row in db.execute("SELECT type,name FROM sqlite_schema")
        }
        version = db.execute("PRAGMA user_version").fetchone()[0]
        required = {
            (kind, name) for kind, names in _REQUIRED_SCHEMA.items() for name in names
        }
        bank_schema = {
            (kind, name) for kind, names in _BANK_SCHEMA.items() for name in names
        }
        # v1 existed both before and after the optional bank tables shipped.
        has_banks = version >= 2 or bool(bank_schema & schema)
        if has_banks:
            required.update(bank_schema)
        if version >= 3:
            required.add(("table", "review_history"))
        if version >= 5:
            required.update(
                (kind, name) for kind, names in _PASS_SCHEMA.items() for name in names
            )
        issues["required_schema"] = len(required - schema)
        hmac = db.execute("PRAGMA cipher_use_hmac").fetchone()
        if hmac is None or hmac[0] != "1":
            issues["cipher_hmac_unavailable"] += 1
        else:
            issues["cipher_page_integrity"] = sum(
                1 for _ in db.execute("PRAGMA cipher_integrity_check")
            )
        issues["sqlite_integrity"] = sum(
            row[0] != "ok" for row in db.execute("PRAGMA integrity_check")
        )
        issues["foreign_keys"] = sum(1 for _ in db.execute("PRAGMA foreign_key_check"))
        if not issues["required_schema"]:
            issues["snapshot_identity_index"] = int(
                not _snapshot_identity_index(db, version)
            )
            _verify_ledger(db, deep, counts, issues, version, has_banks)
    except (sql.Error, ValueError, TypeError, OverflowError):
        # Error text can contain schema fragments. Keep it out of the report.
        issues["verification_read_error"] += 1
    finally:
        db.rollback()
    return {
        "ok": not any(issues.values()),
        "deep": deep,
        "schema_version": version,
        "counts": dict(counts),
        "issues": dict(+issues),
    }


def _copy_pages(source, destination, *, stall_timeout=15):
    best_remaining = None
    last_progress = time.monotonic()

    def progress(status, remaining, _total):
        nonlocal best_remaining, last_progress
        now = time.monotonic()
        if status == sql.SQLITE_OK and (
            best_remaining is None or remaining < best_remaining
        ):
            best_remaining = remaining
            last_progress = now
        elif status != sql.SQLITE_DONE and now - last_progress >= stall_timeout:
            raise VaultError(
                "The Vault stayed busy during backup. Try again when writes have settled."
            )

    source.backup(destination, pages=256, progress=progress, sleep=0.05)


def backup_vault(source, output: Path, passphrase: str):
    """Copy the live source into a verified encrypted file, then publish with no replacement."""
    output = output.expanduser()
    if os.path.lexists(output):
        raise VaultError("Choose a new backup destination.")
    try:
        with tempfile.TemporaryDirectory(
            dir=output.parent, prefix=".sharedmind-backup-"
        ) as workspace:
            temporary = Path(workspace) / "backup.smvault"
            with open_vault(temporary, passphrase, create=True) as destination:
                _copy_pages(source, destination)
                # Copying a WAL database preserves the header mode. Publish one complete file.
                if (
                    destination.execute("PRAGMA journal_mode=DELETE").fetchone()[0]
                    != "delete"
                ):
                    raise VaultError(
                        "Could not make the encrypted backup self-contained."
                    )
            with open_vault(
                temporary, passphrase, readonly=True, allow_legacy=True
            ) as copied:
                report = verify_vault(copied, deep=True)
            if not report["ok"]:
                checks = ", ".join(sorted(report["issues"]))
                raise VaultError(
                    f"Backup failed verification ({checks}). No backup was published."
                )
            with temporary.open("rb") as verified_file:
                os.fsync(verified_file.fileno())
            os.link(temporary, output)
        return report
    except FileExistsError as exc:
        raise VaultError("Choose a new backup destination.") from exc
    except (OSError, sql.Error) as exc:
        raise VaultError("Could not write a complete encrypted backup.") from exc
