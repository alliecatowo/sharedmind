"""Versioned local compilation and explicit, source-linked owner review."""

import json
from collections import Counter
from datetime import UTC, date, datetime
from hashlib import sha256
from pathlib import Path

from .code_transcripts import PROVIDER as CODE_PROVIDER
from .compiler import (
    OWNER_EXCERPT_VERSION,
    REVIEW_RULES,
    RULES_VERSION,
    CompileMessage,
    compile_messages,
)
from .database import VaultError, encode, new_output, write_transaction
from .query import conversation_nodes, evidence_ref, read_evidence


def compile_version(db, account, version):
    data = conversation_nodes(db, account, version)
    messages = (
        CompileMessage(
            conversation_id=f"{account}/{data['digest']}",
            message_id=r["node"],
            role=r["role"] or "unknown",
            text=r["text"],
            active_branch=bool(r["active"]),
            visible=bool(r["visible"]),
            sequence=i,
            archive_only=data["provider"] == CODE_PROVIDER,
        )
        for i, r in enumerate(data["nodes"])
    )
    outcome = compile_messages(messages).to_dict()
    for candidate in outcome["candidates"]:
        source = candidate["source"]
        source["ref"] = evidence_ref(account, data["digest"], source["message_id"])
    return outcome


def compile_and_store(db, account, version):
    # Versions contain immutable source nodes; the FK detects a concurrent forget.
    outcome = compile_version(db, account, version)
    rules = outcome["rules_version"]
    with write_transaction(db):
        db.execute(
            """
            INSERT INTO compilations(version,rules,outcome) VALUES(?,?,?)
            ON CONFLICT(version,rules) DO UPDATE SET outcome=excluded.outcome,compiled_at=CURRENT_TIMESTAMP
        """,
            (version, rules, encode(outcome)),
        )
        db.executemany(
            """
            INSERT INTO proposals(id,version,rules,kind,quote,source) VALUES(?,?,?,?,?,?)
            ON CONFLICT(id) DO NOTHING
        """,
            (
                (p["id"], version, rules, p["kind"], p["quote"], encode(p["source"]))
                for p in outcome["candidates"]
            ),
        )
    return outcome


def candidate_evidence(db, account, candidate_id):
    row = db.execute(
        "SELECT p.kind,p.quote,p.source,p.review,p.rules FROM proposals p JOIN versions v ON v.id=p.version "
        "WHERE p.id=? AND v.account=?",
        (candidate_id, account),
    ).fetchone()
    if row is None:
        raise VaultError("Candidate not found in this account.")
    source = json.loads(row["source"])
    evidence = read_evidence(db, source["ref"])
    message = evidence["body"]
    excerpt = message[source["start"] : source["end"]]
    if (
        excerpt != row["quote"]
        or sha256(excerpt.encode()).hexdigest() != source["quote_sha256"]
        or sha256(message.encode()).hexdigest() != source["message_sha256"]
    ):
        raise VaultError("The stored quote no longer matches its source fingerprint.")
    return {
        "id": candidate_id,
        "kind": row["kind"],
        "quote": excerpt,
        "review": row["review"],
        "rules": row["rules"],
        "source": source,
        "evidence": evidence,
        "verified": True,
    }


def compile_account(db, account, force=False):
    rows = db.execute(
        """
        SELECT l.version, c.outcome FROM latest_versions l LEFT JOIN compilations c
        ON c.version=l.version AND c.rules=? WHERE l.account=? ORDER BY l.version
    """,
        (RULES_VERSION, account),
    )
    counts = Counter()
    reasons = Counter()
    for row in rows:
        if row["outcome"] and not force:
            outcome = json.loads(row["outcome"])
            counts["previously_compiled"] += 1
        else:
            outcome = compile_and_store(db, account, row["version"])
            counts["compiled_now"] += 1
        counts["conversation_versions"] += 1
        for key in ("messages", "candidates", "reconciliations"):
            counts[key] += outcome["counts"][key]
        reasons.update(outcome["counts"]["by_reason"])
    return {
        "rules_version": RULES_VERSION,
        "counts": dict(counts),
        "coverage": dict(reasons),
    }


def get_candidate(db, account, candidate_id):
    row = db.execute(
        """
        SELECT p.id,p.kind,p.quote,p.source,p.review,p.rules,p.edited_title,p.edited_text,
            v.title AS conversation_title,n.speaker AS role,
            EXISTS(SELECT 1 FROM latest_versions l WHERE l.version=v.id) AS current,
            COALESCE((SELECT MAX(revision) FROM review_history WHERE candidate=p.id),0) AS revision
        FROM proposals p JOIN versions v ON p.version=v.id
        JOIN nodes n ON n.version=v.id AND n.node=json_extract(p.source,'$.message_id')
        WHERE p.id=? AND v.account=?
    """,
        (candidate_id, account),
    ).fetchone()
    if row is None:
        raise VaultError("Candidate not found in this account.")
    return {
        **dict(row),
        "current": bool(row["current"]),
        "source": json.loads(row["source"]),
    }


