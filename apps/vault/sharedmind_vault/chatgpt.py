"""Loss-aware ChatGPT export normalization; never reads files or contacts a service.

The index is a convenience view. ``raw`` retains each complete mapping entry, and
the importer independently retains the exact original archive. No visibility or
active-branch flag filters nodes or searchable supported text here.
"""

from __future__ import annotations

import hashlib
import json
import math
from collections import Counter, defaultdict
from datetime import UTC, datetime
from decimal import Decimal
from typing import Any

MAX_WARNINGS = 24
MAX_WARNING_LENGTH = 240


def _json_safe(value: Any, coverage: Counter) -> Any:
    """Preserve Decimal precision without introducing binary-float rounding."""
    if value is None or isinstance(value, (str, bool, int)):
        return value
    if isinstance(value, Decimal):
        coverage["decimal_values"] += 1
        # Avoid allocating an enormous Python integer for a hostile exponent.
        return (
            int(value)
            if value.is_finite()
            and value.adjusted() <= 1000
            and value == value.to_integral_value()
            else str(value)
        )
    if isinstance(value, float):
        if math.isfinite(value):
            return value
        coverage["unsupported_raw_values"] += 1
        return str(value)
    if isinstance(value, datetime):
        coverage["datetime_values"] += 1
        return value.isoformat()
    if isinstance(value, dict):
        return {str(key): _json_safe(item, coverage) for key, item in value.items()}
    if isinstance(value, (list, tuple)):
        return [_json_safe(item, coverage) for item in value]
    coverage["unsupported_raw_values"] += 1
    return str(value)


def _identifier(value: Any) -> str | None:
    return value if isinstance(value, str) and value.strip() else None


def _timestamp(value: Any, coverage: Counter) -> str | None:
    if value is None:
        return None
    try:
        if isinstance(value, bool):
            raise TypeError("boolean timestamp")
        if isinstance(value, (int, float, Decimal)):
            parsed = datetime.fromtimestamp(float(value), tz=UTC)
        elif isinstance(value, datetime):
            parsed = value
        elif isinstance(value, str):
            parsed = datetime.fromisoformat(value)
        else:
            raise TypeError("unsupported timestamp")
        if parsed.tzinfo is None:
            coverage["naive_timestamps"] += 1
            parsed = parsed.replace(tzinfo=UTC)
        return parsed.astimezone(UTC).isoformat().replace("+00:00", "Z")
    except (ValueError, TypeError, OverflowError, OSError):
        coverage["malformed_timestamps"] += 1
        return None


def _text(message: dict, coverage: Counter) -> str:
    content = message.get("content")
    if content is None:
        return ""
    if isinstance(content, str):
        coverage["nonstandard_content"] += 1
        return content
    if not isinstance(content, dict):
        coverage["unsupported_content"] += 1
        return ""
    content_type = content.get("content_type")
    if content_type is not None and content_type not in (
        "text",
        "multimodal_text",
        "code",
        "execution_output",
    ):
        coverage["unsupported_content_types"] += 1
    text: list[str] = []
    parts = content.get("parts")
    if isinstance(parts, list):
        for part in parts:
            if isinstance(part, str):
                text.append(part)
                coverage["text_parts"] += 1
            elif isinstance(part, dict) and isinstance(part.get("text"), str):
                text.append(part["text"])
                coverage["text_parts"] += 1
            else:
                # A media/object part remains in raw even if there is no text.
                coverage["unsupported_content_parts"] += 1
    elif parts is not None:
        coverage["malformed_content_parts"] += 1
    if isinstance(content.get("text"), str):
        text.append(content["text"])
        coverage["text_parts"] += 1
    elif "text" in content and content["text"] is not None:
        coverage["malformed_content_parts"] += 1
    if not text and parts is None and not isinstance(content.get("text"), str):
        coverage["unsupported_content"] += 1
    return "\n".join(text)


_REF_KEYS = {
    "asset_pointer",
    "audio_asset_pointer",
    "image_asset_pointer",
    "video_asset_pointer",
    "file_id",
    "fileId",
    "file_uuid",
    "attachment_id",
    "video_id",
}


