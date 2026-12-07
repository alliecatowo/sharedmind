"""Select exact, current evidence from one hosted project using the on-device model."""

import http.client
import json
import os
import re
import sys
from dataclasses import dataclass
from uuid import UUID

from .bank_answers import apple_choices
from .database import VaultError
from .local_reply import HOSTS_BY_ENVIRONMENT, _read_secret

PROJECT_TOKEN_ENV = "SHAREDMIND_PROJECT_TOKEN"
PROTOCOL = "2025-03-26"
MAX_PAGES = 6
MAX_ENTRIES = 32
MAX_CHARACTERS = 32_000
MAX_RESPONSE_BYTES = 512 * 1024
PASSAGE_LENGTH = 1_200
PACKET_CHARACTERS = 4_800


class ProjectReader:
    def __init__(self, environment, token):
        self.host = HOSTS_BY_ENVIRONMENT.get(environment)
        if self.host is None:
            raise VaultError(
                "Choose the production or staging SharedMind project reader."
            )
        if not isinstance(token, str) or not re.fullmatch(
            r"smpr_[A-Za-z0-9_-]{43}", token
        ):
            raise VaultError("Enter a current SharedMind project reader key.")
        self.origin = "https://" + self.host
        self._token = token

    def _request(self, method, params, *, notification=False):
        packet = {"jsonrpc": "2.0", "method": method, "params": params}
        if not notification:
            packet["id"] = 1
        # A direct TLS connection to the selected allowlisted host. Never forward the
        # key to a redirect, environment proxy or origin supplied by a project entry.
        connection = http.client.HTTPSConnection(self.host, timeout=15)
        try:
            connection.request(
                "POST",
                "/project-mcp",
                json.dumps(packet),
                {
                    "Authorization": "Bearer " + self._token,
                    "Content-Type": "application/json",
                    "Accept": "application/json, text/event-stream",
                    "MCP-Protocol-Version": PROTOCOL,
                    "User-Agent": "SharedMind-Vault/0.6 (project reader)",
                },
            )
            response = connection.getresponse()
            if response.status in (401, 403):
                raise VaultError(
                    "Project access was denied. The reader key may be expired or revoked."
                )
            if notification:
                if response.status != 202:
                    raise VaultError(
                        "SharedMind did not acknowledge the initialized project reader."
                    )
                return
            if response.status != 200:
                raise VaultError(
                    "The SharedMind project reader is unavailable. Ask again when it is reachable."
                )
            raw = response.read(MAX_RESPONSE_BYTES + 1)
        except (OSError, http.client.HTTPException) as error:
            raise VaultError(
                "Could not reach the selected SharedMind project reader."
            ) from error
        finally:
            connection.close()
        if len(raw) > MAX_RESPONSE_BYTES:
            raise VaultError("The project reader response is too large.")
        try:
            reply = json.loads(raw)
        except (ValueError, UnicodeError, RecursionError) as error:
            raise VaultError(
                "The project reader returned an unreadable response."
            ) from error
        if (
            not isinstance(reply, dict)
            or reply.get("jsonrpc") != "2.0"
            or reply.get("id") != 1
        ):
            raise VaultError("The project reader returned an incomplete response.")
        result = reply.get("result")
        if not isinstance(result, dict) or result.get("isError") or "error" in reply:
            raise VaultError(
                "Project access or content changed. Check the key and repeat the question."
            )
        return result

    def initialize(self):
        result = self._request(
            "initialize",
            {
                "protocolVersion": PROTOCOL,
                "capabilities": {},
                "clientInfo": {"name": "sharedmind-vault", "version": "1"},
            },
        )
        if result.get("protocolVersion") != PROTOCOL:
            raise VaultError(
                "The project reader and this Vault use different protocol versions."
            )
        self._request("notifications/initialized", {}, notification=True)

    def page(self, cursor):
        result = self._request(
            "tools/call",
            {
                "name": "get_project_context",
                "arguments": {"cursor": cursor} if cursor else {},
            },
        )
        return result.get("structuredContent")


def _uuid(value):
    return isinstance(value, str) and len(value) == 36 and str(UUID(value)) == value


def _valid_person(person):
    return person is None or (
        isinstance(person, dict)
        and set(person) == {"agentId", "handle", "displayName"}
        and _uuid(person["agentId"])
        and isinstance(person["handle"], str)
        and isinstance(person["displayName"], str)
    )


def _positive_integer(value):
    return type(value) is int and value > 0


def _valid_entry(entry):
    return (
        isinstance(entry, dict)
        and _uuid(entry["id"])
        and entry["kind"] in ("note", "brief", "decision", "task")
        and isinstance(entry["text"], str)
        and 0 < len(entry["text"]) <= 8_000
        and _positive_integer(entry["version"])
        and _valid_person(entry["author"])
        and _valid_person(entry["updatedBy"])
    )


def _valid_cursor(page, previous):
    cursor = page["nextCursor"]
    if cursor is None:
        return page["omittedCount"] == 0
    return (
        bool(page["entries"])
        and page["omittedCount"] > 0
        and isinstance(cursor, dict)
        and set(cursor) == {"beforeRevision", "atRevision"}
        and _positive_integer(cursor["atRevision"])
        and cursor["atRevision"] == page["revision"]
        and _positive_integer(cursor["beforeRevision"])
        and cursor["beforeRevision"] <= page["revision"]
        and (previous is None or cursor["beforeRevision"] < previous["beforeRevision"])
    )


