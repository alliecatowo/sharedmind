"""Parameter-bound local retrieval. Stable evidence refs survive repeat imports."""

import json
import re
from collections import deque
from datetime import date
from urllib.parse import quote, unquote

from .database import VaultError


def evidence_ref(account, digest, node):
    return f"smvault:v1/{quote(account, safe='')}/{digest}/{quote(node, safe='')}"


def list_snapshots(db):
    return [
        {**dict(row), "report": json.loads(row["report"])}
        for row in db.execute(
            "SELECT id,account,provider,digest AS sha256,filename,byte_size,imported_at,report FROM snapshots ORDER BY id DESC"
        )
    ]


def list_conversations(db, account, limit=20, offset=0):
    if not 1 <= limit <= 200 or offset < 0:
        raise VaultError("Choose a limit from 1 to 200 and a nonnegative offset.")
    return [
        dict(r)
        for r in db.execute(
            "SELECT v.id AS version,v.provider,v.conversation,v.title,v.updated_at,v.current_node,v.digest "
            "FROM latest_versions l JOIN versions v ON l.version=v.id WHERE l.account=? "
            "ORDER BY v.updated_at IS NULL,v.updated_at DESC,v.conversation LIMIT ? OFFSET ?",
            (account, limit, offset),
        )
    ]


def search(
    db,
    account,
    query,
    limit=20,
    include_alternates=False,
    include_hidden=False,
    *,
    from_date=None,
    through_date=None,
    role=None,
    provider=None,
    at_snapshot=None,
    match="all",
):
    if not isinstance(query, str) or len(query) > 1024 or not 1 <= limit <= 200:
        raise VaultError("Enter up to 1024 characters and a limit from 1 to 200.")
    if match not in ("all", "any", "phrase"):
        raise VaultError("Choose all words, any word or an exact phrase.")
    for day in (from_date, through_date):
        if day is not None:
            try:
                valid = date.fromisoformat(day).isoformat() == day
            except (TypeError, ValueError):
                valid = False
            if not valid:
                raise VaultError("Use calendar dates in YYYY-MM-DD form.")
    if from_date and through_date and from_date > through_date:
        raise VaultError("Choose an end date on or after the start date.")
    if role is not None and role not in (
        "user",
        "assistant",
        "tool",
        "system",
        "developer",
        "activity",
        "note",
    ):
        raise VaultError("Choose a supported message role.")
    if provider is not None and provider not in (
        "chatgpt",
        "claude",
        "gemini",
        "markdown",
    ):
        raise VaultError("Choose a supported source provider.")

    prefix, version_table, initial_binds = "", "latest_versions", []
    if at_snapshot is not None:
        if (
            type(at_snapshot) is not int
            or not db.execute(
                "SELECT 1 FROM snapshots WHERE id=? AND account=?",
                (at_snapshot, account),
            ).fetchone()
        ):
            raise VaultError("Snapshot not found in this account.")
        prefix = """WITH at_import AS (
            SELECT version FROM (
                SELECT a.version, row_number() OVER (
                    PARTITION BY v.provider,v.conversation ORDER BY a.snapshot DESC,a.member DESC,a.ordinal DESC
                ) AS recency FROM appearances a JOIN versions v ON v.id=a.version
                WHERE v.account=? AND a.snapshot<=?
            ) WHERE recency=1
        )"""
        version_table = "at_import"
        initial_binds = [account, at_snapshot]

    terms = re.findall(r"[^\W_]+", query, flags=re.UNICODE)
    if not terms:
        return []
    if len(terms) > 100:
        raise VaultError("Use at most 100 search terms.")
    if match == "phrase":
        fts = '"' + " ".join(terms) + '"'
    else:
        joiner = " OR " if match == "any" else " AND "
        fts = joiner.join('"' + word + '"' for word in terms)
    predicates = [
        "body_index MATCH ?",
        "v.account=?",
        "(n.active=1 OR ?)",
        "(n.visible=1 OR ?)",
    ]
    bindings = [*initial_binds, fts, account, include_alternates, include_hidden]
    for clause, value in (
        ("substr(n.created_at,1,10)>=?", from_date),
        ("substr(n.created_at,1,10)<=?", through_date),
        ("n.speaker=?", role),
        ("v.provider=?", provider),
    ):
        if value is not None:
            predicates.append(clause)
            bindings.append(value)
    result = db.execute(
        prefix
        + f"""
        SELECT v.title,v.provider,v.conversation,v.id AS version,v.digest,n.node,n.speaker AS role,
               n.active,n.visible,n.created_at,snippet(body_index,0,'[',']','…',22) AS excerpt
        FROM body_index JOIN nodes n ON n.id=body_index.rowid
        JOIN versions v ON v.id=n.version JOIN {version_table} latest ON latest.version=v.id
        WHERE {" AND ".join(predicates)} ORDER BY rank,n.id LIMIT ?
    """,
        (*bindings, limit),
    )
    return [
        {**dict(r), "ref": evidence_ref(account, r["digest"], r["node"])}
        for r in result
    ]