def _attachments(message: dict, coverage: Counter) -> list[str]:
    """Find explicit provider references, not filenames or arbitrary chat links."""
    refs: list[str] = []
    seen: set[str] = set()
    stack: list[tuple[Any, str]] = [(message, "")]
    while stack:
        value, context = stack.pop()
        if isinstance(value, dict):
            if context == "attachments" and not any(
                _identifier(value.get(key)) for key in ("id", *_REF_KEYS)
            ):
                coverage["attachments_missing_refs"] += 1
            # Reverse the stack additions to retain source encounter order.
            children: list[tuple[Any, str]] = []
            for key, item in value.items():
                is_ref = (
                    key in _REF_KEYS
                    or (key == "id" and context == "attachments")
                    or (key == "url" and context == "image_url")
                )
                if is_ref:
                    ref = _identifier(item)
                    if ref:
                        if ref not in seen:
                            refs.append(ref)
                            seen.add(ref)
                    elif item is not None:
                        coverage["attachments_missing_refs"] += 1
                if isinstance(item, (dict, list)):
                    children.append((item, key))
            stack.extend(reversed(children))
        elif isinstance(value, list):
            for item in reversed(value):
                if context == "attachments" and not isinstance(item, dict):
                    ref = _identifier(item)
                    if ref and ref not in seen:
                        refs.append(ref)
                        seen.add(ref)
                    elif not ref:
                        coverage["attachments_missing_refs"] += 1
                else:
                    stack.append((item, context))
    coverage["attachment_refs"] += len(refs)
    return refs


