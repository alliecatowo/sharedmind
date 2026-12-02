"""Named local memory banks with explicit, revocable reviewed entries."""

import json
import re
import unicodedata
from contextlib import closing
from hashlib import sha256
from itertools import chain
from pathlib import Path

from . import database
from .compiler import REVIEW_RULES

BANK_FORMAT = "sharedmind.memory-bank.v1"
_DIGEST = re.compile(r"[0-9a-f]{64}")
_CANDIDATE_ID = re.compile(r"evidence_[0-9a-f]{64}")

# Snapshot reports are written after every import or reindex has settled all of
# its appearances. Using that boundary avoids pruning a bank during the temporary
# delete/rebuild inside an unchanged reindex.
_PRUNE_STALE = """
    INSERT OR IGNORE INTO memory_bank_review_required(candidate)
    SELECT candidate FROM stale_memory_bank_candidates WHERE account={account};
    DELETE FROM memory_bank_entries
    WHERE candidate IN (
        SELECT candidate FROM memory_bank_review_required
    ) AND bank IN (SELECT id FROM memory_banks WHERE account={account});
"""

BANK_SCHEMA = (
    """
CREATE TABLE memory_banks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    account TEXT NOT NULL,
    name TEXT NOT NULL,
    UNIQUE(account,name)
);
CREATE TABLE memory_bank_entries (
    bank INTEGER NOT NULL REFERENCES memory_banks ON DELETE CASCADE,
    candidate TEXT NOT NULL REFERENCES proposals ON DELETE CASCADE,
    title TEXT NOT NULL,
    reviewed_title TEXT,
    text TEXT NOT NULL,
    wording_sha256 TEXT NOT NULL,
    source TEXT NOT NULL,
    PRIMARY KEY(bank,candidate)
) WITHOUT ROWID;
CREATE INDEX memory_bank_entries_by_candidate ON memory_bank_entries(candidate);
CREATE TABLE memory_bank_review_required (
    candidate TEXT PRIMARY KEY NOT NULL REFERENCES proposals ON DELETE CASCADE
) WITHOUT ROWID;
CREATE VIEW stale_memory_bank_candidates AS
SELECT DISTINCT b.account,e.candidate
FROM memory_bank_entries e JOIN memory_banks b ON b.id=e.bank
    JOIN proposals p ON p.id=e.candidate
WHERE NOT EXISTS (
    SELECT 1 FROM latest_versions l WHERE l.account=b.account AND l.version=p.version
);
CREATE VIEW current_memory_bank_entries AS
SELECT e.bank,e.candidate,e.title,e.text,e.wording_sha256,e.source,p.rules
FROM memory_bank_entries e JOIN memory_banks b ON b.id=e.bank
    JOIN proposals p ON p.id=e.candidate
    JOIN latest_versions l ON l.version=p.version AND l.account=b.account
WHERE p.review='kept' AND e.reviewed_title IS p.edited_title
    AND e.text=COALESCE(p.edited_text,p.quote)
    AND NOT EXISTS (SELECT 1 FROM memory_bank_review_required r WHERE r.candidate=p.id);
CREATE TRIGGER memory_bank_remove_on_review_change
AFTER UPDATE OF review,edited_title,edited_text ON proposals
WHEN NEW.review IS NOT OLD.review OR NEW.edited_title IS NOT OLD.edited_title
    OR NEW.edited_text IS NOT OLD.edited_text
BEGIN
    DELETE FROM memory_bank_entries WHERE candidate=NEW.id;
END;
CREATE TRIGGER memory_bank_confirm_current_review
AFTER UPDATE OF reviewed_at ON proposals
WHEN NEW.review='kept' AND EXISTS (SELECT 1 FROM latest_versions l WHERE l.version=NEW.version)
BEGIN
    DELETE FROM memory_bank_review_required WHERE candidate=NEW.id;
END;
"""
    + f"""
CREATE TRIGGER memory_bank_prune_after_snapshot_index
AFTER UPDATE OF report ON snapshots
BEGIN
{_PRUNE_STALE.format(account="NEW.account")}
END;
CREATE TRIGGER memory_bank_prune_after_snapshot_forget
AFTER DELETE ON snapshots
BEGIN
{_PRUNE_STALE.format(account="OLD.account")}
END;
"""
)


def _account_label(value: str) -> str:
    label = value.strip()
    if not label or len(label) > 100:
        raise database.VaultError("Choose an account label of 1–100 characters.")
    return label


def _bank_name(value: str) -> str:
    name = unicodedata.normalize("NFC", value.strip())
    if (
        not name
        or len(name) > 80
        or any(
            unicodedata.category(char) in ("Cc", "Cf", "Cs", "Zl", "Zp")
            for char in name
        )
    ):
        raise database.VaultError("Choose a bank name of 1–80 characters on one line.")
    return name


