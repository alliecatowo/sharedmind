"""Propose exact excerpts from one selected conversation using an on-device classifier."""

import json
import platform
import re
import time
from collections import Counter
from hashlib import sha256

from .apple_model import run_adapter
from .code_transcripts import PROVIDER as CODE_PROVIDER
from .compiler import (
    MODEL_EXCERPT_VERSION,
    CompileMessage,
    _eligible_text,
    _match_statement,
    _statements,
)
from .database import VaultError, encode, write_transaction
from .query import evidence_ref

_MAX_TURN = 1800
_MAX_BATCH = 30
# SQLite's text length stops at NUL. The byte cap bounds even imported control text.
_BOUNDED_TURN = (
    f"length(body)<={_MAX_TURN} AND length(CAST(body AS BLOB))<={4 * _MAX_TURN}"
)
_BOUNDARY = re.compile(r"(?<=[。？！])|(?<=[.!?])(?=\s)|[\r\n]+")
# A zero-shot selector sometimes attributes other people's preferences to the owner.
# Admit a deliberately narrow set of self-attribution forms independently of its prediction.
_SELF = re.compile(
    r"\b(?:i|we|je|nous|yo|nosotros|nosotras|prefiero|suelo|decidí|elegí|bebo|uso|trabajo|vivo)\b|"
    r"\bj['’](?=\w)|(?:私|僕)(?:は|が|の|にとって)|"
    r"\bmy (?:usual|preferred|favourite|favorite|routine|preference|profession|job)\b",
    re.IGNORECASE,
)
_UNCERTAIN = re.compile(
    r"\b(?:if|unless|would|could|si|tal vez|quizás?|quizá|peut[- ]être|probablement|"
    r"peut être|podría|supongamos|según|il paraît|on dit|dijo|dice que|a dit|dit que)\b|"
    r"(?:かもしれ|だろう|ならば|としたら|と言った|と言って|によると|もしも)",
    re.IGNORECASE,
)


def _self_statement(text):
    return bool(_SELF.search(text)) and not text.rstrip().endswith(
        ("?", "？", "…", "...")
    )


_KINDS = {
    "preference": "preference",
    "routine": "routine",
    "standingInstruction": "instruction",
    "decision": "decision",
    "correction": "correction",
    "personalFact": "personal_fact",
}
_RECEIPT = MODEL_EXCERPT_VERSION + "/batch/"
_MODEL_LABEL = "Apple SystemLanguageModel.default"
_EMPTY_PROGRESS = {"after": 0, "counts": {}, "complete": False}


def _spans(text):
    """Reject the whole turn if a qualifier would fall outside the model's bounded view."""
    start = 0
    spans = []
    for end, following in [(m.start(), m.end()) for m in _BOUNDARY.finditer(text)] + [
        (len(text), len(text))
    ]:
        part = text[start:end]
        if part.strip():
            spans.append(
                (start + len(part) - len(part.lstrip()), start + len(part.rstrip()))
            )
        start = following
    return spans if 1 <= len(spans) <= 8 and all(b - a <= 600 for a, b in spans) else []


def _current(db, account, version):
    row = db.execute(
        "SELECT v.digest, v.provider FROM latest_versions l JOIN versions v ON v.id=l.version "
        "WHERE l.account=? AND l.version=?",
        (account, version),
    ).fetchone()
    if not row:
        raise VaultError("Choose a current conversation version in this account.")
    if row["provider"] == CODE_PROVIDER:
        raise VaultError(
            "Claude Code session transcripts are available for source browsing only."
        )
    return row[0]


def _progress(db, version):
    row = db.execute(
        "SELECT outcome FROM compilations WHERE version=? AND rules=?",
        (version, MODEL_EXCERPT_VERSION),
    ).fetchone()
    return json.loads(row[0]) if row else {"after": 0, "counts": {}}


def suggestion_report(db, account, version, *, offset=0):
    if type(offset) is not int or offset < 0:
        raise VaultError("Use a nonnegative batch offset.")
    _current(db, account, version)
    batches = db.execute(
        "SELECT outcome FROM compilations WHERE version=? AND rules GLOB ? ORDER BY rules LIMIT 10 OFFSET ?",
        (version, _RECEIPT + "*", offset),
    )
    return {
        "version": version,
        "method": MODEL_EXCERPT_VERSION,
        **_progress(db, version),
        "batches": [json.loads(r[0]) for r in batches],
    }


def _model(requests):
    return run_adapter("propose_memory.swift", requests, timeout=180)


def _classify(node):
    if (
        node["oversize"]
        and node["active"]
        and node["visible"]
        and node["speaker"] == "user"
    ):
        return [], "turn_too_long"
    message = CompileMessage(
        "",
        node["node"],
        node["speaker"],
        node["body"],
        bool(node["active"]),
        bool(node["visible"]),
        node["id"],
    )
    text, reason = _eligible_text(message)
    if text is None:
        return [], reason
    if any(c in text for c in "「」『』〝〞„‚"):
        return [], "structured_or_quoted"
    if _UNCERTAIN.search(text):
        return [], "uncertain_context"
    if not _self_statement(text):
        return [], "no_supported_self_attribution"
    pieces = _spans(text)
    return pieces, "eligible" if pieces else "turn_outside_sentence_limits"


def _choice(reply, length):
    if not isinstance(reply, dict) or reply.get("status") not in {
        "ok",
        "generation_failed",
    }:
        raise VaultError(
            "The on-device model is unavailable or returned an incomplete batch."
        )
    if reply["status"] == "generation_failed":
        return 0, None, "model_skipped"
    number = reply.get("number")
    kind = reply.get("kind")
    if (
        type(number) is not int
        or not isinstance(kind, str)
        or not 0 <= number <= length
    ):
        return 0, None, "invalid_selection"
    if number == 0 or kind == "none":
        return (
            0,
            None,
            "model_abstained"
            if number == 0 and kind == "none"
            else "invalid_selection",
        )
    if kind not in _KINDS:
        return 0, None, "invalid_selection"
    return number, _KINDS[kind], "selected"


