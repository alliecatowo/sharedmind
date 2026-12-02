"""Bounded, source-only projection of explicitly selected Claude Code transcripts."""

import io
import json
import re
from datetime import UTC, datetime
from hashlib import sha256

PROVIDER = "claude-code"
MAX_INDEX_BYTES = 64 * 1024**2
MAX_LINE_BYTES = 1024**2
MAX_RECORDS = 20_000

_UUID = re.compile(
    r"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}", re.IGNORECASE | re.ASCII
)
_VISIBLE_TYPES = ("user", "assistant")
_GRAPH_TYPES = (*_VISIBLE_TYPES, "attachment", "progress", "system")
_INTERNAL_TEXT = re.compile(
    r"<\s*/?\s*(?:system-reminder|session-start-hook|user-prompt-submit-hook|local-command[-\w]*"
    r"|command-name|command-message|command-args|bash-(?:input|stdout|stderr)|ide_opened_file"
    r"|ide_selection|task-notification|tick|goal)(?=[\s/>])|\[Request interrupted by user",
    re.IGNORECASE,
)
_METADATA = (
    "toolUseResult",
    "sourceToolAssistantUUID",
    "parentToolUseId",
    "parent_tool_use_id",
)


def _uuid(value):
    return value.lower() if isinstance(value, str) and _UUID.fullmatch(value) else None


def _unique_object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError("Duplicate JSON key")
        result[key] = value
    return result


def _reject_constant(_value):
    raise ValueError("Non-JSON constant")


def _timestamp(value):
    if not isinstance(value, str) or len(value) > 40:
        return None
    try:
        date = datetime.fromisoformat(value)
        return date.astimezone(UTC).isoformat() if date.tzinfo else None
    except (ValueError, OverflowError):
        return None


def _prose(value, *, user):
    if not isinstance(value, str) or not value.strip():
        return False
    if any(
        0xD800 <= ord(character) <= 0xDFFF or character == "\0" for character in value
    ):
        return False
    if _INTERNAL_TEXT.search(value):
        return False
    return not user or not value.lstrip().startswith(
        ("/", "!", "$ ", ">", "```", "~~~")
    )


def _visible_content(record, role):
    if (
        role not in _VISIBLE_TYPES
        or any(
            record.get(flag, False) is not False
            for flag in ("isMeta", "isCompactSummary", "isSynthetic", "isSidechain")
        )
        or any(field in record for field in _METADATA)
    ):
        return ""
    message = record.get("message")
    if not isinstance(message, dict) or message.get("role") != role:
        return ""
    content = message.get("content")
    user = role == "user"
    if isinstance(content, str):
        return content if _prose(content, user=user) else ""
    if not isinstance(content, list):
        return ""
    parts = []
    for block in content:
        if (
            isinstance(block, dict)
            and block.get("type") == "text"
            and _prose(block.get("text"), user=user)
        ):
            parts.append(block["text"])
        elif user:
            # A user-shaped tool result or mixed contextual record has no clean author boundary.
            return ""
    return "\n".join(parts)


def _lines(reader):
    offset = 0
    line = 0
    while chunk := reader.readline(MAX_LINE_BYTES + 1):
        line += 1
        length = len(chunk)
        oversized = length > MAX_LINE_BYTES
        if oversized:
            while not chunk.endswith(b"\n"):
                chunk = reader.readline(MAX_LINE_BYTES + 1)
                if not chunk:
                    break
                length += len(chunk)
        yield line, offset, length, None if oversized else chunk
        offset += length


def _attach_children(nodes):
    for node in nodes.values():
        parent = nodes.get(node["parent"])
        if parent is not None:
            parent["children"].append(node["id"])


def _linear_tip(nodes):
    # Keep structural edges through quiet tool/progress records. Only a single
    # fully linked visible main chain can be inferred from an on-disk transcript.
    main = {key: value for key, value in nodes.items() if not value["raw"]["sidechain"]}
    counts = {
        key: sum(child in main for child in node["children"])
        for key, node in main.items()
    }
    ready = [key for key, count in counts.items() if not count]
    visible_below = set()
    tips = []
    visited = 0
    while ready:
        key = ready.pop()
        node = main[key]
        parent = node["parent"]
        visible = node["visible"] or key in visible_below
        if node["visible"] and key not in visible_below:
            tips.append(key)
        if parent in main:
            if visible:
                visible_below.add(parent)
            counts[parent] -= 1
            if counts[parent] == 0:
                ready.append(parent)
        elif parent is not None and visible:
            return None
        visited += 1
    return tips[0] if visited == len(main) and len(tips) == 1 else None