def _require_candidate_id(candidate: str) -> str:
    if not _CANDIDATE_ID.fullmatch(candidate):
        raise database.VaultError("Use the complete candidate ID from a kept review.")
    return candidate


def _get_bank(db, account: str, name: str):
    row = db.execute(
        "SELECT id,name FROM memory_banks WHERE account=? AND name=?", (account, name)
    ).fetchone()
    if row is None:
        raise database.VaultError("Memory bank not found in this account.")
    return row


def create_bank(db, account: str, name: str) -> dict:
    account, name = _account_label(account), _bank_name(name)
    with database.write_transaction(db):
        created = db.execute(
            """
            INSERT INTO memory_banks(account,name) VALUES(?,?)
            ON CONFLICT(account,name) DO NOTHING RETURNING id
            """,
            (account, name),
        ).fetchone()
        if created is None:
            raise database.VaultError(
                "A bank with that name already exists in this account."
            )
    return {"name": name, "count": 0}


def list_banks(db, account: str) -> list[dict]:
    return [
        dict(row)
        for row in db.execute(
            """
            SELECT b.name,COUNT(e.candidate) AS count FROM memory_banks b
            LEFT JOIN current_memory_bank_entries e ON e.bank=b.id AND e.rules IN (?,?,?)
            WHERE b.account=? GROUP BY b.id ORDER BY b.name
            """,
            (*REVIEW_RULES, _account_label(account)),
        )
    ]


def _minimum_source(value: str) -> dict:
    source = json.loads(value)
    if not isinstance(source, dict):
        raise database.VaultError("The candidate has incomplete source verification.")
    ref = source.get("ref")
    start, end = source.get("start"), source.get("end")
    message_digest, quote_digest = (
        source.get("message_sha256"),
        source.get("quote_sha256"),
    )
    if (
        not isinstance(ref, str)
        or not ref.startswith("smvault:v1/")
        or type(start) is not int
        or type(end) is not int
        or not 0 <= start < end
        or not isinstance(message_digest, str)
        or not _DIGEST.fullmatch(message_digest)
        or not isinstance(quote_digest, str)
        or not _DIGEST.fullmatch(quote_digest)
    ):
        raise database.VaultError("The candidate has incomplete source verification.")
    return {
        "ref": ref,
        "start": start,
        "end": end,
        "message_sha256": message_digest,
        "quote_sha256": quote_digest,
    }


def _wording_digest(title: str, text: str) -> str:
    return sha256(database.encode([title, text]).encode("utf-8")).hexdigest()


def add_to_bank(
    db, account: str, name: str, candidate: str, *, expected_revision=None
) -> dict:
    account, name = _account_label(account), _bank_name(name)
    candidate = _require_candidate_id(candidate)
    with database.write_transaction(db):
        bank = _get_bank(db, account, name)
        reviewed = db.execute(
            """
            SELECT p.kind,p.edited_title,COALESCE(p.edited_text,p.quote) AS text,p.source,
                COALESCE((SELECT MAX(revision) FROM review_history WHERE candidate=p.id),0) AS revision
            FROM proposals p JOIN latest_versions l ON l.version=p.version
            WHERE p.id=? AND l.account=? AND p.rules IN (?,?,?) AND p.review='kept'
                AND NOT EXISTS (
                    SELECT 1 FROM memory_bank_review_required r WHERE r.candidate=p.id
                )
            """,
            (candidate, account, *REVIEW_RULES),
        ).fetchone()
        if reviewed is None:
            raise database.VaultError(
                "Keep this candidate in the current review before adding it."
            )
        if expected_revision is not None and (
            type(expected_revision) is not int
            or expected_revision != reviewed["revision"]
        ):
            raise database.VaultError(
                "The reviewed wording changed. Reload it before adding it to a bank."
            )
        title = reviewed["edited_title"] or reviewed["kind"].replace("_", " ").title()
        text = reviewed["text"]
        source = _minimum_source(reviewed["source"])
        inserted = db.execute(
            """
            INSERT INTO memory_bank_entries(bank,candidate,title,reviewed_title,text,wording_sha256,source)
            VALUES(?,?,?,?,?,?,?) ON CONFLICT(bank,candidate) DO NOTHING RETURNING candidate
            """,
            (
                bank["id"],
                candidate,
                title,
                reviewed["edited_title"],
                text,
                _wording_digest(title, text),
                database.encode(source),
            ),
        ).fetchone()
    return {"bank": name, "candidateId": candidate, "added": inserted is not None}


