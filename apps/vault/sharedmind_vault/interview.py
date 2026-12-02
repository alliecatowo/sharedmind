"""Owner-authored interview records and deterministic, blind scoring."""

import hashlib
import hmac
import json
import re
import unicodedata
from collections import Counter
from dataclasses import dataclass
from pathlib import Path

from sharedmind_vault.database import VaultError, encode
from sharedmind_vault.query import read_evidence

ARM_ID = re.compile(r"[A-Z][0-9]{1,3}")
QUESTION_ID = re.compile(r"[a-zA-Z0-9_-]{1,40}")
BANK_METHODS = ("lookup", "apple", "apple-semantic")
_PROOF = re.compile(r"[0-9a-f]{64}")


@dataclass(frozen=True)
class Span:
    ref: str
    start: int
    end: int
    quote: str


@dataclass(frozen=True)
class Question:
    id: str
    text: str
    expectation: str
    variants: tuple[str, ...]
    sources: tuple[Span, ...]


@dataclass(frozen=True)
class Study:
    digest: str
    questions: tuple[Question, ...]


def _unique_object(items):
    result = {}
    for key, value in items:
        if key in result:
            raise VaultError("JSON contains a repeated object key.")
        result[key] = value
    return result


def _load(path: Path):
    # Study and answer files are deliberately hand-selected, bounded local JSON.
    with path.open("rb") as stream:
        raw = stream.read(4 * 1024**2 + 1)
    if len(raw) > 4 * 1024**2:
        raise VaultError("Choose an interview JSON file no larger than 4 MiB.")
    try:
        return json.loads(raw, object_pairs_hook=_unique_object)
    except (ValueError, RecursionError) as exc:
        raise VaultError("Choose a readable interview JSON file.") from exc


def _text(value, limit):
    return isinstance(value, str) and 0 < len(value) <= limit and bool(value.strip())


def _keys(value, required, optional=()):
    return isinstance(value, dict) and set(required) <= value.keys() <= set(
        required
    ) | set(optional)


def _normalize(value):
    return " ".join(unicodedata.normalize("NFKC", value).casefold().split())


def _parse_span(value):
    if not _keys(value, ("ref", "start", "end", "quote")):
        raise VaultError("Each source needs a Vault ref, start, end, and quote.")
    if (
        not _text(value["ref"], 2048)
        or type(value["start"]) is not int
        or type(value["end"]) is not int
        or value["start"] < 0
        or value["end"] <= value["start"]
        or not _text(value["quote"], 1200)
        or value["end"] - value["start"] != len(value["quote"])
    ):
        raise VaultError(
            "Use an exact nonempty source quote with matching code-point offsets."
        )
    return Span(**value)


def load_study(path: Path):
    return parse_study(_load(path))


def parse_study(value):
    if (
        not _keys(value, ("format", "questions"))
        or value["format"] != "sharedmind.interview.v1"
    ):
        raise VaultError("Choose a sharedmind.interview.v1 study file.")
    questions = value["questions"]
    if not isinstance(questions, list) or not 1 <= len(questions) <= 500:
        raise VaultError("A study needs 1 to 500 questions.")
    seen = set()
    result = []
    for question in questions:
        if not _keys(
            question, ("id", "question", "expectation", "variants", "sources")
        ):
            raise VaultError(
                "Each study item needs id, question, expectation, variants, and sources."
            )
        identifier = question["id"]
        if (
            not isinstance(identifier, str)
            or not QUESTION_ID.fullmatch(identifier)
            or identifier in seen
        ):
            raise VaultError("Use a different short identifier for each question.")
        seen.add(identifier)
        if not _text(question["question"], 1200):
            raise VaultError("Use a nonempty question of at most 1,200 characters.")
        expectation = question["expectation"]
        variants, sources = question["variants"], question["sources"]
        if (
            expectation not in ("known", "unknown")
            or not isinstance(variants, list)
            or not all(_text(variant, 1000) for variant in variants)
            or not isinstance(sources, list)
            or (expectation == "known" and (not variants or not sources))
            or (expectation == "unknown" and (variants or sources))
        ):
            raise VaultError(
                "Known questions need variants and sources. Unknown questions use empty lists."
            )
        spans = tuple(_parse_span(source) for source in sources)
        if len(set(spans)) != len(spans):
            raise VaultError("List every source span once per question.")
        result.append(
            Question(
                identifier, question["question"], expectation, tuple(variants), spans
            )
        )
    return Study(_sha256(encode(value)), tuple(result))


def _sha256(text):
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def public_questions(study):
    """Pass only these fields to packet generation or independent retrieval."""
    return [
        {"id": question.id, "question": question.text} for question in study.questions
    ]