def normalize_transcript(obj):
    """Reuse the common conversation storage without treating line data as attachments."""
    session, nodes, tip = obj["session"], obj["nodes"], obj["tip"]
    dates = [
        node["created_at"] for node in nodes if node["visible"] and node["created_at"]
    ]
    return {
        "id": f"{PROVIDER}:{session}",
        "title": f"Claude Code session {session[:8]}",
        "updated_at": max(dates, default=None),
        "current_node": tip,
        "nodes": nodes,
        "warnings": [],
        "coverage": {},
    }


def index_transcript(source, size, name, budget, report, emit, issue):
    if size > min(budget, MAX_INDEX_BYTES):
        issue(report, "index_byte_budget_exceeded", name)
        return report
    report["indexed_members"] = 1
    coverage = report["coverage"]
    nodes = {}
    session = None
    uncertain = False
    with io.BufferedReader(source) as reader:
        for line, offset, length, chunk in _lines(reader):
            coverage["claude_code_lines"] += 1
            if line > MAX_RECORDS:
                issue(report, "claude_code_line_limit_exceeded", name, line - 1)
                return report
            if chunk is None:
                issue(report, "claude_code_oversized_line", name, line - 1)
                uncertain = True
                continue
            if line == 1 and chunk.startswith(b"\xef\xbb\xbf"):
                parsed_chunk = chunk[3:]
            else:
                parsed_chunk = chunk
            if not parsed_chunk.strip():
                continue
            try:
                record = json.loads(
                    parsed_chunk.decode("utf-8"),
                    object_pairs_hook=_unique_object,
                    parse_constant=_reject_constant,
                )
            except (ValueError, UnicodeError, RecursionError):
                issue(report, "claude_code_invalid_line", name, line - 1)
                uncertain = True
                continue
            if not isinstance(record, dict) or record.get("type") not in _GRAPH_TYPES:
                coverage["claude_code_unindexed_records"] += 1
                continue
            typ = record["type"]
            identifier, owner = (
                _uuid(record.get("uuid")),
                _uuid(record.get("sessionId")),
            )
            parent_value = record.get("parentUuid")
            parent = _uuid(parent_value)
            if (
                not identifier
                or not owner
                or "parentUuid" not in record
                or (parent_value is not None and parent is None)
            ):
                if typ in _VISIBLE_TYPES:
                    issue(report, "claude_code_invalid_turn_identity", name, line - 1)
                    uncertain = True
                coverage["claude_code_unindexed_records"] += 1
                continue
            sidechain = record.get("isSidechain", False) is not False or bool(
                record.get("agentId") or record.get("teamName")
            )
            if not sidechain and typ in _VISIBLE_TYPES:
                if session is not None and session != owner:
                    issue(report, "claude_code_multiple_sessions", name, line - 1)
                    return report
                session = owner
            if identifier in nodes:
                previous = nodes[identifier]
                if (
                    previous["raw"]["record_sha256"]
                    == sha256(chunk.rstrip(b"\r\n")).hexdigest()
                ):
                    coverage["claude_code_duplicate_records"] += 1
                    continue
                issue(report, "claude_code_conflicting_turn_id", name, line - 1)
                previous.update(text="", role="machine", visible=False)
                uncertain = True
                continue
            text = "" if sidechain else _visible_content(record, typ)
            nodes[identifier] = {
                "id": identifier,
                "parent": parent,
                "children": [],
                "message_id": identifier,
                "role": typ if text else "machine",
                "created_at": _timestamp(record.get("timestamp")),
                "text": text,
                "active": False,
                "visible": bool(text),
                "attachments": [],
                "raw": {
                    "sessionId": owner,
                    "uuid": identifier,
                    "parentUuid": parent,
                    "type": typ,
                    "sidechain": sidechain,
                    "line": line,
                    "byte_offset": offset,
                    "byte_length": length,
                    "record_sha256": sha256(chunk.rstrip(b"\r\n")).hexdigest(),
                },
            }
    if session is None:
        issue(report, "claude_code_unrecognized_session", name)
        return report
    nodes = {
        key: value
        for key, value in nodes.items()
        if value["raw"]["sessionId"] == session
    }
    _attach_children(nodes)
    tip = None if uncertain else _linear_tip(nodes)
    if tip is None and any(node["visible"] for node in nodes.values()):
        issue(report, "claude_code_unconfirmed_branch", name)
    key = tip
    while key is not None:
        nodes[key]["active"] = True
        key = nodes[key]["parent"]
    coverage["claude_code_visible_turns"] = sum(
        node["visible"] for node in nodes.values()
    )
    coverage["claude_code_structural_turns"] = (
        len(nodes) - coverage["claude_code_visible_turns"]
    )
    report["fully_parsed_members"] = int(not uncertain)
    emit({"session": session, "nodes": list(nodes.values()), "tip": tip}, name, 0)
    return report
