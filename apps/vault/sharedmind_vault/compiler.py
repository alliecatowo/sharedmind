"""Deterministic, local proposals from explicit English user statements."""

from __future__ import annotations

import hashlib
import json
import re
import unicodedata
from collections import Counter
from collections.abc import Iterable, Iterator
from dataclasses import asdict, dataclass

RULES_VERSION = "english-evidence-v1"
OWNER_EXCERPT_VERSION = "owner-excerpt-v1"
MODEL_EXCERPT_VERSION = "apple-excerpt-v1"
REVIEW_RULES = (RULES_VERSION, OWNER_EXCERPT_VERSION, MODEL_EXCERPT_VERSION)
MAX_STATEMENT_LENGTH = 600

# The first pass treats structured and attributed material as a unit. A later
# line that looks like a direct statement could still belong to that material.
_STRUCTURE = re.compile(
    r'`|~~~|<[/!?]?[A-Za-z][A-Za-z0-9:-]*(?:[ />]|$)|["“”«»‹›]|'
    r"(?<!\w)['‘’]|['‘’](?!\w)|"
    r"^[ \t]*(?:>|\||\[|[-*+]\s|\d+[.)]\s|\#{1,6}\s|"
    r"(?:assistant|system|developer|user|human|bot|chatgpt|character|speaker|"
    r"quote|quotation|transcript|example|sample|dialogue|script)(?:[ \t]+\w+){0,3}\s*:)|"
    r"^(?: {4,}|\t)\S|^[^:\n]{1,80}:[ \t]*$",
    re.IGNORECASE | re.MULTILINE,
)
_CONTEXT = re.compile(
    r"\b(?:hypothetical(?:ly)?|role[- ]?play(?:ing)?|pretend(?:ing)?|fictional|"
    r"mock (?:conversation|chat|dialogue|example)|"
    r"made[- ]up|imaginary|fiction|imagine|suppose|what if|in (?:a|this|the) scenario|"
    r"for (?:the sake of argument|illustration|example)|"
    r"as an example|(?:example|sample) (?:response|text|prompt|answer|below)|"
    r"(?:here is|here's) (?:an example|a sample)|"
    r"transcript|quoted (?:text|message|statement)|quoting|"
    r"the following (?:quote|example|dialogue|script)|"
    r"not speaking for myself|not my (?:opinion|preference|words)|"
    r"(?:only|just) kidding|I(?: am|['’]m) joking|not serious|"
    r"(?:he|she|they|someone|(?:my|our) [\w-]+) "
    r"(?:said|says|wrote|writes|told me|asked me to|suggested|thinks|thought|prefers|likes))\b",
    re.IGNORECASE,
)
_NAMED_ATTRIBUTION = re.compile(r"\b[A-Z][a-z]{1,30}(?: [A-Z][a-z]{1,30}){0,2} (?:said|wrote|asked|told me)\b")
_SPECULATION = re.compile(
    r"\b(?:maybe|perhaps|might|possibly|probably|apparently|supposedly|"
    r"I think|I guess|I suspect|I wonder|just kidding|I'?m joking|"
    r"not sure|test (?:case|prompt)|what if)\b|(?:^|\s)/s(?:\s|$)",
    re.IGNORECASE,
)
_CONDITIONAL = re.compile(r"\b(?:if|unless|assuming|supposing|would|could)\b", re.IGNORECASE)
_DETACHED_CONDITION = re.compile(r"(?:^|[\n.!?])\s*(?:if|unless|assuming|supposing)\b", re.IGNORECASE)
_UNSAFE_CONTROL = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\ud800-\udfff]")
_SENTENCE_END = re.compile(r"[.!?](?=[ \t]+[A-Z]|[ \t]*$)")
_ABBREVIATION = re.compile(r"\b(?:Mr|Mrs|Ms|Dr|Sr|Jr|St|vs|etc)\.$")
_CORRECTION_PREFIX = re.compile(
    r"(?:(?:actually|correction|on second thought)[ \t]*[:,]|I (?:have )?changed my mind[ \t]*:)[ \t]*",
    re.IGNORECASE,
)
_SUBJECT = r"(?P<subject>[^,.:?!\n]{1,64}?)"
_VALUE = r"(?P<value>.+)"
_OPTIONAL_TOPIC = rf"(?:for {_SUBJECT},[ \t]+)?"
_PROJECT = rf"for project {_SUBJECT},[ \t]+"
_PREF_RETRACTION = re.compile(rf"{_OPTIONAL_TOPIC}I no longer (?:prefer|like) {_VALUE}", re.IGNORECASE)
_INSTRUCTION_RETRACTION = re.compile(rf"{_OPTIONAL_TOPIC}please no longer {_VALUE}", re.IGNORECASE)
_PROJECT_RETRACTION = re.compile(
    rf"{_PROJECT}(?:I|we) (?:have )?(?:reversed|reconsidered) (?:my|our|the) decision to {_VALUE}",
    re.IGNORECASE,
)

