"""Explicit Markdown-file/notes-ZIP indexing. Never traverses a user's folders."""

import posixpath
import re
import unicodedata
import zipfile
from collections import Counter
from hashlib import sha256
from pathlib import PurePosixPath
from urllib.parse import unquote

from .attachments import attachment_coverage, coverage_member_names
from .database import VaultError

MAX_NOTE_BYTES = 8 * 1024**2
MAX_MEMBER_DIAGNOSTICS = 200
MAX_EMBED_REFERENCES = 1000
_IGNORED = {".obsidian", ".git", ".trash", "__macosx"}
_SCHEME = re.compile(r"^[A-Za-z][A-Za-z0-9+.-]*:")
_WIKI = re.compile(r"!\[\[([^\[\]\r\n]{1,2048})\]\]")
_INLINE = re.compile(
    r"!\[[^\[\]\r\n]{0,2048}\]\([ \t]{0,64}(?:<([^<>\r\n]{1,2048})>|([^\s()]{1,2048}))(?:[ \t]{1,64}[^)\r\n]{0,2048})?\)"
)


def logical_path(value):
    if (
        not isinstance(value, str)
        or not 1 <= len(value) <= 1024
        or "\\" in value
        or ":" in value
    ):
        return None
    parts = value.split("/")
    if any(part in ("", ".", "..") for part in parts) or any(
        unicodedata.category(char) in {"Cc", "Cf", "Cs", "Zl", "Zp"} for char in value
    ):
        return None
    return unicodedata.normalize("NFC", value)


def validate_scope(data, name):
    """Require the owner-selected source type; inspect names without extracting."""
    data.seek(0)
    try:
        if zipfile.is_zipfile(data):
            if PurePosixPath(name).suffix.casefold() != ".zip":
                raise VaultError(
                    "Select an explicitly named ZIP of Markdown notes, or a plain .md file."
                )
            with zipfile.ZipFile(data) as archive:
                if not any(
                    not entry.is_dir() and entry.filename.casefold().endswith(".md")
                    for entry in archive.infolist()
                ):
                    raise VaultError(
                        "This ZIP contains no .md notes. Choose a Markdown notes ZIP explicitly."
                    )
        elif PurePosixPath(name).suffix.casefold() != ".md":
            raise VaultError(
                "Choose a UTF-8 .md file or an explicitly selected ZIP of Markdown notes."
            )
    except (zipfile.BadZipFile, ValueError, NotImplementedError) as exc:
        raise VaultError("Could not inspect this Markdown source archive.") from exc
    finally:
        data.seek(0)


def _embeds(text, path):
    references, attachments = [], []
    ignored = 0
    # Interpret only simple embed references; fenced examples remain literal text.
    fence = None
    visible = []
    for line in text.splitlines(keepends=True):
        marker = re.match(r"^ {0,3}(`{3,}|~{3,})", line)
        if marker:
            if fence is None:
                fence = marker[1][0]
            elif marker[1][0] == fence:
                fence = None
            continue
        if fence is None:
            visible.append(line)
    body = "".join(visible)
    detected = processed = cursor = 0
    # Bound both failed and successful parse attempts, including malformed input.
    while processed < MAX_EMBED_REFERENCES:
        start = body.find("![", cursor)
        if start < 0:
            break
        processed += 1
        cursor = start + 2
        match = _WIKI.match(body, start)
        kind = "wiki" if match else "markdown"
        match = match or _INLINE.match(body, start)
        if not match:
            continue
        original = match[1] if kind == "wiki" else match[1] or match[2]
        detected += 1
        target = unquote(original.split("|", 1)[0].split("#", 1)[0])
        remote = bool(_SCHEME.match(target)) or target.startswith("//")
        resolved = None
        if target and not remote and not target.startswith(("/", "\\")):
            joined = (
                target
                if kind == "wiki"
                else posixpath.join(posixpath.dirname(path), target)
            )
            resolved = logical_path(posixpath.normpath(joined))
        if resolved:
            attachments.append(resolved)
        else:
            ignored += 1
        references.append(
            {
                "syntax": kind,
                "original": original,
                "archive_path": resolved,
                "external": remote,
            }
        )
    return (
        references,
        list(dict.fromkeys(attachments)),
        ignored,
        processed - detected,
        max(0, body.count("![") - processed),
    )


def note_object(data, original_path):
    path = logical_path(original_path)
    if path is None:
        raise ValueError("Unsafe note path")
    # No replacement decoding: unsupported encodings stay in the original capture.
    text = data.decode("utf-8")
    references, attachments, ignored, unparsed, omitted = _embeds(text, path)
    return {
        "logical_path": path,
        "original_path": original_path,
        "text": text,
        "sha256": sha256(data).hexdigest(),
        "byte_size": len(data),
        "utf8_bom": data.startswith(b"\xef\xbb\xbf"),
        "embed_references": references,
        "attachment_refs": attachments,
        "unresolved_embeds": ignored,
        "unparsed_embed_markers": unparsed,
        "omitted_embed_references": omitted,
    }