def verify_study(db, study, *, account_scope=None):
    """Verify each pinned slice against a visible, active indexed source with an appearance."""
    verified = {}
    for question in study.questions:
        locations = []
        accepted = [_normalize(variant) for variant in question.variants]
        contains_variant = False
        for span in question.sources:
            evidence = read_evidence(db, span.ref, account_scope=account_scope)
            body = evidence["body"]
            if not (evidence["active"] and evidence["visible"] and evidence["sources"]):
                raise VaultError(
                    f"{question.id}: source needs an active, visible archived record."
                )
            if span.end > len(body) or body[span.start : span.end] != span.quote:
                raise VaultError(
                    f"{question.id}: source quote or offsets no longer match the Vault."
                )
            quote = _normalize(span.quote)
            contains_variant |= any(
                re.search(r"(?<!\w)" + re.escape(variant) + r"(?!\w)", quote)
                for variant in accepted
            )
            locations.append(
                {
                    "ref": span.ref,
                    "quote_sha256": _sha256(span.quote),
                    "node_sha256": _sha256(body),
                    "appearances": evidence["sources"],
                }
            )
        if question.expectation == "known" and not contains_variant:
            raise VaultError(
                f"{question.id}: enter at least one accepted variant written in the verified spans."
            )
        verified[question.id] = locations
    return {"study_sha256": study.digest, "verified_sources": verified}


def load_arm(path: Path, question_ids):
    return parse_arm(_load(path), question_ids)


def parse_arm(value, question_ids):
    if not _keys(value, ("arm", "answers")):
        raise VaultError(
            "Each response file needs an anonymous arm ID and an answers array."
        )
    arm = value["arm"]
    if (
        not isinstance(arm, str)
        or not ARM_ID.fullmatch(arm)
        or not isinstance(value["answers"], list)
    ):
        raise VaultError("Use an anonymous arm ID like A7 and pass an answers array.")
    answers = {}
    for item in value["answers"]:
        if not _keys(item, ("id", "answer"), ("citations",)):
            raise VaultError(
                "Each answer needs an id and an answer. Citations are optional."
            )
        identifier = item["id"]
        if (
            not isinstance(identifier, str)
            or identifier not in question_ids
            or identifier in answers
        ):
            raise VaultError(
                "Each answer must have a distinct question ID from this study."
            )
        answer, citations = item["answer"], item.get("citations", [])
        if answer is not None and not _text(answer, 4000):
            raise VaultError(
                "Use a nonempty answer string or null for an explicit abstention."
            )
        if not isinstance(citations, list) or not all(
            _text(citation, 2048) for citation in citations
        ):
            raise VaultError(
                "Use an array of source refs or exact source quotes for citations."
            )
        if len(set(citations)) != len(citations):
            raise VaultError("Use distinct citations for each answer.")
        answers[identifier] = (answer, citations)
    return arm, answers


def _answer_outcome(question, response):
    if response is None:
        return "omitted"
    answer, _ = response
    if answer is None:
        return "abstained"
    if question.expectation == "unknown":
        return "unsupported_answer"
    accepted = {_normalize(variant) for variant in question.variants}
    return "correct" if _normalize(answer) in accepted else "incorrect"


def score_arms(db, study, paths):
    return score_responses(db, study, (_load(path) for path in paths))


def score_responses(db, study, response_files, *, account_scope=None):
    verify_study(db, study, account_scope=account_scope)
    question_ids = {question.id for question in study.questions}
    arms = {}
    for data in response_files:
        arm, responses = parse_arm(data, question_ids)
        if arm in arms:
            raise VaultError("Use a separate anonymous ID for each response file.")
        arms[arm] = _score_arm(study.questions, responses)
    return {"study_sha256": study.digest, "arms": dict(sorted(arms.items()))}


def _score_arm(questions, responses):
    counts = Counter(
        {
            key: 0
            for key in (
                "known_correct",
                "known_incorrect",
                "known_abstained",
                "known_omitted",
                "unknown_unsupported_answer",
                "unknown_abstained",
                "unknown_omitted",
                "known_answers_missing_citations",
                "verified_source_refs",
                "verified_source_quotes",
                "unsupported_citations",
            )
        }
    )
    rows = []
    for question in questions:
        response = responses.get(question.id)
        outcome = _answer_outcome(question, response)
        counts[f"{question.expectation}_{outcome}"] += 1
        citations = response[1] if response is not None else []
        refs = {span.ref for span in question.sources}
        quotes = {span.quote for span in question.sources}
        cited = Counter(
            "verified_source_refs"
            if cite in refs
            else "verified_source_quotes"
            if cite in quotes
            else "unsupported_citations"
            for cite in citations
        )
        counts.update(cited)
        if (
            question.expectation == "known"
            and outcome in ("correct", "incorrect")
            and not citations
        ):
            counts["known_answers_missing_citations"] += 1
        rows.append(
            {
                "id": question.id,
                "expectation": question.expectation,
                "outcome": outcome,
                "citations": {
                    "submitted": len(citations),
                    "verified_refs": cited["verified_source_refs"],
                    "verified_quotes": cited["verified_source_quotes"],
                    "unsupported": cited["unsupported_citations"],
                },
            }
        )
    return {"counts": dict(counts), "questions": rows}