_PREFERENCE_RULES = (
    ("preference.direct", re.compile(rf"{_OPTIONAL_TOPIC}I (?:prefer|like) {_VALUE}", re.IGNORECASE)),
    ("preference.named", re.compile(
        rf"my (?:favou?rite|preferred) {_SUBJECT} (?:is|are) {_VALUE}", re.IGNORECASE,
    )),
    ("preference.stated", re.compile(
        rf"my preference(?: for {_SUBJECT})? is {_VALUE}", re.IGNORECASE,
    )),
)
_INSTRUCTION_RULES = (
    ("instruction.standing", re.compile(
        rf"{_OPTIONAL_TOPIC}(?:please (?:always|never)|from now on, please) {_VALUE}", re.IGNORECASE,
    )),
    ("instruction.recurring", re.compile(
        rf"when I ask (?:for|about) {_SUBJECT},[ \t]+please {_VALUE}", re.IGNORECASE,
    )),
)
_PROJECT_RULES = (
    ("project.explicit", re.compile(
        rf"{_PROJECT}(?:I|we) (?:have )?(?:decided to|chosen to|chose to|settled on) {_VALUE}",
        re.IGNORECASE,
    )),
    ("project.stated", re.compile(
        rf"(?:my|our) decision for project {_SUBJECT} is to {_VALUE}", re.IGNORECASE,
    )),
)


@dataclass(frozen=True, slots=True)
class CompileMessage:
    conversation_id: str
    message_id: str
    role: str
    text: str | None
    active_branch: bool
    visible: bool
    sequence: int
    archive_only: bool = False


@dataclass(frozen=True, slots=True)
class EvidenceSource:
    conversation_id: str
    message_id: str
    start: int
    end: int
    message_sha256: str
    quote_sha256: str


@dataclass(frozen=True, slots=True)
class Candidate:
    id: str
    kind: str
    rule_id: str
    quote: str
    source: EvidenceSource


@dataclass(frozen=True, slots=True)
class Coverage:
    conversation_id: str
    message_id: str
    role: str
    sequence: int
    active_branch: bool
    visible: bool
    message_sha256: str | None
    reason: str
    candidate_count: int


@dataclass(frozen=True, slots=True)
class Reconciliation:
    earlier_candidate_id: str
    correction_candidate_id: str
    reason: str
    review_required: bool = True


@dataclass(frozen=True, slots=True)
class CompileResult:
    rules_version: str
    candidates: list[Candidate]
    coverage: list[Coverage]
    reconciliations: list[Reconciliation]
    counts: dict[str, int | dict[str, int]]

    def to_dict(self) -> dict[str, object]:
        return asdict(self)


@dataclass(frozen=True, slots=True)
class _Match:
    kind: str
    rule_id: str
    family: str
    subject: str | None
    value: str
    retracts_value: bool = False


@dataclass(frozen=True, slots=True)
class _Proposal:
    candidate: Candidate
    match: _Match
    sequence: int


