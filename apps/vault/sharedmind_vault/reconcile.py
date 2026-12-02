"""Compare adjacent imports and explicitly review unchanged evidence in a new version."""

import json
import re
from contextlib import contextmanager
from dataclasses import dataclass
from hashlib import sha256

from .code_transcripts import PROVIDER as CODE_PROVIDER
from .database import VaultError, encode, write_transaction
from .query import evidence_ref
from .review import (
    _current_proposal,
    _owner_excerpt_id,
    _record_decision,
    _store_owner_excerpt,
)

_EVENT = "carry_forward"
_MAX_PATH = 4096
_SQL_MAX = 2**63 - 1
_ROLES = ("user", "assistant", "activity", "note")
_CONFIRMATION = re.compile(r"[0-9a-f]{64}")
_FIELDS = {
    "content": "p.body IS NOT c.body",
    "role": "p.speaker IS NOT c.speaker",
    "parent": "p.parent IS NOT c.parent",
    "child_order": "p.children IS NOT c.children",
    "branch": "p.active IS NOT c.active",
    "visibility": "p.visible IS NOT c.visible",
    "source_record": "p.raw IS NOT c.raw",
}
_DIFF = """WITH bounds(previous,current) AS (VALUES(?,?)), names AS (
    SELECT node FROM nodes JOIN bounds ON version=previous
    UNION SELECT node FROM nodes JOIN bounds ON version=current
), pairs AS (
    SELECT names.node,p.id AS p_id,c.id AS c_id,p.speaker AS p_role,c.speaker AS c_role,
      p.active AS p_active,c.active AS c_active,p.visible AS p_visible,c.visible AS c_visible,
      substr(p.body,1,180) AS p_excerpt,substr(c.body,1,180) AS c_excerpt,
      CASE WHEN p.id IS NULL THEN 'added' WHEN c.id IS NULL THEN 'removed'
           WHEN {changed} THEN 'changed' ELSE 'unchanged' END AS state,
      {fields}
    FROM names JOIN bounds LEFT JOIN nodes p ON p.version=previous AND p.node=names.node
    LEFT JOIN nodes c ON c.version=current AND c.node=names.node
) """.format(
    changed=" OR ".join(f"({expression})" for expression in _FIELDS.values()),
    fields=", ".join(
        f"({expression}) AS {name}" for name, expression in _FIELDS.items()
    ),
)
_STATES = ("added", "removed", "changed", "unchanged")
_COUNTS = (
    _DIFF
    + "SELECT "
    + ",".join(
        [f"COUNT(*) FILTER(WHERE state='{state}') AS {state}" for state in _STATES]
        + [
            f"COUNT(*) FILTER(WHERE state='changed' AND {field}) AS {field}"
            for field in _FIELDS
        ]
    )
    + " FROM pairs"
)


@contextmanager
def _consistent_read(db):
    owns_transaction = not db.in_transaction
    if owns_transaction:
        db.execute("BEGIN")
    try:
        yield
    finally:
        if owns_transaction:
            db.rollback()


def _version_pair(db, account, version):
    if type(version) is not int or not 1 <= version <= _SQL_MAX:
        raise VaultError("Choose a valid current version number.")
    current = db.execute(
        """SELECT v.id,v.account,v.provider,v.conversation,v.digest
        FROM latest_versions l JOIN versions v ON v.id=l.version WHERE l.account=? AND l.version=?""",
        (account, version),
    ).fetchone()
    if current is None:
        raise VaultError("Choose a current version in this account and preview again.")
    previous = db.execute(
        """SELECT v.id,v.account,v.provider,v.conversation,v.digest
        FROM versions v JOIN appearances a ON a.version=v.id
        WHERE v.account=? AND v.provider=? AND v.conversation=? AND v.id!=?
        ORDER BY a.snapshot DESC,a.member DESC,a.ordinal DESC LIMIT 1""",
        (account, current["provider"], current["conversation"], current["id"]),
    ).fetchone()
    return previous, current


def _counts(db, previous, current):
    if previous is None:
        return None
    return dict(db.execute(_COUNTS, (previous["id"], current["id"])).fetchone())


def _kept_prior(db, previous, limit, offset):
    if previous is None:
        return {"total": 0, "items": []}
    version = previous["id"]
    return {
        "total": db.execute(
            "SELECT COUNT(*) FROM proposals WHERE version=? AND review='kept'",
            (version,),
        ).fetchone()[0],
        "items": [
            dict(row)
            for row in db.execute(
                """SELECT p.id,p.kind,
            (SELECT MAX(revision) FROM review_history WHERE candidate=p.id) AS revision
            FROM proposals p WHERE p.version=? AND p.review='kept' ORDER BY p.id LIMIT ? OFFSET ?""",
                (version, limit, offset),
            )
        ],
    }


def _side(row, side, scope, include_alternates, include_hidden):
    if row[f"{side}_id"] is None:
        return None
    visible, active = (bool(row[f"{side}_{flag}"]) for flag in ("visible", "active"))
    result = {
        "ref": evidence_ref(scope["account"], scope["digest"], row["node"]),
        "role": row[f"{side}_role"],
        "active": active,
        "visible": visible,
    }
    if (active or include_alternates) and (visible or include_hidden):
        result["excerpt"] = row[f"{side}_excerpt"]
    return result