def candidates(db, account, status="pending", limit=30, offset=0):
    if (
        status not in ("pending", "kept", "dismissed")
        or not 1 <= limit <= 200
        or offset < 0
    ):
        raise VaultError(
            "Choose a valid review state, limit from 1 to 200 and nonnegative offset."
        )
    result = db.execute(
        """
        SELECT p.id,p.kind,p.quote,p.source,p.review,p.edited_title,p.edited_text,p.rules,v.title AS conversation_title,
               COALESCE((SELECT MAX(revision) FROM review_history WHERE candidate=p.id),0) AS revision
        FROM proposals p JOIN latest_versions l ON l.version=p.version JOIN versions v ON v.id=p.version
        WHERE l.account=? AND p.rules IN (?,?,?) AND p.review=? ORDER BY p.version,p.rowid LIMIT ? OFFSET ?
    """,
        (account, *REVIEW_RULES, status, limit, offset),
    )
    return [{**dict(r), "source": json.loads(r["source"])} for r in result]


def select_excerpt(db, account, ref, start, end, *, quote_sha256=None):
    """Create a pending owner-selected excerpt using offsets into the original turn."""
    if type(start) is not int or type(end) is not int or not 0 < end - start <= 4000:
        raise VaultError("Select 1–4,000 Unicode characters from one source turn.")
    with write_transaction(db):
        evidence = read_evidence(db, ref, account_scope=account)
        if evidence["provider"] == CODE_PROVIDER:
            raise VaultError(
                "Claude Code session transcripts are available for source browsing only."
            )
        current = db.execute(
            "SELECT 1 FROM latest_versions WHERE version=? AND account=?",
            (evidence["version"], account),
        ).fetchone()
        if (
            not current
            or not evidence["visible"]
            or not evidence["active"]
            or evidence["speaker"] not in ("user", "assistant", "activity", "note")
        ):
            raise VaultError(
                "Choose a visible turn in a current conversation's active branch."
            )
        body = evidence["body"]
        if start < 0 or end > len(body):
            raise VaultError("The selection lies outside this source turn.")
        quote = body[start:end]
        if not quote.strip():
            raise VaultError("Select a passage containing text.")
        fingerprint = sha256(quote.encode()).hexdigest()
        if quote_sha256 is not None and fingerprint != quote_sha256:
            raise VaultError(
                "The selected wording differs from the source. Reload the turn."
            )
        source = {
            "ref": ref,
            "message_id": evidence["node"],
            "role": evidence["speaker"],
            "start": start,
            "end": end,
            "message_sha256": sha256(body.encode()).hexdigest(),
            "quote_sha256": fingerprint,
        }
        return _store_owner_excerpt(db, evidence["version"], source, quote)


def _owner_excerpt_id(source):
    return (
        "evidence_"
        + sha256(encode([OWNER_EXCERPT_VERSION, source]).encode()).hexdigest()
    )


def _store_owner_excerpt(db, version, source, quote):
    candidate = _owner_excerpt_id(source)
    db.execute(
        "INSERT INTO compilations(version,rules,outcome) VALUES(?,?,?) ON CONFLICT(version,rules) DO NOTHING",
        (version, OWNER_EXCERPT_VERSION, encode({"method": "owner_selection"})),
    )
    added = db.execute(
        """INSERT INTO proposals(id,version,rules,kind,quote,source)
        VALUES(?,?,?,'owner_excerpt',?,?) ON CONFLICT(id) DO NOTHING RETURNING id""",
        (candidate, version, OWNER_EXCERPT_VERSION, quote, encode(source)),
    ).fetchone()
    return {"id": candidate, "added": added is not None, "source": source}


def _check_wording(decision, title, text):
    if decision not in ("kept", "dismissed", "pending"):
        raise VaultError("Choose kept, dismissed or pending.")
    if (title is not None or text is not None) and decision != "kept":
        raise VaultError("Only kept candidates take an edited title or text.")
    if title is not None and (
        not isinstance(title, str) or not title.strip() or len(title) > 100
    ):
        raise VaultError("Use a nonempty title of up to 100 characters.")
    if text is not None and (
        not isinstance(text, str) or not text.strip() or len(text) > 4000
    ):
        raise VaultError("Use nonempty wording of up to 4,000 characters.")


