"""Explicit, resumable batches of on-device proposals in one local account."""

import platform
import re
import time
from hashlib import sha256
from itertools import zip_longest

from .code_transcripts import PROVIDER as CODE_PROVIDER
from .compiler import MODEL_EXCERPT_VERSION
from .database import VaultError, encode, write_transaction
from .query import evidence_ref
from .suggestions import _MAX_TURN, _MODEL_LABEL, _evaluate, _model, _store

MAX_CONVERSATIONS = 20
MAX_TURNS = 120
BATCH_TURNS = 5
_INTEGER = 2**63 - 1
_ID = re.compile(r"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}")
_SHA = re.compile(r"[0-9a-f]{64}")
_PROVIDERS = (CODE_PROVIDER, "markdown")
_NEW_TURN = """
  n.speaker='user' AND n.active=1 AND n.visible=1
  AND NOT EXISTS (SELECT 1 FROM proposals p WHERE p.version=n.version
    AND json_valid(p.source) AND json_extract(p.source,'$.message_id')=n.node)
  AND NOT EXISTS (SELECT 1 FROM compiler_pass_turns previous WHERE previous.node=n.id
    AND previous.reason NOT IN ('source_forgotten','version_changed','already_proposed','already_checked'))
"""


def _plan(db, account, spec):
    if not isinstance(spec, dict) or set(spec) != {
        "scope",
        "versions",
        "conversations",
        "turns",
    }:
        raise VaultError("Choose a scope and two budgets for this pass.")
    scope, versions = spec["scope"], spec["versions"]
    conversations, turns = spec["conversations"], spec["turns"]
    if (
        scope not in ("selected", "account")
        or type(conversations) is not int
        or not 1 <= conversations <= MAX_CONVERSATIONS
        or type(turns) is not int
        or not 1 <= turns <= MAX_TURNS
        or not isinstance(versions, list)
        or len(versions) > conversations
        or any(
            type(version) is not int or not 1 <= version <= _INTEGER
            for version in versions
        )
        or len(set(versions)) != len(versions)
        or (scope == "selected") != bool(versions)
    ):
        raise VaultError(
            "Choose up to 20 current conversations and 1–120 source turns."
        )
    if not db.execute(
        "SELECT 1 FROM snapshots WHERE account=? LIMIT 1", (account,)
    ).fetchone():
        raise VaultError("Choose an account in this Vault.")

    where = (
        "AND l.version IN (" + ",".join("?" for _ in versions) + ")"
        if versions
        else "AND EXISTS (SELECT 1 FROM nodes n WHERE n.version=l.version AND "
        + _NEW_TURN
        + ")"
    )
    current = [
        row[0]
        for row in db.execute(
            "SELECT l.version FROM latest_versions l WHERE l.account=? AND l.provider NOT IN (?,?) "
            + where
            + " ORDER BY l.version DESC LIMIT ?",
            (account, *_PROVIDERS, *versions, conversations + 1),
        )
    ]
    if versions and len(current) != len(versions):
        raise VaultError(
            "A selected conversation changed or is unavailable. Select its current version for a new preview."
        )
    groups = [
        list(
            db.execute(
                "SELECT n.id,n.version FROM nodes n WHERE n.version=? AND "
                + _NEW_TURN
                + " ORDER BY n.id LIMIT ?",
                (version, turns + 1),
            )
        )
        for version in current[:conversations]
    ]
    # Interleave conversations so a large early transcript cannot consume every turn.
    choices = [
        (row["id"], row["version"])
        for group in zip_longest(*groups)
        for row in group
        if row is not None
    ]
    picked = choices[:turns]
    fingerprint = sha256(
        encode(
            [
                account,
                MODEL_EXCERPT_VERSION,
                scope,
                current,
                conversations,
                turns,
                picked,
            ]
        ).encode()
    ).hexdigest()
    return {
        "turns": len(picked),
        "conversations": len({version for _, version in picked}),
        "more": len(current) > conversations or len(choices) > turns,
        "fingerprint": fingerprint,
    }, picked


