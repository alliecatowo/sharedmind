"""Owner-side accounting for retained inputs, current evidence, and outstanding review."""

from .compiler import REVIEW_RULES, RULES_VERSION
from .database import VaultError
from .query import evidence_ref


def coverage_report(db, account):
    stored = db.execute(
        """
        SELECT COUNT(*) AS snapshots,COALESCE(SUM(byte_size),0) AS original_bytes
        FROM snapshots WHERE account=?
    """,
        (account,),
    ).fetchone()
    summaries = [
        dict(row)
        for row in db.execute(
            """
        SELECT v.provider,COUNT(DISTINCT v.id) AS current_versions,COUNT(n.id) AS source_nodes,
            COUNT(n.id) FILTER (WHERE n.active=1 AND n.visible=1 AND n.speaker='user') AS visible_active_user_turns
        FROM latest_versions l JOIN versions v ON v.id=l.version LEFT JOIN nodes n ON n.version=v.id
        WHERE l.account=? GROUP BY v.provider ORDER BY v.provider
    """,
            (account,),
        )
    ]
    compiled = db.execute(
        """
        SELECT COUNT(c.version) AS compiled_versions,
            COALESCE(SUM(json_extract(c.outcome,'$.counts.messages')),0) AS classified_nodes,
            COALESCE(SUM(json_extract(c.outcome,'$.counts.reconciliations')),0) AS possible_corrections
        FROM latest_versions l JOIN compilations c ON c.version=l.version AND c.rules=? WHERE l.account=?
    """,
        (RULES_VERSION, account),
    ).fetchone()
    reasons = dict(
        db.execute(
            """
        SELECT why.key,SUM(why.value) FROM latest_versions l JOIN compilations c ON c.version=l.version
        JOIN json_each(c.outcome,'$.counts.by_reason') why
        WHERE c.rules=? AND l.account=? GROUP BY why.key ORDER BY why.key
    """,
            (RULES_VERSION, account),
        )
    )
    issues = dict(
        db.execute(
            """
        SELECT issue.key,SUM(issue.value) FROM snapshots s JOIN json_each(s.report,'$.issues') issue
        WHERE s.account=? GROUP BY issue.key ORDER BY issue.key
    """,
            (account,),
        )
    )
    reviews = [
        dict(row)
        for row in db.execute(
            """
        SELECT p.rules AS method,p.review AS decision,COUNT(*) AS count FROM proposals p
        JOIN latest_versions l ON l.version=p.version WHERE l.account=? AND p.rules IN (?,?,?)
        GROUP BY p.rules,p.review ORDER BY p.rules,p.review
    """,
            (account, *REVIEW_RULES),
        )
    ]
    banks = db.execute(
        """
        SELECT COUNT(DISTINCT b.id) AS banks,COUNT(DISTINCT e.candidate) AS distinct_banked_memories
        FROM memory_banks b LEFT JOIN current_memory_bank_entries e ON e.bank=b.id AND e.rules IN (?,?,?)
        WHERE b.account=?
    """,
        (*REVIEW_RULES, account),
    ).fetchone()
    return {
        "account": account,
        "rules_version": RULES_VERSION,
        "retained_inputs": dict(stored),
        "current_sources": summaries,
        "imported_snapshot_issues": issues,
        "compilation": {
            **dict(compiled),
            "uncompiled_versions": sum(v["current_versions"] for v in summaries)
            - compiled["compiled_versions"],
            "by_reason": reasons,
        },
        "review": reviews,
        "local_banks": dict(banks),
    }


def coverage_items(db, account, reason, limit=30, offset=0):
    if (
        not isinstance(reason, str)
        or not 1 <= len(reason) <= 100
        or not 1 <= limit <= 200
        or offset < 0
    ):
        raise VaultError(
            "Choose a coverage reason, limit from 1 to 200 and nonnegative offset."
        )
    if reason == "uncompiled":
        return [
            dict(r)
            for r in db.execute(
                """
            SELECT v.id AS version,v.provider,v.title FROM latest_versions l JOIN versions v ON v.id=l.version
            WHERE l.account=? AND NOT EXISTS(SELECT 1 FROM compilations c WHERE c.version=l.version AND c.rules=?)
            ORDER BY v.id LIMIT ? OFFSET ?
        """,
                (account, RULES_VERSION, limit, offset),
            )
        ]
    rows = db.execute(
        """
        SELECT v.id AS version,v.provider,v.title,v.digest,n.node,n.speaker AS role,n.active,n.visible,
               CASE WHEN n.active=1 AND n.visible=1 THEN substr(n.body,1,180) ELSE NULL END AS excerpt
        FROM latest_versions l JOIN versions v ON v.id=l.version
        JOIN compilations c ON c.version=v.id JOIN json_each(c.outcome,'$.coverage') trace
        JOIN nodes n ON n.version=v.id AND n.node=json_extract(trace.value,'$.message_id')
        WHERE l.account=? AND c.rules=? AND json_extract(trace.value,'$.reason')=?
        ORDER BY v.id,n.id LIMIT ? OFFSET ?
    """,
        (account, RULES_VERSION, reason, limit, offset),
    )
    return [
        {**dict(r), "ref": evidence_ref(account, r["digest"], r["node"])} for r in rows
    ]