def read_evidence(db, ref, *, account_scope=None):
    parts = ref.split("/")
    if (
        len(parts) != 4
        or parts[0] != "smvault:v1"
        or not re.fullmatch("[a-f0-9]{64}", parts[2])
    ):
        raise VaultError(
            "Use the complete evidence ref returned by search or conversation."
        )
    account, digest, node = unquote(parts[1]), parts[2], unquote(parts[3])
    if account_scope is not None and account != account_scope:
        raise VaultError("Evidence not found in this account.")
    row = db.execute(
        "SELECT v.id AS version,v.provider,v.conversation,v.title,n.* FROM nodes n JOIN versions v ON v.id=n.version "
        "WHERE v.account=? AND v.digest=? AND n.node=?",
        (account, digest, node),
    ).fetchone()
    if row is None:
        raise VaultError("Evidence not found in this vault.")
    result = dict(row)
    for field in ("raw", "children", "attachments"):
        result[field] = json.loads(result[field])
    return {
        **result,
        "ref": ref,
        "sources": [
            dict(r)
            for r in db.execute(
                "SELECT snapshot,member,ordinal AS conversation_offset FROM appearances WHERE version=? ORDER BY snapshot,member,ordinal",
                (row["version"],),
            )
        ],
    }


def conversation_nodes(db, account, version):
    v = db.execute(
        "SELECT id,account,provider,conversation,digest,title,current_node FROM versions WHERE id=? AND account=?",
        (version, account),
    ).fetchone()
    if v is None:
        raise VaultError("Conversation version not found in this account.")
    rows = [
        dict(r)
        for r in db.execute(
            "SELECT node,parent,speaker AS role,body AS text,provider_message AS message_id,created_at,active,visible,children "
            "FROM nodes WHERE version=? ORDER BY id",
            (version,),
        )
    ]
    by_id = {r["node"]: r for r in rows}
    # Parent links define tree order. Broken/detached/cyclic records still get a turn.
    children = {}
    for row in rows:
        children.setdefault(row["parent"], []).append(row["node"])
    ordered, visited = [], set()
    roots = [row["node"] for row in rows if row["parent"] not in by_id]
    for root in roots + list(by_id):
        stack = deque([root])
        while stack:
            node = stack.pop()
            if node in visited:
                continue
            visited.add(node)
            row = by_id[node]
            declared = json.loads(row.pop("children"))
            linked = children.get(node, [])
            declared_valid = [
                n for n in declared if n in by_id and by_id[n]["parent"] == node
            ]
            stack.extend(reversed(list(dict.fromkeys(declared_valid + linked))))
            ordered.append({**row, "ref": evidence_ref(account, v["digest"], node)})
    return {**dict(v), "nodes": ordered}