def preview(db, account, spec):
    db.execute("BEGIN")
    try:
        result, _ = _plan(db, account, spec)
        return result
    finally:
        db.rollback()


def _run(db, account, identifier):
    if not isinstance(identifier, str) or not _ID.fullmatch(identifier):
        raise VaultError("Choose a saved suggestion pass in this account.")
    return db.execute(
        "SELECT * FROM compiler_passes WHERE account=? AND id=?",
        (account, identifier),
    ).fetchone()


def _status(db, run):
    counts = {
        row["reason"]: row["count"]
        for row in db.execute(
            "SELECT reason,COUNT(*) AS count FROM compiler_pass_turns WHERE pass=? "
            "AND reason IS NOT NULL GROUP BY reason",
            (run["id"],),
        )
    }
    return {
        "id": run["id"],
        "scope": run["scope"],
        "state": run["state"],
        "revision": run["revision"],
        "planned": run["planned"],
        "conversations": run["conversations"],
        "checked": sum(counts.values()),
        "counts": counts,
        "failures": run["failures"],
        "issue": run["last_issue"],
        "method": run["method"],
        "model": _MODEL_LABEL,
    }


def list_passes(db, account):
    return [
        _status(db, run)
        for run in db.execute(
            "SELECT * FROM compiler_passes WHERE account=? ORDER BY state='ready' DESC,updated_at DESC,rowid DESC LIMIT 5",
            (account,),
        )
    ]


def start(db, account, spec, fingerprint, identifier, *, review_deadline=None):
    if not isinstance(fingerprint, str) or not _SHA.fullmatch(fingerprint):
        raise VaultError("Preview the current suggestion plan before starting.")
    with write_transaction(db):
        existing = _run(db, account, identifier)
        if existing is not None:
            if existing["plan_sha256"] != fingerprint:
                raise VaultError("Preview the replacement suggestion plan first.")
            return _status(db, existing)
        if db.execute(
            "SELECT 1 FROM compiler_passes WHERE account=? AND state='ready'",
            (account,),
        ).fetchone():
            raise VaultError(
                "Resume or cancel this account’s saved pass before starting another."
            )
        planned, turns = _plan(db, account, spec)
        _deadline(review_deadline)
        if not turns or planned["fingerprint"] != fingerprint:
            raise VaultError("Available source turns changed. Preview the plan again.")
        db.execute(
            "INSERT INTO compiler_passes(id,account,plan_sha256,method,scope,planned,conversations) VALUES(?,?,?,?,?,?,?)",
            (
                identifier,
                account,
                fingerprint,
                MODEL_EXCERPT_VERSION,
                spec["scope"],
                planned["turns"],
                planned["conversations"],
            ),
        )
        db.executemany(
            "INSERT INTO compiler_pass_turns(pass,position,node) VALUES(?,?,?)",
            ((identifier, index, node) for index, (node, _) in enumerate(turns)),
        )
        return _status(db, _run(db, account, identifier))


def _pending(db, account, identifier):
    metadata = list(
        db.execute(
            """SELECT t.position,t.node,v.id AS version,v.digest,
        CASE WHEN n.id IS NULL THEN 'source_forgotten'
         WHEN l.version IS NULL OR v.account IS NOT ? OR v.provider IN (?,?)
            OR n.active!=1 OR n.visible!=1 OR n.speaker IS NOT 'user' THEN 'version_changed'
         WHEN EXISTS(SELECT 1 FROM proposals p WHERE p.version=n.version AND json_valid(p.source)
            AND json_extract(p.source,'$.message_id')=n.node) THEN 'already_proposed'
         WHEN EXISTS(SELECT 1 FROM compiler_pass_turns previous WHERE previous.node=n.id
            AND previous.reason NOT IN ('source_forgotten','version_changed','already_proposed','already_checked'))
            THEN 'already_checked' END AS excluded
        FROM compiler_pass_turns t
        LEFT JOIN nodes n ON n.id=t.node LEFT JOIN versions v ON v.id=n.version
        LEFT JOIN latest_versions l ON l.version=v.id AND l.account=?
        WHERE t.pass=? AND t.reason IS NULL ORDER BY t.position LIMIT ?""",
            (account, *_PROVIDERS, account, identifier, BATCH_TURNS),
        )
    )
    rows = {}
    for item in metadata:
        if item["excluded"] is None:
            # Authorized by this transaction's snapshot. Never load an oversized body.
            node = db.execute(
                "SELECT id,node,speaker,active,visible,length(body)>? AS oversize, "
                "CASE WHEN length(body)<=? THEN body END AS body FROM nodes WHERE id=?",
                (_MAX_TURN, _MAX_TURN, item["node"]),
            ).fetchone()
            rows[item["node"]] = dict(node)
    return metadata, rows


