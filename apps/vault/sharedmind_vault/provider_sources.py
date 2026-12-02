"""Conservative projections of explicitly selected provider exports."""

from collections import Counter, defaultdict
from datetime import UTC, datetime

from .chatgpt import _attachments

PROVIDERS = ("chatgpt", "claude", "claude-code", "gemini", "markdown")
_GEMINI_LABELS = {"gemini apps", "gemini", "bard"}
_PARENT_FIELDS = ("parent_uuid", "parent_message_uuid", "parent_message_id", "parent")
_LEAF_FIELDS = ("current_leaf_message_uuid", "current_node")
_BRANCH_FIELDS = {"branches", "branch_id", "branchId", "children", "alternate_messages"}
_CLAUDE_ROLES = {
    "human": "user",
    "assistant": "assistant",
    "system": "system",
    "tool": "tool",
}


def _text(value):
    return value if isinstance(value, str) and value.strip() else None


def _time(value):
    if not isinstance(value, str):
        return None
    try:
        parsed = datetime.fromisoformat(value)
        return parsed.astimezone(UTC).isoformat() if parsed.tzinfo else None
    except (ValueError, OverflowError):
        return None


def _claude_text(message, coverage):
    blocks = message.get("content")
    pieces = []
    if isinstance(blocks, list):
        for block in blocks:
            if (
                isinstance(block, dict)
                and block.get("type") == "text"
                and isinstance(block.get("text"), str)
            ):
                pieces.append(block["text"])
                coverage["claude_text_blocks"] += 1
            else:
                coverage["claude_unindexed_content_blocks"] += 1
        return _text("\n".join(pieces))
    return _text(message.get("text"))


def _parent_ids(messages, provider_ids, conversation, coverage):
    """Use an explicitly consistent chain or recorded order when it has no branch cues."""
    positions = defaultdict(list)
    for index, identifier in enumerate(provider_ids):
        if identifier:
            positions[identifier].append(index)
    duplicates = sum(len(indices) - 1 for indices in positions.values())
    coverage["claude_duplicate_message_ids"] += duplicates

    explicit = any(
        any(field in message for field in _PARENT_FIELDS) for message in messages
    )
    ambiguous = bool(duplicates) or any(
        _BRANCH_FIELDS.intersection(message) for message in (*messages, conversation)
    )
    parents = []
    for index, message in enumerate(messages):
        expected = index - 1 if index else None
        if not explicit:
            parents.append(expected)
            continue
        fields = [message[field] for field in _PARENT_FIELDS if field in message]
        claimed = _text(fields[0]) if fields else None
        invalid = not fields or any(
            value is not None and not _text(value) or value != fields[0]
            for value in fields
        )
        targets = positions.get(claimed, ())
        chosen = targets[0] if len(targets) == 1 and targets[0] != index else None
        ambiguous |= (
            invalid or (claimed is not None and chosen is None) or chosen != expected
        )
        parents.append(chosen)

    leaves = [conversation[field] for field in _LEAF_FIELDS if field in conversation]
    if any(leaf != provider_ids[-1] or not _text(leaf) for leaf in leaves):
        ambiguous = True
    return parents, ambiguous


def normalize_claude(obj, digest):
    """Keep each chat_messages element and flag branch choices we cannot verify."""
    if (
        not isinstance(obj, dict)
        or not isinstance(obj.get("chat_messages"), list)
        or not obj["chat_messages"]
    ):
        return None
    originals = obj["chat_messages"]
    messages = [value if isinstance(value, dict) else {} for value in originals]
    provider_ids = [
        _text(message.get("uuid")) or _text(message.get("id")) for message in messages
    ]
    coverage = Counter({"claude_messages": len(messages)})
    parents, ambiguous = _parent_ids(messages, provider_ids, obj, coverage)
    malformed = sum(not isinstance(value, dict) for value in originals)
    ambiguous |= bool(malformed)
    coverage["claude_malformed_message_records"] += malformed

    # With branch cues but no explicit parent fields, no edges are inferred.
    if ambiguous and not any(
        any(field in message for field in _PARENT_FIELDS) for message in messages
    ):
        parents = [None] * len(messages)
    ids = [f"message-{index}" for index in range(len(messages))]
    children = defaultdict(list)
    for index, parent in enumerate(parents):
        if parent is not None:
            children[parent].append(ids[index])

    nodes = []
    for index, (message, original) in enumerate(zip(messages, originals, strict=True)):
        sender = message.get("sender")
        role = (
            _CLAUDE_ROLES.get(sender, "unknown")
            if isinstance(sender, str)
            else "unknown"
        )
        if role == "unknown":
            coverage["claude_unknown_roles"] += 1
        metadata = message.get("metadata")
        visibility = (
            message.get("is_hidden", False),
            message.get("is_visually_hidden_from_conversation", False),
            metadata.get("is_visually_hidden_from_conversation", False)
            if isinstance(metadata, dict)
            else False,
        )
        visible = role in {"user", "assistant"} and all(
            flag is False for flag in visibility
        )
        text = _claude_text(message, coverage)
        if text:
            coverage["claude_messages_with_text"] += 1
        if role == "user" and visible and not ambiguous:
            coverage["claude_unambiguous_visible_user_messages"] += 1
        node = {
            "id": ids[index],
            "parent": ids[parents[index]] if parents[index] is not None else None,
            "children": children[index],
            "message_id": provider_ids[index],
            "role": role,
            "created_at": _time(message.get("created_at")),
            "text": text,
            "raw": original,
            "active": not ambiguous,
            "visible": visible,
            "attachments": _attachments(message, coverage),
        }
        nodes.append(node)
    if ambiguous:
        coverage["claude_unresolved_branches"] += 1
    identity = _text(obj.get("uuid")) or _text(obj.get("id")) or "derived-" + digest
    return {
        "id": "claude:" + identity,
        "title": _text(obj.get("name"))
        or _text(obj.get("title"))
        or "Untitled Claude conversation",
        "updated_at": _time(obj.get("updated_at")),
        "current_node": ids[-1] if not ambiguous else None,
        "nodes": nodes,
        "coverage": coverage,
        "warnings": ["Claude branch order is unresolved."] if ambiguous else [],
    }


def normalize_gemini(obj, digest):
    """Project a single labeled activity. A prompt title is an activity, not a dialogue turn."""
    if not isinstance(obj, dict):
        return None
    products = obj.get("products", [])
    header = obj.get("header")
    if not isinstance(products, list) or not all(isinstance(s, str) for s in products):
        return None
    labels = {label.strip().casefold() for label in products}
    if isinstance(header, str) and header.strip():
        labels.add(header.strip().casefold())
    title = _text(obj.get("title"))
    if not title or not labels or not labels <= _GEMINI_LABELS:
        return None
    stamp = _time(obj.get("time"))
    node = {
        "id": "activity",
        "parent": None,
        "children": [],
        "message_id": None,
        "role": "activity",
        "created_at": stamp,
        "text": title,
        "raw": obj,
        "active": True,
        "visible": True,
        "attachments": [],
    }
    return {
        "id": "gemini:activity-" + digest,
        "title": "Gemini Apps activity",
        "updated_at": stamp,
        "current_node": "activity",
        "nodes": [node],
        "coverage": {
            "gemini_activity_records": 1,
            "gemini_prompt_title_records": int(title.startswith("Prompted ")),
            "gemini_records_without_timestamp": int(stamp is None),
        },
        "warnings": [],
    }
