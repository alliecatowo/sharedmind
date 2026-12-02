"""Prepare and score an owner-led, offline historical interview."""

import argparse
import json
import re
import sys
from getpass import getpass
from itertools import pairwise
from pathlib import Path

from sqlcipher3 import dbapi2 as sql

from sharedmind_vault.database import VaultError, new_output, open_vault
from sharedmind_vault.interview import (
    load_study,
    public_questions,
    score_arms,
    verify_study,
)
from sharedmind_vault.query import search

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
        "did",
        "do",
        "does",
        "for",
        "from",
        "had",
        "has",
        "have",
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
        "s",
        "should",
        "that",
        "the",
        "their",
        "there",
        "they",
        "this",
        "to",
        "was",
        "we",
        "were",
        "what",
        "when",
        "where",
        "which",
        "who",
        "why",
        "will",
        "with",
        "would",
        "you",
        "your",
    ]
)


def _search_phrases(question):
    words = list(
        dict.fromkeys(
            term
            for term in re.findall(r"[^\W_]+", question.casefold())
            if term not in _STOP and len(term) > 1
        )
    )[:12]
    phrases = [" ".join(words)] if words else []
    phrases.extend(first + " " + second for first, second in pairwise(words))
    phrases.extend(sorted(words, key=len, reverse=True))
    return list(dict.fromkeys(phrases))


def _local_retrieval(db, account, questions, limit):
    result = []
    for question in questions:
        matches = {}
        for phrase in _search_phrases(question["question"]):
            for row in search(db, account, phrase, limit):
                matches.setdefault(
                    row["ref"],
                    {
                        "ref": row["ref"],
                        "title": row["title"],
                        "excerpt": row["excerpt"][:360],
                    },
                )
                if len(matches) >= limit:
                    break
            if len(matches) >= limit:
                break
        result.append({**question, "matches": list(matches.values())})
    return {"method": "local_active_visible_lexical", "questions": result}


def arguments(argv):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--vault",
        type=Path,
        help="Existing local Vault for retrieve, verify, or score.",
    )
    parser.add_argument(
        "--passphrase-stdin",
        action="store_true",
        help="Read one local unlock line from stdin.",
    )
    commands = parser.add_subparsers(dest="command", required=True)
    help_text = {
        "packet": "Emit only IDs and questions for all blinded arms.",
        "retrieve": "Find excerpts in one account of the local Vault using only the questions.",
        "verify": "Recheck owner-pinned answer sources against the local Vault.",
        "score": "Read anonymous response files and score them against the verified answer key.",
    }
    for command, summary in help_text.items():
        action = commands.add_parser(command, help=summary)
        action.add_argument("study", type=Path)
        action.add_argument(
            "--output", type=Path, help="Write complete JSON to a new owner-only file."
        )
        if command == "retrieve":
            action.add_argument(
                "--account",
                required=True,
                help="Restrict retrieval to one local account label.",
            )
            action.add_argument(
                "--limit", type=int, default=3, choices=range(1, 11), metavar="1..10"
            )
        if command == "score":
            action.add_argument("responses", type=Path, nargs="+")
    args = parser.parse_args(argv)
    if args.command != "packet" and args.vault is None:
        parser.error("choose an existing local --vault for " + args.command)
    return args


def _passphrase(from_stdin):
    if from_stdin:
        return sys.stdin.readline().rstrip("\r\n")
    if sys.stdin.isatty():
        return getpass("Vault passphrase: ")
    raise VaultError(
        "Use a local terminal or read one unlock line with --passphrase-stdin."
    )


def execute(args):
    study = load_study(args.study.expanduser())
    if args.command == "packet":
        return {"questions": public_questions(study)}
    with open_vault(
        args.vault, _passphrase(args.passphrase_stdin), readonly=True
    ) as db:
        if args.command == "retrieve":
            return _local_retrieval(
                db, args.account, public_questions(study), args.limit
            )
        if args.command == "verify":
            return verify_study(db, study)
        return score_arms(db, study, [path.expanduser() for path in args.responses])


def main(argv=None):
    args = arguments(argv)
    try:
        payload = json.dumps(execute(args), ensure_ascii=True, indent=2) + "\n"
        if args.output is None:
            sys.stdout.write(payload)
        else:
            with new_output(args.output.expanduser()) as dest:
                dest.write(payload.encode("utf-8"))
    except (VaultError, OSError, ValueError, sql.Error) as exc:
        print(f"Interview error: {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