def _page(reader, cursor):
    page = reader.page(cursor)
    try:
        valid = (
            isinstance(page, dict)
            and _uuid(page["projectId"])
            and page["role"] == "viewer"
            and isinstance(page["title"], str)
            and _positive_integer(page["revision"])
            and type(page["omittedCount"]) is int
            and page["omittedCount"] >= 0
            and isinstance(page["entries"], list)
            and len(page["entries"]) <= 12
            and all(_valid_entry(entry) for entry in page["entries"])
            and _valid_cursor(page, cursor)
        )
    except (KeyError, ValueError, TypeError):
        valid = False
    if not valid:
        raise VaultError("The project reader returned an invalid handoff page.")
    return page


@dataclass(frozen=True, slots=True)
class Passage:
    entry: dict
    wording: str
    cursor: dict | None


def _passages(entry, cursor):
    text = entry["text"]
    start = 0
    while start < len(text):
        end = min(start + PASSAGE_LENGTH, len(text))
        if end < len(text):
            space = text.rfind(" ", start + PASSAGE_LENGTH // 2, end)
            if space >= 0:
                end = space
        yield Passage(entry, text[start:end], cursor)
        if end == len(text):
            return
        # Preserve a sentence that crosses a window boundary.
        start = end - 100


def _shortlist(passages, question, choose):
    packets, batch, size = [], [], 0
    for passage in passages:
        if batch and (
            len(batch) == 8 or size + len(passage.wording) > PACKET_CHARACTERS
        ):
            packets.append(batch)
            batch, size = [], 0
        batch.append(passage)
        size += len(passage.wording)
    if batch:
        packets.append(batch)
    requests = [
        {
            "question": question,
            "verifySupport": True,
            "entries": [
                {"title": p.entry["kind"], "wording": p.wording} for p in packet
            ],
        }
        for packet in packets
    ]
    selected = []
    for packet, number in zip(packets, choose(requests), strict=True):
        if type(number) is not int or not 0 <= number <= len(packet):
            raise VaultError("The on-device model selected an unknown source.")
        if number:
            selected.append(packet[number - 1])
    return selected


def ask_project(reader, question, *, choose=apple_choices):
    question = question.strip() if isinstance(question, str) else ""
    if not 1 <= len(question) <= 800:
        raise VaultError("Enter a project question of 1–800 characters.")
    reader.initialize()
    first = page = _page(reader, None)
    total = len(first["entries"]) + first["omittedCount"]
    passages, seen, characters = [], set(), 0
    cursor = None
    for page_number in range(1, MAX_PAGES + 1):
        if (page["projectId"], page["revision"]) != (
            first["projectId"],
            first["revision"],
        ):
            raise VaultError(
                "The project changed during the read. Repeat the question."
            )
        if len(seen) + len(page["entries"]) + page["omittedCount"] != total:
            raise VaultError("The project reader returned inconsistent pagination.")
        for entry in page["entries"]:
            if entry["id"] in seen:
                raise VaultError("The project reader repeated an entry.")
            if (
                len(seen) >= MAX_ENTRIES
                or characters + len(entry["text"]) > MAX_CHARACTERS
            ):
                break
            seen.add(entry["id"])
            characters += len(entry["text"])
            passages.extend(_passages(entry, cursor))
        else:
            cursor = page["nextCursor"]
            if (
                cursor
                and len(seen) < MAX_ENTRIES
                and characters < MAX_CHARACTERS
                and page_number < MAX_PAGES
            ):
                page = _page(reader, cursor)
                continue
        break

    selected = _shortlist(passages, question, choose) if passages else []
    while len(selected) > 1:
        selected = _shortlist(selected, question, choose)
    source = selected[0] if selected else None
    # Recheck permission after inference, on the source page if the model chose one.
    current = _page(reader, source.cursor if source else None)
    if (current["projectId"], current["revision"]) != (
        first["projectId"],
        first["revision"],
    ):
        raise VaultError("The project changed during selection. Repeat the question.")
    result = {
        "status": "selected" if source else "insufficient_evidence",
        "engine": "apple",
        "projectId": current["projectId"],
        "revision": current["revision"],
        "coverage": {
            "entriesRead": len(seen),
            "totalEntries": total,
            "omittedEntries": total - len(seen),
        },
    }
    if source:
        entry = next(
            (e for e in current["entries"] if e["id"] == source.entry["id"]), None
        )
        if entry != source.entry:
            raise VaultError("The selected source changed. Repeat the question.")
        result["citation"] = {
            "entryId": entry["id"],
            "version": entry["version"],
            "author": entry["author"],
            "updatedBy": entry["updatedBy"],
            "wording": source.wording,
            "url": f"{reader.origin}/projects/?id={current['projectId']}#entry-{entry['id']}",
        }
    return result


def run_project_ask(args):
    # Keep the reader credential out of arguments, command history and child
    # processes such as Swift. The parent shell's environment is unaffected.
    key = os.environ.pop(PROJECT_TOKEN_ENV, None)
    if key is None:
        key = _read_secret("SharedMind project reader key: ")
    question = args.question
    if question is None:
        if sys.stdin.isatty():
            print("Project question: ", end="", flush=True, file=sys.stderr)
        question = sys.stdin.readline(802)
    result = ask_project(ProjectReader(args.environment, key), question)
    # ASCII escaping preserves the original evidence while keeping control
    # characters, bidi marks and terminal escape sequences inert in stdout.
    print(json.dumps(result, ensure_ascii=True, indent=2))
    return 0