def _bank_proof(key, account, bank_id, question_id, question, engine, memory):
    packet = encode(
        [
            "sharedmind.interview.bank-answer.v1",
            account,
            bank_id,
            question_id,
            question,
            engine,
            memory,
        ]
    ).encode()
    return hmac.digest(key, packet, "sha256").hex()


def bank_answer_receipt(key, account, bank_id, question_id, question, result):
    """Sign the exact result selected by the viewer's scoped bank-ask handler."""
    memory = next(iter(result["memories"]), None)
    return {
        "candidate": memory["id"] if memory is not None else None,
        "proof": _bank_proof(
            key, account, bank_id, question_id, question, result["engine"], memory
        ),
    }


def _bank_responses(db, account, study, run, key):
    from .bank_mcp import BankReader
    from .banks import _get_bank
    from .review import candidate_evidence

    if (
        not _keys(run, ("bank", "arm", "engine", "selections"))
        or not _text(run["bank"], 80)
        or run["engine"] not in BANK_METHODS
    ):
        raise VaultError("Choose a bank for the local responses.")
    if not isinstance(run["arm"], str) or not ARM_ID.fullmatch(run["arm"]):
        raise VaultError(
            "Choose an anonymous identifier such as L1 for the local bank."
        )
    selections = run["selections"]
    if not isinstance(selections, list) or len(selections) != len(study.questions):
        raise VaultError("Finish the local bank interview before scoring.")
    reader = BankReader(db, account, _get_bank(db, account, run["bank"])["id"])
    answers = []
    for question, picked in zip(study.questions, selections, strict=True):
        if (
            not _keys(picked, ("candidate", "proof"))
            or not isinstance(picked["proof"], str)
            or not _PROOF.fullmatch(picked["proof"])
            or (picked["candidate"] is not None and not _text(picked["candidate"], 128))
        ):
            raise VaultError("Repeat this interview with current bank notes.")
        memory = (
            reader.read(picked["candidate"])["memory"]
            if picked["candidate"] is not None
            else None
        )
        proof = _bank_proof(
            key,
            account,
            reader.bank_id,
            question.id,
            question.text,
            run["engine"],
            memory,
        )
        if not hmac.compare_digest(proof, picked["proof"]):
            raise VaultError(
                "A bank answer no longer matches this interview. Run it again."
            )
        if memory is None:
            answers.append({"id": question.id, "answer": None})
            continue
        source = candidate_evidence(db, account, memory["id"])["source"]
        answers.append(
            {"id": question.id, "answer": memory["text"], "citations": [source["ref"]]}
        )
    return {"arm": run["arm"], "answers": answers}


def viewer_interview(db, body, *, receipt_key=None):
    """Verify the key locally before releasing questions or grading answers."""
    action, account = body.get("action"), body.get("account")
    if action not in ("verify", "score") or not _text(account, 100):
        raise VaultError("Choose one account and an interview action.")
    if not _keys(
        body,
        {"action", "account", "study"} | ({"arms"} if action == "score" else set()),
        {"bankRun"} if action == "score" else set(),
    ):
        raise VaultError("Check the interview fields.")
    study = parse_study(body["study"])
    if len(study.questions) > 40 or any(
        len(q.sources) > 4 or len(q.variants) > 12 for q in study.questions
    ):
        raise VaultError(
            "Use up to 40 questions, four source passages and 12 answer variants per question."
        )
    if action == "score":
        arms = body["arms"]
        if not isinstance(arms, list) or not 1 <= len(arms) + ("bankRun" in body) <= 4:
            raise VaultError("Compare one to four sets of answers.")
        db.execute("BEGIN")
        try:
            bank_run = body.get("bankRun")
            if "bankRun" in body:
                if receipt_key is None:
                    raise VaultError("Run the interview in this Vault viewer session.")
                arms = [
                    *arms,
                    _bank_responses(db, account, study, bank_run, receipt_key),
                ]
            result = score_responses(db, study, arms, account_scope=account)
            if bank_run is not None:
                result["bank_run"] = {
                    "arm": bank_run["arm"],
                    "engine": bank_run["engine"],
                }
            return result
        finally:
            db.rollback()
    verify_study(db, study, account_scope=account)
    return {"study_sha256": study.digest, "questions": public_questions(study)}
