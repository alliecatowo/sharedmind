"""Versioned local compilation and explicit, source-linked owner review."""

import json
from collections import Counter
from hashlib import sha256
from pathlib import Path

from .compiler import RULES_VERSION, CompileMessage, compile_messages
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
        SELECT p.id,p.kind,p.quote,p.source,p.review,p.edited_title,p.edited_text,v.title AS conversation_title
        FROM proposals p JOIN latest_versions l ON l.version=p.version JOIN versions v ON v.id=p.version
        WHERE l.account=? AND p.rules=? AND p.review=? ORDER BY p.version,p.rowid LIMIT ? OFFSET ?
    """,
        (account, RULES_VERSION, status, limit, offset),
    )
    return [{**dict(r), "source": json.loads(r["source"])} for r in result]


def decide(db, account, candidate_id, decision, title=None, text=None):
    if decision not in ("kept", "dismissed", "pending"):
        raise VaultError("Choose kept, dismissed or pending.")
    if (title is not None or text is not None) and decision != "kept":
        raise VaultError("Only kept candidates take an edited title or text.")
    if title is not None and (not title.strip() or len(title) > 100):
        raise VaultError("Use a nonempty title of up to 100 characters.")
    if text is not None and (not text.strip() or len(text) > 4000):
        raise VaultError("Use nonempty wording of up to 4,000 characters.")
    with write_transaction(db):
        row = db.execute(
            """
            UPDATE proposals SET review=?,edited_title=?,edited_text=?,reviewed_at=CURRENT_TIMESTAMP
            WHERE id=? AND rules=? AND version IN (SELECT version FROM latest_versions WHERE account=?)
            RETURNING id,kind,quote,source,review,edited_title,edited_text
        """,
            (decision, title, text, candidate_id, RULES_VERSION, account),
        ).fetchone()
        if row is None:
            raise VaultError(
                "Candidate not found in this account's current source versions."
            )
    return {**dict(row), "source": json.loads(row["source"])}


def export_reviewed(db, account, output: Path):
    rows = db.execute(
        """
        SELECT p.id,p.kind,p.quote,p.source,p.edited_title,p.edited_text,p.reviewed_at
        FROM proposals p JOIN latest_versions l ON l.version=p.version
        WHERE l.account=? AND p.rules=? AND p.review='kept' ORDER BY p.version,p.rowid
    """,
        (account, RULES_VERSION),
    )
    total = 0
    with new_output(output) as dest:
        dest.write(b'{"format":"sharedmind.reviewed-memories.v1","memories":[')
        for r in rows:
            item = {
                "title": r["edited_title"]
                or r["kind"].replace("_", " ").title(),
                "text": r["edited_text"] or r["quote"],
                "candidateId": r["id"],
                "source": json.loads(r["source"]),
                "reviewedAt": r["reviewed_at"],
                "rulesVersion": RULES_VERSION,
            }
            if total:
                dest.write(b",")
            dest.write(encode(item).encode())
            total += 1
        dest.write(b"]}\n")
    return {"exported": total, "output": str(output)}