def _sha256(text: str) -> str:
    # Preserve lone surrogates in the digest if a decoder supplied malformed
    # Unicode. Such a message is covered but cannot contribute a candidate.
    return hashlib.sha256(text.encode("utf-8", errors="surrogatepass")).hexdigest()


def _normalized_key(value: str) -> str:
    return " ".join(unicodedata.normalize("NFC", value).casefold().split())


def _statements(text: str) -> Iterator[tuple[int, int]]:
    offset = 0
    for raw_line in text.splitlines(keepends=True):
        line = raw_line.rstrip()
        start = 0
        for end in _sentence_boundaries(line):
            part = line[start:end]
            leading = len(part) - len(part.lstrip())
            if part.strip():
                yield offset + start + leading, offset + start + len(part.rstrip())
            start = end
        offset += len(raw_line)


def _sentence_boundaries(line: str) -> Iterator[int]:
    last_end = 0
    for match in _SENTENCE_END.finditer(line):
        end = match.end()
        if end < len(line) and match.group() == "." and _ABBREVIATION.search(line[max(0, end - 8):end]):
            continue
        yield end
        last_end = end
    if last_end < len(line):
        yield len(line)


def _match_statement(statement: str) -> _Match | None:
    if statement.endswith(("?", "？", "...", "…")):
        return None
    body = statement.removesuffix(".").removesuffix("!")
    if not body:
        return None
    correction = _CORRECTION_PREFIX.match(body)
    if correction:
        body = body[correction.end():]
    for rule_id, family, pattern in (
        ("correction.preference_retraction", "preference", _PREF_RETRACTION),
        ("correction.instruction_retraction", "instruction", _INSTRUCTION_RETRACTION),
        ("correction.project_reversal", "project_decision", _PROJECT_RETRACTION),
    ):
        if (match := pattern.fullmatch(body)) and not _CONDITIONAL.search(body):
            return _make_match("correction", rule_id, family, match, retracts_value=True)
    for family, rules in (
        ("preference", _PREFERENCE_RULES),
        ("instruction", _INSTRUCTION_RULES),
        ("project_decision", _PROJECT_RULES),
    ):
        if family != "instruction" and _CONDITIONAL.search(body):
            continue
        for rule_id, pattern in rules:
            if match := pattern.fullmatch(body):
                return _make_match("correction" if correction else family, rule_id, family, match)
    return None


def _make_match(
    kind: str, rule_id: str, family: str, match: re.Match[str], retracts_value: bool = False,
) -> _Match:
    groups = match.groupdict()
    return _Match(
        kind=kind,
        rule_id="correction.explicit_prefix." + rule_id if kind == "correction" and not retracts_value else rule_id,
        family=family,
        subject=_normalized_key(groups["subject"]) if groups.get("subject") else None,
        value=_normalized_key(groups["value"]),
        retracts_value=retracts_value,
    )


def _is_unsupported_script(text: str) -> bool:
    letters = latin = 0
    for character in text:
        if character.isalpha():
            letters += 1
            latin += "LATIN" in unicodedata.name(character, "")
    return letters >= 5 and latin * 2 < letters


def _eligible_text(message: CompileMessage) -> tuple[str | None, str]:
    if message.archive_only:
        return None, "archive_only_source"
    if not message.active_branch:
        return None, "inactive_branch"
    if not message.visible:
        return None, "hidden"
    if message.role != "user":
        return None, "non_user_role"
    text = message.text
    if text is None or not text.strip():
        return None, "no_text"
    if _UNSAFE_CONTROL.search(text) or any(unicodedata.category(char) == "Cf" for char in text):
        return None, "invalid_text"
    lines = "\n".join(text.splitlines())
    if _STRUCTURE.search(lines):
        return None, "structured_or_quoted"
    if _CONTEXT.search(lines) or _NAMED_ATTRIBUTION.search(lines):
        return None, "excluded_context"
    if _SPECULATION.search(lines) or _DETACHED_CONDITION.search(lines):
        return None, "uncertain_context"
    return text, "no_supported_pattern"