def _current_proposal(db, account, candidate, expected_revision=None):
    row = db.execute(
        """
        SELECT p.*,COALESCE((SELECT MAX(revision) FROM review_history WHERE candidate=p.id),0) AS revision
        FROM proposals p JOIN latest_versions l ON l.version=p.version
        WHERE p.id=? AND l.account=? AND p.rules IN (?,?,?)
    """,
        (candidate, account, *REVIEW_RULES),
    ).fetchone()
    if row is None:
        raise VaultError(
            "Candidate not found in this account's current source versions."
        )
    if expected_revision is not None and (
        type(expected_revision) is not int or expected_revision != row["revision"]
    ):
        raise VaultError("This review changed. Reload it before saving.")
    return row


def _record_decision(
    db, row, decision, title, text, *, event="review", related=None, effective=None
):
    updated = db.execute(
        """
        UPDATE proposals SET review=?,edited_title=?,edited_text=?,reviewed_at=CURRENT_TIMESTAMP
        WHERE id=? RETURNING id,kind,quote,source,review,edited_title,edited_text
    """,
        (decision, title, text, row["id"]),
    ).fetchone()
    revision = row["revision"] + 1
    db.execute(
        """
        INSERT INTO review_history(candidate,revision,event,decision,title,wording,related,effective_on)
        VALUES(?,?,?,?,?,?,?,?)
    """,
        (
            row["id"],
            revision,
            event,
            decision,
            title,
            (text or row["quote"]) if decision == "kept" else None,
            related,
            effective,
        ),
    )
    return {
        **dict(updated),
        "revision": revision,
        "source": json.loads(updated["source"]),
    }


def decide(
    db,
    account,
    candidate_id,
    decision,
    title=None,
    text=None,
    *,
    expected_revision=None,
):
    _check_wording(decision, title, text)
    with write_transaction(db):
        row = _current_proposal(db, account, candidate_id, expected_revision)
        return _record_decision(db, row, decision, title, text)


def correct(
    db,
    account,
    previous_id,
    replacement_id,
    *,
    effective_on=None,
    previous_revision=None,
    replacement_revision=None,
):
    if previous_id == replacement_id:
        raise VaultError("Choose two different memories for a correction.")
    if effective_on is not None:
        try:
            day = date.fromisoformat(effective_on)
        except (ValueError, TypeError) as exc:
            raise VaultError("Use an effective date in YYYY-MM-DD form.") from exc
        if effective_on != day.isoformat() or day > datetime.now(UTC).date():
            raise VaultError("Choose today's date or an earlier effective date.")
    with write_transaction(db):
        old = _current_proposal(db, account, previous_id, previous_revision)
        new = _current_proposal(db, account, replacement_id, replacement_revision)
        if old["review"] != "kept" or new["review"] != "kept":
            raise VaultError(
                "Keep and review both wordings before recording a correction."
            )
        retired = _record_decision(
            db,
            old,
            "dismissed",
            None,
            None,
            event="superseded",
            related=replacement_id,
            effective=effective_on,
        )
        replacement = _record_decision(
            db,
            new,
            "kept",
            new["edited_title"],
            new["edited_text"],
            event="correction",
            related=previous_id,
            effective=effective_on,
        )
    return {"previous": retired, "replacement": replacement}


def review_history(db, account, candidate_id, limit=30, offset=0):
    if not 1 <= limit <= 200 or offset < 0:
        raise VaultError("Choose a limit from 1 to 200 and a nonnegative offset.")
    exists = db.execute(
        "SELECT 1 FROM proposals p JOIN versions v ON v.id=p.version WHERE p.id=? AND v.account=?",
        (candidate_id, account),
    ).fetchone()
    if not exists:
        raise VaultError("Candidate not found in this account.")
    return [
        dict(row)
        for row in db.execute(
            """
        SELECT revision,event,decision,title,wording,related,effective_on,recorded_at
        FROM review_history WHERE candidate=? ORDER BY revision DESC LIMIT ? OFFSET ?
    """,
            (candidate_id, limit, offset),
        )
    ]


def export_reviewed(db, account, output: Path):
    rows = db.execute(
        """
        SELECT p.id,p.kind,p.quote,p.source,p.edited_title,p.edited_text,p.reviewed_at,p.rules
        FROM proposals p JOIN latest_versions l ON l.version=p.version
        WHERE l.account=? AND p.rules IN (?,?,?) AND p.review='kept' ORDER BY p.version,p.rowid
    """,
        (account, *REVIEW_RULES),
    )
    total = 0
    with new_output(output) as dest:
        dest.write(b'{"format":"sharedmind.reviewed-memories.v1","memories":[')
        for r in rows:
            item = {
                "title": r["edited_title"] or r["kind"].replace("_", " ").title(),
                "text": r["edited_text"] or r["quote"],
                "candidateId": r["id"],
                "source": json.loads(r["source"]),
                "reviewedAt": r["reviewed_at"],
                "rulesVersion": r["rules"],
            }
            if total:
                dest.write(b",")
            dest.write(encode(item).encode())
            total += 1
        dest.write(b"]}\n")
    return {"exported": total, "output": str(output)}
