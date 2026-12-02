"""Answer from a single owner-selected bank, and recheck access before returning wording."""

import json
import math
import platform
import re
import subprocess
import tempfile
import unicodedata
from collections import Counter
from contextlib import closing
from importlib.resources import as_file, files
from pathlib import Path

from .bank_mcp import BankReader
from .banks import _get_bank
from .database import VaultError
from .review import candidate_evidence

_STOP = frozenset(
    [
        "a",
        "an",
        "and",
        "are",
        "as",
        "at",
        "be",
        "by",
        "can",
        "did",
        "do",
        "does",
        "for",
        "from",
        "how",
        "i",
        "in",
        "is",
        "it",
        "me",
        "my",
        "of",
        "on",
        "or",
        "our",
        "should",
        "the",
        "their",
        "this",
        "to",
        "use",
        "was",
        "we",
        "what",
        "when",
        "where",
        "which",
        "who",
        "with",
        "would",
        "you",
        "your",
    ]
)


def _tokens(t):
    return set(re.findall(r"[^\W_]+", unicodedata.normalize("NFKC", t).casefold()))


def ranked_options(reader, question, limit):
    if (
        not isinstance(question, str)
        or not 1 <= len(question.strip()) <= 800
        or not 1 <= limit <= 8
    ):
        raise VaultError("Use a question of 1–800 characters and a shortlist of 1–8.")
    terms = _tokens(question) - _STOP
    if not terms:
        return []
    frequencies = Counter()
    matches = []
    count = 0
    with closing(reader._rows()) as rows:
        for row in rows:
            count += 1
            title = terms & _tokens(row["title"])
            body = terms & _tokens(row["text"])
            if title or body:
                frequencies.update(title | body)
                matches.append((row["candidate"], title, body))

    def rank(item):
        candidate, title, body = item
        score = sum(
            math.log1p((count + 0.5) / (frequencies[t] + 0.5)) * (1 + 2 * (t in title))
            for t in title | body
        )
        return (-score, candidate)

    options = []
    budget = 7500
    for candidate, _, _ in sorted(matches, key=rank):
        memory = reader.read(candidate)["memory"]
        length = len(memory["title"]) + len(memory["text"])
        if length > budget:
            continue
        options.append(memory)
        budget -= length
        if len(options) == limit:
            break
    return options


def apple_choices(requests, *, timeout=120):
    """Compile the bundled adapter in a private temporary folder; only stdin carries selected wording."""
    if platform.system() != "Darwin" or not Path("/usr/bin/xcrun").is_file():
        raise VaultError(
            "Apple on-device selection requires a Mac with Foundation Models and the Swift command-line tools."
        )
    if subprocess.run(
        ["/usr/bin/xcode-select", "-p"], capture_output=True, check=False, timeout=10
    ).returncode:
        raise VaultError(
            "The Swift command-line tools are required for Apple on-device selection."
        )
    source = files("sharedmind_vault").joinpath("native", "select_memory.swift")
    try:
        with (
            tempfile.TemporaryDirectory(prefix="sharedmind-selector-") as directory,
            as_file(source) as swift,
        ):
            binary = Path(directory) / "selector"
            compiled = subprocess.run(
                [
                    "/usr/bin/xcrun",
                    "swiftc",
                    "-parse-as-library",
                    str(swift),
                    "-o",
                    str(binary),
                ],
                capture_output=True,
                check=False,
                timeout=90,
            )
            if compiled.returncode:
                raise VaultError(
                    "This Swift SDK could not build the local Foundation Models adapter. Use a macOS 26 or newer SDK."
                )
            packet = json.dumps(
                requests, ensure_ascii=True, separators=(",", ":")
            ).encode()
            if len(packet) > 1024**2:
                raise VaultError("This local model batch is too large.")
            response = subprocess.run(
                [str(binary)],
                input=packet,
                capture_output=True,
                check=False,
                timeout=timeout,
            )
            if response.returncode:
                raise VaultError("The on-device selection process could not complete.")
            choices = json.loads(response.stdout)
    except subprocess.TimeoutExpired as error:
        raise VaultError("On-device selection timed out.") from error
    if not isinstance(choices, list) or len(choices) != len(requests):
        raise VaultError("The on-device selection result was incomplete.")
    numbers = []
    for query, choice in zip(requests, choices, strict=True):
        if not isinstance(choice, dict) or choice.get("status") != "ok":
            raise VaultError(
                "The local system model is unavailable or could not answer this question."
            )
        n = choice.get("selection")
        if type(n) is not int or not 0 <= n <= len(query["entries"]):
            raise VaultError("The system model selected an unknown entry.")
        numbers.append(n)
    return numbers


def ask_bank(
    db, account, name, question, engine="lookup", limit=5, *, choose=apple_choices
):
    if engine not in ("lookup", "apple"):
        raise VaultError("Choose lookup or the Apple on-device model.")
    reader = BankReader(db, account, _get_bank(db, account, name)["id"])
    options = ranked_options(reader, question, limit)
    if not options:
        return {"status": "no_matching_words", "engine": engine, "memories": []}
    if engine == "apple":
        packet = {
            "question": question,
            "entries": [{"title": o["title"], "wording": o["text"]} for o in options],
        }
        [selection] = choose([packet])
        if type(selection) is not int or not 0 <= selection <= len(options):
            raise VaultError("The selector returned an unknown entry.")
        if not selection:
            return {"status": "insufficient_evidence", "engine": engine, "memories": []}
        options = [options[selection - 1]]
    verified = []
    # Take a fresh read snapshot after inference, so edits or revocations before
    # this final authorization remove the old wording from the answer.
    db.execute("BEGIN")
    try:
        for presented in options:
            current = reader.read(presented["id"])["memory"]
            if current != presented:
                raise VaultError("The approved note changed. Repeat the lookup.")
            candidate_evidence(db, account, current["id"])
            verified.append(current)
    finally:
        db.rollback()
    return {
        "status": "selected" if engine == "apple" else "matching_memories",
        "engine": engine,
        "memories": verified,
    }