def normalize_markdown(obj):
    path, text = obj["logical_path"], obj["text"]
    title = PurePosixPath(path).stem
    frontmatter = text.lstrip("\ufeff").startswith("---\n") or text.lstrip(
        "\ufeff"
    ).startswith("---\r\n")
    in_frontmatter = frontmatter
    fence = None
    for index, line in enumerate(text.lstrip("\ufeff").splitlines()):
        if in_frontmatter:
            if index and line.strip() in ("---", "..."):
                in_frontmatter = False
            continue
        marker = re.match(r"^ {0,3}(`{3,}|~{3,})", line)
        if marker:
            fence = None if fence == marker[1][0] else marker[1][0]
            continue
        if fence is None and (heading := re.match(r"^ {0,3}#\s+(.+?)\s*#*\s*$", line)):
            title = heading[1][:300]
            break
    return {
        "id": "markdown:" + path,
        "title": title,
        "updated_at": None,
        "current_node": "note",
        "nodes": [
            {
                "id": "note",
                "parent": None,
                "children": [],
                "message_id": None,
                "role": "note",
                "created_at": None,
                "text": text,
                "raw": obj,
                "active": True,
                "visible": True,
                "attachments": obj["attachment_refs"],
            }
        ],
        "warnings": [],
        "coverage": {
            "markdown_notes": 1,
            "markdown_source_bytes": obj["byte_size"],
            "markdown_literal_frontmatter": int(frontmatter),
            "markdown_embed_references": len(obj["embed_references"]),
            "markdown_unresolved_embeds": obj["unresolved_embeds"],
            "markdown_unparsed_embed_markers": obj["unparsed_embed_markers"],
            "markdown_omitted_embed_references": obj["omitted_embed_references"],
        },
    }


def index_notes(reader, size, name, budget, report, store, issue):
    """Index bounded individual notes; the caller already captured exact bytes."""
    report["markdown_member_counts"] = Counter()
    report["member_diagnostics"] = []
    report["member_diagnostics_omitted"] = 0
    refs = []

    def diagnostic(member, status, byte_size, embeds=0):
        report["markdown_member_counts"][status] += 1
        if len(report["member_diagnostics"]) < MAX_MEMBER_DIAGNOSTICS:
            report["member_diagnostics"].append(
                {
                    "member": member,
                    "status": status,
                    "bytes": byte_size,
                    "indexed_notes": int(status == "indexed"),
                    "embed_references": embeds,
                }
            )
        else:
            report["member_diagnostics_omitted"] += 1

    def index_one(stream, member, byte_size, ordinal):
        nonlocal budget
        if byte_size > MAX_NOTE_BYTES:
            issue(report, "markdown_note_size_limit", member)
            diagnostic(member, "note_size_limit", byte_size)
            return
        if byte_size > budget:
            issue(report, "index_byte_budget_exceeded", member)
            diagnostic(member, "index_budget", byte_size)
            return
        budget -= byte_size
        data = stream.read(MAX_NOTE_BYTES + 1)
        if len(data) != byte_size or len(data) > MAX_NOTE_BYTES:
            raise zipfile.BadZipFile("Markdown note size mismatch")
        report["indexed_members"] += 1
        try:
            obj = note_object(data, member)
        except UnicodeDecodeError:
            issue(report, "markdown_invalid_utf8", member)
            diagnostic(member, "invalid_utf8", byte_size)
            return
        store(obj, member, ordinal)
        refs.extend(obj["attachment_refs"])
        report["fully_parsed_members"] += 1
        diagnostic(member, "indexed", byte_size, len(obj["embed_references"]))

    names = []
    original_names = {}
    if not zipfile.is_zipfile(reader):
        reader.seek(0)
        if logical_path(name) is None:
            issue(report, "markdown_unsafe_member_path", name)
            diagnostic(name, "unsafe_path", size)
        else:
            index_one(reader, name, size, 0)
    else:
        reader.seek(0)
        with zipfile.ZipFile(reader) as archive:
            files = [entry for entry in archive.infolist() if not entry.is_dir()]
            report["members"] = len(files)
            regular = set(coverage_member_names(files))
            aliases = Counter(
                unicodedata.normalize("NFC", entry.orig_filename).casefold()
                for entry in files
            )
            for ordinal, entry in enumerate(files):
                path = logical_path(entry.orig_filename)
                if path is None or entry.orig_filename != entry.filename:
                    status = "unsafe_path"
                elif (
                    aliases[
                        unicodedata.normalize("NFC", entry.orig_filename).casefold()
                    ]
                    > 1
                ):
                    status = "ambiguous_path"
                elif entry.filename not in regular or entry.flag_bits & 1:
                    status = "unsupported_entry"
                elif any(part.casefold() in _IGNORED for part in path.split("/")):
                    status = "configuration_unindexed"
                elif not path.casefold().endswith(".md"):
                    names.append(path)
                    original_names[path] = entry.orig_filename
                    status = "attachment_unindexed"
                else:
                    names.append(path)
                    original_names[path] = entry.orig_filename
                    try:
                        with archive.open(entry) as stream:
                            index_one(
                                stream, entry.orig_filename, entry.file_size, ordinal
                            )
                    except (
                        zipfile.BadZipFile,
                        RuntimeError,
                        NotImplementedError,
                        OSError,
                        EOFError,
                    ):
                        issue(report, "markdown_unreadable_member", entry.orig_filename)
                        diagnostic(entry.orig_filename, "unreadable", entry.file_size)
                    continue
                issue(report, "markdown_" + status, entry.orig_filename)
                diagnostic(entry.orig_filename, status, entry.file_size)
    attachments = attachment_coverage(refs, names)
    for represented in attachments["represented"]:
        represented["member"] = original_names.get(
            represented["member"], represented["member"]
        )
    report["attachments"] = {key: len(items) for key, items in attachments.items()}
    report["attachment_examples"] = {
        key: items[:15] for key, items in attachments.items()
    }
    return report
