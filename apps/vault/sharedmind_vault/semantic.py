"""Rank the exact wording of one bank with Apple's local English sentence embedding."""

import math
from contextlib import closing

from .apple_model import adapter
from .banks import _wording_digest
from .database import VaultError

_MAX_ENTRIES = 1500
_MAX_CHARACTERS = 3_000_000
_PAGE_CHARS = 64_000  # Stays below the 1 MiB input cap even for non-BMP JSON escapes.
_PAGE_SIZE = 64


def _pages(reader):
    after = ""
    total = count = 0
    while True:
        page = []
        size = 0
        with closing(
            reader._rows("AND e.candidate>?", (after,), limit=_PAGE_SIZE)
        ) as rows:
            for row in rows:
                entry = row["title"] + ". " + row["text"]
                if page and size + len(entry) > _PAGE_CHARS:
                    break
                reader._checked_summary(row)
                total += len(entry)
                count += 1
                if count > _MAX_ENTRIES or total > _MAX_CHARACTERS:
                    raise VaultError(
                        "Semantic lookup supports up to 1,500 entries and 3 million characters per bank. Choose a smaller bank or use keyword lookup."
                    )
                after = row["candidate"]
                page.append((after, row["wording_sha256"], entry))
                size += len(entry)
        if not page:
            return
        # Release the SQL read before inference so the owner can still edit the bank.
        yield page


def _scores(reply, size):
    if not isinstance(reply, dict) or reply.get("available") is not True:
        raise VaultError(
            "An installed Apple English sentence embedding is required for this lookup."
        )
    scores = reply.get("similarities")
    if (
        not isinstance(scores, list)
        or len(scores) != size
        or any(
            score is not None
            and (
                type(score) not in (int, float)
                or not math.isfinite(score)
                or not -1 <= score <= 1
            )
            for score in scores
        )
    ):
        raise VaultError("The local embedding service returned an invalid ranking.")
    return scores


def semantic_options(reader, question, limit, *, open_adapter=adapter):
    if (
        not isinstance(question, str)
        or not 1 <= len(question.strip()) <= 800
        or not 1 <= limit <= 8
    ):
        raise VaultError("Use a question of 1–800 characters and a shortlist of 1–8.")
    scored = []
    with open_adapter("rank_memories.swift") as rank:
        for page in _pages(reader):
            [reply] = rank(
                [{"question": question, "entries": [row[2] for row in page]}]
            )
            for (candidate, digest, _), similarity in zip(
                page, _scores(reply, len(page)), strict=True
            ):
                if similarity is not None:
                    scored.append((-similarity, candidate, digest))
    options = []
    budget = 7500

    for _, candidate, digest in sorted(scored):
        memory = reader.read(candidate)["memory"]
        if _wording_digest(memory["title"], memory["text"]) != digest:
            raise VaultError("A memory changed during ranking. Repeat the lookup.")
        size = len(memory["title"]) + len(memory["text"])
        if size > budget:
            continue
        options.append(memory)
        budget -= size
        if len(options) == limit:
            break
    return options