def version_changes(
    db,
    account,
    version,
    *,
    limit=30,
    offset=0,
    include_alternates=False,
    include_hidden=False,
    review_offset=0,
):
    if (
        type(limit) is not int
        or not 1 <= limit <= 200
        or any(
            type(value) is not int or not 0 <= value <= _SQL_MAX
            for value in (offset, review_offset)
        )
    ):
        raise VaultError("Choose a limit from 1 to 200 and nonnegative offsets.")
    with _consistent_read(db):
        previous, current = _version_pair(db, account, version)
        totals = _counts(db, previous, current)
        items = []
        if previous is not None:
            for row in db.execute(
                _DIFF
                + """SELECT * FROM pairs WHERE state!='unchanged'
                ORDER BY c_id IS NULL,COALESCE(c_id,p_id),node LIMIT ? OFFSET ?""",
                (previous["id"], current["id"], limit, offset),
            ):
                items.append(
                    {
                        "node": row["node"],
                        "state": row["state"],
                        "changes": [
                            name
                            for name in _FIELDS
                            if row["state"] == "changed" and row[name]
                        ],
                        "previous": _side(
                            row, "p", previous, include_alternates, include_hidden
                        ),
                        "current": _side(
                            row, "c", current, include_alternates, include_hidden
                        ),
                    }
                )
        changed = (
            sum(totals[state] for state in ("added", "removed", "changed"))
            if totals
            else 0
        )
        return {
            "current_version": current["id"],
            "previous_version": previous["id"] if previous else None,
            "provider": current["provider"],
            "counts": totals,
            "items": items,
            "prior_reviews": _kept_prior(db, previous, limit, review_offset),
            "next_offset": offset + len(items)
            if offset + len(items) < changed and items
            else None,
        }


def _digest(value):
    return sha256(value.encode("utf-8")).hexdigest()


def _source(value):
    try:
        result = json.loads(value)
    except (ValueError, TypeError):
        return {}
    return result if isinstance(result, dict) else {}


def _turn(db, version, node):
    return db.execute(
        """SELECT node,parent,children,speaker,active,visible,body FROM nodes
        WHERE version=? AND node=?""",
        (version, node),
    ).fetchone()


def _visible_active_turn(turn):
    return (
        turn is not None
        and turn["active"]
        and turn["visible"]
        and turn["speaker"] in _ROLES
    )


def _same_ancestry(db, before, after, old, new):
    # Adding a descendant to the source turn leaves its ancestry intact.
    # Compare each ancestor's ordered edges and context, rejecting ambiguous or missing links.
    parent, child = old["parent"], old["node"]
    if new["parent"] != parent:
        return False
    visited = {old["node"]}
    while parent is not None:
        if parent in visited or len(visited) >= _MAX_PATH:
            return False
        visited.add(parent)
        older = _turn(db, before, parent)
        newer = _turn(db, after, parent)
        if older is None or newer is None or tuple(older) != tuple(newer):
            return False
        try:
            siblings = json.loads(older["children"])
        except ValueError:
            return False
        if not isinstance(siblings, list) or siblings.count(child) != 1:
            return False
        parent, child = older["parent"], older["node"]
    return True


@dataclass
class _CarryPlan:
    report: dict
    prior: object
    target_id: str | None = None
    target_exists: bool = False
    source: dict | None = None


def _matching_targets(db, version, source):
    return list(
        db.execute(
            """SELECT p.id,p.source,p.quote,p.review,
        COALESCE((SELECT MAX(revision) FROM review_history WHERE candidate=p.id),0) AS revision
        FROM proposals p WHERE version=? AND CASE WHEN json_valid(source) THEN
            json_extract(source,'$.ref')=? AND json_extract(source,'$.start')=? AND json_extract(source,'$.end')=? END
        ORDER BY p.id LIMIT 2""",
            (version, source["ref"], source["start"], source["end"]),
        )
    )