def _active(db, account, identifier, revision):
    if type(revision) is not int or not 0 <= revision <= _INTEGER:
        raise VaultError("Open the current saved pass before continuing.")
    run = _run(db, account, identifier)
    if run is None:
        raise VaultError("Choose a saved suggestion pass in this account.")
    return run, run["state"] == "ready" and run["revision"] == revision


def _deadline(deadline):
    if deadline is not None and time.monotonic() >= deadline:
        raise VaultError(
            "Local review expired. Enable editing and resume the saved pass."
        )


def batch(db, account, identifier, revision, *, classify=_model, review_deadline=None):
    _deadline(review_deadline)
    db.execute("BEGIN")
    try:
        run, active = _active(db, account, identifier, revision)
        if not active:
            return _status(db, run)
        _, eligible = _pending(db, account, identifier)
    finally:
        db.rollback()

    # Apple inference has no write lock and receives bounded text from only the authorized turns.
    try:
        outcomes = {
            row["id"]: (span, kind, reason)
            for row, span, kind, reason in _evaluate(eligible.values(), classify)
        }
    except VaultError:
        outcomes = None
    with write_transaction(db):
        _deadline(review_deadline)
        run, active = _active(db, account, identifier, revision)
        if not active:
            return _status(db, run)
        if outcomes is None:
            db.execute(
                "UPDATE compiler_passes SET revision=revision+1,failures=failures+1,"
                "last_issue='model_unavailable',updated_at=CURRENT_TIMESTAMP WHERE id=?",
                (identifier,),
            )
        else:
            positions, current = _pending(db, account, identifier)
            macos = platform.mac_ver()[0]
            for item in positions:
                node = item["node"]
                reason, candidate = item["excluded"], None
                if reason is None:
                    row = current[node]
                    if eligible.get(node) != row:
                        reason = "version_changed"
                    else:
                        span, kind, reason = outcomes[node]
                        if span is not None:
                            reason, candidate = _store(
                                db,
                                item["version"],
                                evidence_ref(account, item["digest"], row["node"]),
                                row,
                                span,
                                kind,
                            )
                db.execute(
                    "UPDATE compiler_pass_turns SET reason=?,candidate=?,macos=? WHERE pass=? AND position=?",
                    (
                        reason,
                        candidate,
                        macos,
                        identifier,
                        item["position"],
                    ),
                )
            db.execute(
                "UPDATE compiler_passes SET revision=revision+1,last_issue=NULL,updated_at=CURRENT_TIMESTAMP,"
                "state=CASE WHEN EXISTS (SELECT 1 FROM compiler_pass_turns WHERE pass=? AND reason IS NULL) "
                "THEN 'ready' ELSE 'complete' END WHERE id=?",
                (identifier, identifier),
            )
        return _status(db, _run(db, account, identifier))


def cancel(db, account, identifier, revision):
    with write_transaction(db):
        run, active = _active(db, account, identifier, revision)
        if active:
            db.execute(
                "UPDATE compiler_passes SET state='cancelled',revision=revision+1,"
                "last_issue=NULL,updated_at=CURRENT_TIMESTAMP WHERE id=?",
                (identifier,),
            )
            run = _run(db, account, identifier)
        return _status(db, run)