def _make_candidate(
    message: CompileMessage, digest: str, quote: str, start: int, end: int, match: _Match,
) -> Candidate:
    source = EvidenceSource(message.conversation_id, message.message_id, start, end, digest, _sha256(quote))
    identity = _sha256(json.dumps([
        RULES_VERSION, match.rule_id, source.conversation_id, source.message_id, source.start, source.end,
        source.message_sha256, source.quote_sha256,
    ], ensure_ascii=True, separators=(",", ":")))
    return Candidate("evidence_" + identity, match.kind, match.rule_id, quote, source)


def _analyze(message: CompileMessage) -> tuple[list[_Proposal], Coverage]:
    digest = _sha256(message.text) if message.text is not None else None
    text, reason = _eligible_text(message)
    proposals = []
    if text is not None and digest is not None:
        has_bounded_statement = False
        for start, end in _statements(text):
            if end - start > MAX_STATEMENT_LENGTH:
                continue
            has_bounded_statement = True
            quote = text[start:end]
            if match := _match_statement(quote):
                proposals.append(_Proposal(_make_candidate(message, digest, quote, start, end, match), match, message.sequence))
        if proposals:
            reason = "candidate_found"
        elif _is_unsupported_script(text):
            reason = "unsupported_language"
        elif not has_bounded_statement:
            reason = "statement_too_long"
    return proposals, Coverage(
        message.conversation_id, message.message_id, message.role, message.sequence, message.active_branch,
        message.visible, digest, reason, len(proposals),
    )


def _ordered_reconciliations(proposals: list[_Proposal]) -> list[Reconciliation]:
    by_topic: dict[tuple[str, str, str], _Proposal] = {}
    by_value: dict[tuple[str, str, str | None, str], _Proposal] = {}
    results = []
    for proposal in proposals:
        candidate, match = proposal.candidate, proposal.match
        conversation = candidate.source.conversation_id
        topic = (conversation, match.family, match.subject) if match.subject else None
        value = (conversation, match.family, match.subject, match.value)
        if match.retracts_value:
            earlier = by_value.get(value)
            reason = "same_explicit_value"
        else:
            earlier = by_topic.get(topic) if topic else None
            reason = "same_explicit_topic"
        if candidate.kind == "correction" and earlier and (
            earlier.sequence < proposal.sequence or earlier.candidate.source.message_id == candidate.source.message_id
        ):
            results.append(Reconciliation(earlier.candidate.id, candidate.id, reason))
        if not match.retracts_value:
            if topic:
                by_topic[topic] = proposal
            by_value[value] = proposal
    return results


def compile_messages(messages: Iterable[CompileMessage]) -> CompileResult:
    """Read an iterator once and retain only evidence, coverage and review flags.

    Callers supply stable IDs and parent-derived sequence numbers. Results are
    sorted deterministically even when an input iterator has a different order.
    """
    proposals: list[_Proposal] = []
    coverage: list[Coverage] = []
    seen: set[tuple[str, str]] = set()
    for message in messages:
        key = (message.conversation_id, message.message_id)
        if key in seen:
            raise ValueError("duplicate message identity")
        seen.add(key)
        matches, report = _analyze(message)
        proposals.extend(matches)
        coverage.append(report)
    coverage.sort(key=lambda row: (row.conversation_id, row.sequence, row.message_id))
    proposals.sort(key=lambda row: (
        row.candidate.source.conversation_id, row.sequence,
        row.candidate.source.message_id, row.candidate.source.start,
    ))
    reconciliations = _ordered_reconciliations(proposals)
    candidates = [row.candidate for row in proposals]
    return CompileResult(RULES_VERSION, candidates, coverage, reconciliations, {
        "messages": len(coverage),
        "candidates": len(candidates),
        "reconciliations": len(reconciliations),
        "by_reason": dict(sorted(Counter(row.reason for row in coverage).items())),
        "by_kind": dict(sorted(Counter(row.kind for row in candidates).items())),
    })