def _plan(db, account, version, candidate):
    previous, current = _version_pair(db, account, version)
    if current["provider"] == CODE_PROVIDER:
        raise VaultError(
            "Claude Code session transcripts are available for source browsing only."
        )
    if previous is None:
        raise VaultError("This conversation has no prior captured version.")
    prior = db.execute(
        """SELECT p.*,COALESCE((SELECT MAX(revision) FROM review_history
        WHERE candidate=p.id),0) AS revision FROM proposals p WHERE p.version=? AND p.id=?""",
        (previous["id"], candidate),
    ).fetchone()
    if prior is None or prior["review"] != "kept" or not prior["revision"]:
        raise VaultError(
            "Choose a kept review from this conversation's immediately prior captured version."
        )
    report = {
        "eligible": False,
        "previous_version": previous["id"],
        "current_version": current["id"],
        "counts": _counts(db, previous, current),
        "prior_candidate": candidate,
        "prior_revision": prior["revision"],
    }
    plan = _CarryPlan(report, prior)
    evidence = _source(prior["source"])
    node, start, end = (evidence.get(key) for key in ("message_id", "start", "end"))
    if (
        not isinstance(node, str)
        or type(start) is not int
        or type(end) is not int
        or not (0 <= start < end and end - start <= 4000)
    ):
        report["reason"] = "prior_evidence_invalid"
        return plan
    old_ref, new_ref = (
        evidence_ref(account, scope["digest"], node) for scope in (previous, current)
    )
    old = _turn(db, previous["id"], node)
    new = _turn(db, current["id"], node)
    report["previous"] = {"ref": old_ref} if old is not None else None
    report["current"] = {"ref": new_ref} if new is not None else None
    if not _visible_active_turn(old):
        report["reason"] = "prior_audience_changed"
        return plan
    old_quote = old["body"][start:end]
    if (
        evidence.get("ref") != old_ref
        or end > len(old["body"])
        or old_quote != prior["quote"]
        or evidence.get("message_sha256") != _digest(old["body"])
        or evidence.get("quote_sha256") != _digest(old_quote)
        or evidence.get("role", old["speaker"]) != old["speaker"]
    ):
        report["reason"] = "prior_evidence_invalid"
        return plan
    report["previous"].update(
        quote=old_quote,
        role=old["speaker"],
        title=prior["edited_title"],
        wording=prior["edited_text"] or old_quote,
    )
    if new is None or not _visible_active_turn(new):
        report["reason"] = "node_missing" if new is None else "audience_changed"
        return plan
    report["current"].update(quote=new["body"][start:end], role=new["speaker"])
    if new["speaker"] != old["speaker"]:
        report["reason"] = "role_changed"
    elif new["body"] != old["body"]:
        report["reason"] = "content_changed"
    elif not _same_ancestry(db, previous["id"], current["id"], old, new):
        report["reason"] = "ancestry_changed"
    if "reason" in report:
        return plan

    source = {
        "ref": new_ref,
        "message_id": node,
        "role": new["speaker"],
        "start": start,
        "end": end,
        "message_sha256": evidence["message_sha256"],
        "quote_sha256": evidence["quote_sha256"],
    }
    targets = _matching_targets(db, current["id"], source)
    if len(targets) > 1:
        report["reason"] = "multiple_current_candidates"
        return plan
    target = targets[0] if targets else None
    target_id = target["id"] if target else _owner_excerpt_id(source)
    if target:
        target_source = _source(target["source"])
        if (
            target["quote"] != old_quote
            or type(target_source.get("start")) is not int
            or type(target_source.get("end")) is not int
            or target_source.get("role", new["speaker"]) != new["speaker"]
            or any(
                target_source.get(key) != source[key]
                for key in ("message_id", "message_sha256", "quote_sha256")
            )
        ):
            report["reason"] = "current_evidence_conflict"
            return plan
        if target["revision"] or target["review"] != "pending":
            receipt = db.execute(
                """SELECT 1 FROM review_history WHERE candidate=? AND revision=1
                AND event=? AND decision='kept' AND related=?""",
                (target_id, _EVENT, candidate),
            ).fetchone()
            if not receipt or target["revision"] != 1 or target["review"] != "kept":
                report["reason"] = "current_already_reviewed"
                return plan
            report["already_applied"] = True
    report.update(
        eligible=True,
        target_candidate=target_id,
        confirmation=_digest(
            encode(
                [
                    _EVENT,
                    account,
                    previous["id"],
                    current["id"],
                    old_ref,
                    new_ref,
                    candidate,
                    prior["revision"],
                    prior["edited_title"],
                    prior["edited_text"],
                    target_id,
                    source,
                ]
            )
        ),
    )
    plan.target_id, plan.target_exists, plan.source = (
        target_id,
        target is not None,
        source,
    )
    return plan


def carry_forward(db, account, version, candidate, *, confirmation=None):
    if confirmation is None:
        with _consistent_read(db):
            return _plan(db, account, version, candidate).report
    if not isinstance(confirmation, str) or not _CONFIRMATION.fullmatch(confirmation):
        raise VaultError(
            "Preview the carry-forward and use its full confirmation value."
        )
    with write_transaction(db):
        plan = _plan(db, account, version, candidate)
        report = plan.report
        if not report["eligible"] or report["confirmation"] != confirmation:
            raise VaultError(
                "The source version or review changed. Preview again before confirming."
            )
        if report.get("already_applied"):
            return {
                "candidate": plan.target_id,
                "previous_candidate": candidate,
                "revision": 1,
                "already_applied": True,
            }
        if not plan.target_exists:
            _store_owner_excerpt(db, version, plan.source, plan.prior["quote"])
        target = _current_proposal(db, account, plan.target_id, 0)
        updated = _record_decision(
            db,
            target,
            "kept",
            plan.prior["edited_title"],
            plan.prior["edited_text"],
            event=_EVENT,
            related=candidate,
        )
        return {
            "candidate": plan.target_id,
            "previous_candidate": candidate,
            "revision": updated["revision"],
            "already_applied": False,
        }