def remove_from_bank(db, account: str, name: str, candidate: str) -> dict:
    account, name = _account_label(account), _bank_name(name)
    candidate = _require_candidate_id(candidate)
    with database.write_transaction(db):
        bank = _get_bank(db, account, name)
        removed = db.execute(
            "DELETE FROM memory_bank_entries WHERE bank=? AND candidate=? RETURNING candidate",
            (bank["id"], candidate),
        ).fetchone()
    return {"bank": name, "candidateId": candidate, "removed": removed is not None}


def _bank_items(db, account: str, name: str, limit=-1, offset=0):
    with closing(
        db.execute(
            """
        SELECT e.candidate,e.title,e.text,e.wording_sha256,e.source FROM memory_banks b
        LEFT JOIN current_memory_bank_entries e ON e.bank=b.id AND e.rules IN (?,?,?)
        WHERE b.account=? AND b.name=? ORDER BY e.candidate LIMIT ? OFFSET ?
        """,
            (*REVIEW_RULES, account, name, limit, offset),
        )
    ) as rows:
        first = rows.fetchone()
        if first is None:
            _get_bank(db, account, name)
            return
        if first["candidate"] is None:
            return
        for row in chain((first,), rows):
            if _wording_digest(row["title"], row["text"]) != row["wording_sha256"]:
                raise database.VaultError("Memory bank wording checksum mismatch.")
            yield {
                "candidateId": row["candidate"],
                "title": row["title"],
                "text": row["text"],
                "wording_sha256": row["wording_sha256"],
                "source": _minimum_source(row["source"]),
            }


def list_bank_items(db, account: str, name: str, limit=30, offset=0) -> list[dict]:
    if not 1 <= limit <= 200 or offset < 0:
        raise database.VaultError(
            "Choose a limit from 1 to 200 and a nonnegative offset."
        )
    return list(
        _bank_items(db, _account_label(account), _bank_name(name), limit, offset)
    )


def show_bank(db, account: str, name: str) -> dict:
    account, name = _account_label(account), _bank_name(name)
    return {
        "format": BANK_FORMAT,
        "bank": name,
        "memories": list(_bank_items(db, account, name)),
    }


def export_bank(db, account: str, name: str, output: Path) -> dict:
    account, name = _account_label(account), _bank_name(name)
    with database.write_transaction(db), database.new_output(output) as dest:
        prefix = database.encode({"format": BANK_FORMAT, "bank": name})
        dest.write((prefix[:-1] + ',"memories":[').encode())
        count = 0
        for item in _bank_items(db, account, name):
            if count:
                dest.write(b",")
            dest.write(database.encode(item).encode())
            count += 1
        dest.write(b"]}\n")
    return {"bank": name, "output": str(output), "exported": count}


def register_arguments(subparsers) -> None:
    bank = subparsers.add_parser(
        "bank", help="Manage one named local bank of deliberately added memories."
    )
    actions = bank.add_subparsers(dest="bank_command", required=True)
    for command, help_text in (
        ("create", "Create a new empty bank."),
        ("list", "List memory banks in one account."),
        (
            "ask",
            "Find approved bank wording for a question with optional on-device selection.",
        ),
        ("add", "Add one exact, currently kept candidate to a bank."),
        ("remove", "Remove one candidate from a bank."),
        ("show", "Read one bank's current contents."),
        ("export", "Write one bank to a new private JSON file."),
    ):
        action = actions.add_parser(command, help=help_text)
        action.add_argument("--account", default="personal")
        if command != "list":
            action.add_argument("name")
        if command == "ask":
            action.add_argument("question")
            action.add_argument(
                "--engine",
                choices=("lookup", "apple", "apple-semantic", "loopback"),
                default="lookup",
            )
            action.add_argument("--limit", type=int, default=5)
            action.add_argument(
                "--port",
                type=int,
                help="Port of your local OpenAI-compatible model server.",
            )
            action.add_argument(
                "--model", help="Exact model name on that local server."
            )
        if command in ("add", "remove"):
            action.add_argument("candidate")
        if command == "export":
            action.add_argument("output", type=Path)
    from .bank_mcp import register_launch_arguments

    register_launch_arguments(actions)


def execute_bank(db, args):
    match args.bank_command:
        case "ask":
            from .bank_answers import ask_bank

            return ask_bank(
                db,
                args.account,
                args.name,
                args.question,
                args.engine,
                args.limit,
                port=args.port,
                model=args.model,
            )
        case "create":
            return create_bank(db, args.account, args.name)
        case "list":
            return list_banks(db, args.account)
        case "add":
            return add_to_bank(db, args.account, args.name, args.candidate)
        case "remove":
            return remove_from_bank(db, args.account, args.name, args.candidate)
        case "show":
            return show_bank(db, args.account, args.name)
        case "export":
            return export_bank(db, args.account, args.name, args.output)
    raise database.VaultError("Unknown bank command.")