def normalize_conversation(obj: Any) -> dict | None:
    """Normalize an indexable export conversation without mutating the input.

    ``nodes`` is an ordered list, so duplicate declared node/message IDs cannot
    overwrite other entries. Mapping keys are canonical node IDs; absent or
    malformed keys get collision-free local IDs, with originals retained in raw.
    A malformed top-level object/mapping returns None for the caller's coverage
    ledger. This function cannot detect duplicate conversation IDs across calls.
    """
    if not isinstance(obj, dict):
        return None
    mapping = obj.get("mapping")
    if not isinstance(mapping, (dict, list)) or not mapping:
        return None
    coverage: Counter = Counter(
        {
            "mapping_entries": len(mapping),
            "normalized_nodes": 0,
            "dropped_nodes": 0,
            "malformed_nodes": 0,
            "unsupported_content": 0,
            "unsupported_content_parts": 0,
            "malformed_content_parts": 0,
            "missing_refs": 0,
            "ambiguous_refs": 0,
            "attachments_missing_refs": 0,
            "attachment_refs": 0,
            "duplicate_node_ids": 0,
            "duplicate_message_ids": 0,
        }
    )
    warnings: list[str] = []

    def warn(message: str) -> None:
        if len(warnings) < MAX_WARNINGS - 1:
            warnings.append(message[:MAX_WARNING_LENGTH])
        else:
            coverage["suppressed_warnings"] += 1

    if isinstance(mapping, list):
        coverage["nonstandard_mapping"] += 1
        warn(
            "mapping is a list; retained every entry with a deterministic local node ID."
        )
        entries = [(None, value) for value in mapping]
    else:
        entries = list(mapping.items())
    existing_ids = {_identifier(key) for key, _ in entries} - {None}
    used_ids: set[str] = set()
    declared: dict[str, list[str]] = defaultdict(list)
    message_ids: set[str] = set()
    nodes: list[dict] = []

    for ordinal, (key, raw) in enumerate(entries, 1):
        raw_safe = _json_safe(raw, coverage)
        node = raw if isinstance(raw, dict) else {}
        node_id = _identifier(key)
        if not node_id or node_id in used_ids:
            coverage["missing_mapping_ids"] += 1
            node_id = f"local-node-{ordinal}"
            while node_id in existing_ids or node_id in used_ids:
                node_id += "-local"
        used_ids.add(node_id)
        declared_id = _identifier(node.get("id"))
        if declared_id:
            declared[declared_id].append(node_id)
            if declared_id != node_id:
                coverage["node_id_mismatches"] += 1
        else:
            coverage["missing_node_ids"] += 1
            if "id" in node:
                coverage["malformed_node_ids"] += 1
        if not isinstance(raw, dict):
            coverage["malformed_nodes"] += 1
        parent = _identifier(node.get("parent"))
        if node.get("parent") is not None and parent is None:
            coverage["malformed_parent_refs"] += 1
        children: list[str] = []
        raw_children = node.get("children", [])
        if isinstance(raw_children, list):
            for child in raw_children:
                child_id = _identifier(child)
                if child_id is None:
                    coverage["malformed_child_refs"] += 1
                else:
                    children.append(child_id)
        else:
            coverage["malformed_child_refs"] += 1
        raw_message = node.get("message")
        message = raw_message if isinstance(raw_message, dict) else {}
        if raw_message is None:
            coverage["nodes_without_message"] += 1
        elif not isinstance(raw_message, dict):
            coverage["malformed_messages"] += 1
        else:
            coverage["message_nodes"] += 1
        message_id = _identifier(message.get("id"))
        if message:
            if message_id:
                if message_id in message_ids:
                    coverage["duplicate_message_ids"] += 1
                message_ids.add(message_id)
            else:
                coverage["missing_message_ids"] += 1
        author = message.get("author")
        role = _identifier(author.get("role")) if isinstance(author, dict) else None
        if message and role is None:
            coverage["missing_roles"] += 1
        metadata = message.get("metadata")
        metadata = metadata if isinstance(metadata, dict) else {}
        hidden = metadata.get("is_visually_hidden_from_conversation", False)
        if not isinstance(hidden, bool):
            coverage["malformed_visibility"] += 1
        nodes.append(
            {
                "id": node_id,
                "parent": parent,
                "children": children,
                "message_id": message_id,
                "role": role,
                "created_at": _timestamp(message.get("create_time"), coverage),
                "text": _text(message, coverage),
                "raw": raw_safe,
                "active": False,
                "visible": isinstance(raw_message, dict) and hidden is False,
                "attachments": _attachments(message, coverage),
            }
        )

    coverage["normalized_nodes"] = len(nodes)
    by_id = {node["id"]: node for node in nodes}
    coverage["duplicate_node_ids"] = sum(len(ids) - 1 for ids in declared.values())

    def resolve(ref: str, *, count: bool = True) -> str | None:
        if ref in by_id:
            return ref
        matches = declared.get(ref, [])
        if len(matches) == 1:
            return matches[0]
        if len(matches) > 1 and count:
            coverage["ambiguous_refs"] += 1
        if count:
            coverage["missing_refs"] += 1
        return None

    # Check every graph edge, including off-branch edges. Do not infer/repair it.
    for node in nodes:
        for ref in ([node["parent"]] if node["parent"] is not None else []) + node[
            "children"
        ]:
            resolve(ref)
    current = _identifier(obj.get("current_node"))
    if current is None:
        coverage["missing_current_node"] += 1
        warn(
            "No valid current_node marker; all nodes retained without an inferred active branch."
        )
    else:
        key = resolve(current)
        seen: set[str] = set()
        while key is not None:
            if key in seen:
                coverage["active_path_loops"] += 1
                warn(
                    "Active branch contains a parent loop; stopped traversal without dropping nodes."
                )
                break
            seen.add(key)
            node = by_id[key]
            node["active"] = True
            key = (
                resolve(node["parent"], count=False)
                if node["parent"] is not None
                else None
            )

    identifier = _identifier(obj.get("id")) or _identifier(obj.get("conversation_id"))
    if identifier is None:
        coverage["missing_conversation_id"] += 1
        canonical = json.dumps(
            _json_safe(obj, Counter()),
            ensure_ascii=True,
            sort_keys=True,
            separators=(",", ":"),
        )
        identifier = (
            "local-conversation-"
            + hashlib.sha256(canonical.encode("utf-8")).hexdigest()
        )
        warn("Missing conversation ID; used a deterministic content-derived local ID.")
    title = obj.get("title")
    if not isinstance(title, str):
        title = "Untitled conversation"
        coverage["missing_titles"] += 1
    updated = _timestamp(obj.get("update_time"), coverage)
    noteworthy = {
        key: value
        for key, value in coverage.items()
        if value
        and key
        not in {
            "mapping_entries",
            "normalized_nodes",
            "message_nodes",
            "text_parts",
            "attachment_refs",
            "nodes_without_message",
        }
    }
    for key, value in sorted(noteworthy.items()):
        warn(
            f"{key}: {value}. Original values remain in raw/archive; indexed fields may be incomplete."
        )
    if coverage["suppressed_warnings"]:
        warnings.append(
            f"{coverage['suppressed_warnings']} further warning categories suppressed; inspect coverage counts."
        )
    return {
        "id": identifier,
        "title": title,
        "updated_at": updated,
        "current_node": current,
        "nodes": nodes,
        "warnings": warnings,
        "coverage": dict(coverage),
    }