def _store(db, version, ref, node, span, kind):
    start, end = span
    body = node["body"]
    quote = body[start:end]
    source = {
        "ref": ref,
        "message_id": node["node"],
        "role": "user",
        "start": start,
        "end": end,
        "message_sha256": sha256(body.encode()).hexdigest(),
        "quote_sha256": sha256(quote.encode()).hexdigest(),
    }
    existing = db.execute(
        """SELECT id FROM proposals WHERE version=? AND json_extract(source,'$.ref')=?
        AND json_extract(source,'$.start')=? AND json_extract(source,'$.end')=? LIMIT 1""",
        (version, ref, start, end),
    ).fetchone()
    if existing:
        return "already_proposed", existing[0]
    if _match_statement(quote) is not None and span in _statements(body):
        return "covered_by_english_rules", None
    candidate = (
        "evidence_"
        + sha256(encode([MODEL_EXCERPT_VERSION, source]).encode()).hexdigest()
    )
    # A bounded pass uses the same proposal method without advancing the standalone cursor.
    db.execute(
        "INSERT INTO compilations(version,rules,outcome) VALUES(?,?,?) ON CONFLICT DO NOTHING",
        (version, MODEL_EXCERPT_VERSION, encode(_EMPTY_PROGRESS)),
    )
    db.execute(
        "INSERT INTO proposals(id,version,rules,kind,quote,source) VALUES(?,?,?,?,?,?)",
        (candidate, version, MODEL_EXCERPT_VERSION, kind, quote, encode(source)),
    )
    return "proposed", candidate


def _evaluate(rows, classify):
    work = [(row, *_classify(row)) for row in rows]
    packets = [
        {"sentences": [r["body"][a:b] for a, b in spans]}
        for r, spans, _ in work
        if spans
    ]
    replies = classify(packets) if packets else []
    if not isinstance(replies, list) or len(replies) != len(packets):
        raise VaultError("The on-device model returned an incomplete batch.")
    selection = iter(
        _choice(answer, len(packet["sentences"]))
        for packet, answer in zip(packets, replies, strict=True)
    )
    evaluated = []
    for row, spans, reason in work:
        span, kind = None, None
        if spans:
            number, kind, reason = next(selection)
            if number:
                start, end = spans[number - 1]
                if _self_statement(row["body"][start:end]):
                    span = (start, end)
                else:
                    reason = "selection_lacks_self_attribution"
        evaluated.append((row, span, kind, reason))
    return evaluated


def suggest(db, account, version, *, limit=15, classify=_model, review_deadline=None):
    if type(limit) is not int or not 1 <= limit <= _MAX_BATCH:
        raise VaultError("Choose a batch of 1–30 source turns.")
    digest = _current(db, account, version)
    previous = _progress(db, version)
    # Only an eligible and bounded author turn can enter Python with its text.
    rows = list(
        db.execute(
            f"""SELECT id,node,speaker,active,visible,NOT ({_BOUNDED_TURN}) AS oversize,
        CASE WHEN speaker='user' AND active=1 AND visible=1 AND {_BOUNDED_TURN} THEN body END AS body
        FROM nodes WHERE version=? AND id>? ORDER BY id LIMIT ?""",
            (version, previous["after"], limit + 1),
        )
    )
    if not rows:
        return {
            "version": version,
            "method": MODEL_EXCERPT_VERSION,
            **previous,
            "complete": True,
            "turns": [],
        }
    work = _evaluate(rows[:limit], classify)
    turns = []
    with write_transaction(db):
        if review_deadline is not None and time.monotonic() >= review_deadline:
            raise VaultError(
                "The local review session expired during selection. Enable editing and try again."
            )
        if (
            _current(db, account, version) != digest
            or _progress(db, version)["after"] != previous["after"]
        ):
            raise VaultError(
                "The conversation or its review progress changed. Run this batch again."
            )
        db.execute(
            "INSERT INTO compilations(version,rules,outcome) VALUES(?,?,?) ON CONFLICT DO NOTHING",
            (version, MODEL_EXCERPT_VERSION, encode(previous)),
        )
        for row, span, kind, reason in work:
            ref = evidence_ref(account, digest, row["node"])
            receipt = {"ref": ref}
            if span:
                reason, candidate = _store(db, version, ref, row, span, kind)
                if candidate:
                    receipt["candidate"] = candidate
            turns.append({**receipt, "reason": reason})
        cursor = work[-1][0]["id"]
        counts = Counter(previous["counts"])
        counts.update(turn["reason"] for turn in turns)
        progress = {
            "after": cursor,
            "counts": dict(counts),
            "complete": len(rows) <= limit,
        }
        db.execute(
            "UPDATE compilations SET outcome=?,compiled_at=CURRENT_TIMESTAMP WHERE version=? AND rules=?",
            (encode(progress), version, MODEL_EXCERPT_VERSION),
        )
        batch = {
            "turns": turns,
            "model": _MODEL_LABEL,
            "macos": platform.mac_ver()[0],
        }
        db.execute(
            "INSERT INTO compilations(version,rules,outcome) VALUES(?,?,?)",
            (version, _RECEIPT + f"{cursor:020d}", encode(batch)),
        )
    return {
        "version": version,
        "method": MODEL_EXCERPT_VERSION,
        **progress,
        "turns": turns,
    }
