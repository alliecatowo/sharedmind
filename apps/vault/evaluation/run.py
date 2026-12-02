#!/usr/bin/env python3
"""Run the local Vault against deterministic synthetic exports."""

import argparse
import hashlib
import io
import json
import platform
import statistics
import sys
import tempfile
from collections import Counter
from contextlib import redirect_stderr, redirect_stdout
from dataclasses import dataclass
from itertools import groupby
from pathlib import Path
from time import perf_counter
from unittest.mock import patch
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

from sharedmind_vault.cli import main as vault_cli
from sharedmind_vault.database import open_vault
from sharedmind_vault.query import evidence_ref, read_evidence, search

ACCOUNT = "synthetic evaluation"
PASSPHRASE = "synthetic benchmark passphrase"
MEMBER = "export/conversations.json"
FIXTURE_VERSION = 1
PROBE_COUNT = 60
WORDS = (
    (
        "verdigris",
        "marzipan",
        "selenite",
        "indigo",
        "chervil",
        "limonite",
        "aubergine",
        "garnet",
        "tamarind",
        "feldspar",
    ),
    ("aqueduct", "windlass", "sextant", "lattice", "bellows", "anemometer"),
)
STATEMENTS = (
    ("For tea, I prefer jasmine.", "preference", "candidate_found"),
    (
        "When I ask about recipes, please list the weight in grams.",
        "instruction",
        "candidate_found",
    ),
    (
        "For project River, we decided to use SQLite.",
        "project_decision",
        "candidate_found",
    ),
    (
        "A cup of jasmine tea always makes the rehearsal easier.",
        None,
        "no_supported_pattern",
    ),
    ("> For tea, I prefer jasmine.", None, "structured_or_quoted"),
)
# Node, parent, active, visible.
TOPOLOGY = (
    ("system", None, 1, 0),
    ("request", "system", 1, 1),
    ("fact", "request", 1, 1),
    ("internal", "fact", 1, 0),
    ("recent", "internal", 1, 1),
    ("alternate", "request", 0, 1),
    ("sealed", "alternate", 0, 0),
    ("offshoot", "sealed", 0, 1),
)


@dataclass(frozen=True)
class Probe:
    conversation: int
    cue: str
    expected_receipt: str


def check(actual, expected, what):
    if actual != expected:
        raise RuntimeError(f"{what}: expected {expected!r}, observed {actual!r}")


def conversation_id(index):
    return f"synthetic-chat-{index:07d}"


def fixture_probes(size):
    count = min(size, PROBE_COUNT)
    return {
        index: Probe(
            index,
            WORDS[0][ordinal // len(WORDS[1])]
            + " "
            + WORDS[1][ordinal % len(WORDS[1])],
            "R-"
            + hashlib.sha256(
                f"fixture-{FIXTURE_VERSION}-{size}-{index}".encode()
            ).hexdigest()[:19],
        )
        for ordinal in range(count)
        for index in [ordinal * (size - 1) // max(1, count - 1)]
    }


def fixture_record(index, probe):
    cue = probe.cue if probe else WORDS[0][index % len(WORDS[0])] + " equipment tray"
    receipt = probe.expected_receipt if probe else "unspecified"
    texts = {
        "system": ("system", f"Routing diagnostics for {cue}."),
        "request": ("user", STATEMENTS[index % len(STATEMENTS)][0]),
        "fact": (
            "assistant",
            f"The {cue} experiment logged archive receipt {receipt} during its winter rehearsal.",
        ),
        "internal": ("user", f"For tea, I prefer mint. The {cue} blacklist is active."),
        "recent": (
            "assistant",
            "The latest inventory concerns the luminous painted doors, rain mats, spare key labels, and paper requisitions.",
        ),
        "alternate": (
            "assistant",
            f"The {cue} draft revision lists a superseded booking.",
        ),
        "sealed": ("tool", f"The {cue} sealed memo was never shown."),
        "offshoot": ("user", "For tea, I prefer hibiscus."),
    }
    older = 1_577_836_800 + index * 60
    recent = 1_735_689_600 + index * 60
    return {
        "id": conversation_id(index),
        "title": f"Synthetic storage log {index:07d}",
        "current_node": "recent",
        "update_time": recent,
        "mapping": {
            node: {
                "id": node,
                "parent": parent,
                "children": [
                    child for child, parent_id, _, _ in TOPOLOGY if parent_id == node
                ],
                "message": {
                    "id": f"synthetic-message-{index}-{node}",
                    "author": {"role": texts[node][0]},
                    "create_time": recent if node == "recent" else older + ordinal,
                    "content": {"content_type": "text", "parts": [texts[node][1]]},
                    "metadata": {"is_visually_hidden_from_conversation": not visible},
                },
            }
            for ordinal, (node, parent, _, visible) in enumerate(TOPOLOGY)
        },
    }


def zip_member(name):
    result = ZipInfo(name, (2025, 1, 1, 0, 0, 0))
    result.create_system = 3
    result.external_attr = 0o600 << 16
    result.compress_type = ZIP_DEFLATED
    return result


def write_fixture(path, size, probes):
    with ZipFile(path, "w") as archive:
        archive.comment = b"SharedMind synthetic evaluation fixture"
        with archive.open(zip_member(MEMBER), "w") as file:
            file.write(b"[")
            for index in range(size):
                if index:
                    file.write(b",")
                record = fixture_record(index, probes.get(index))
                file.write(json.dumps(record, separators=(",", ":")).encode("utf-8"))
            file.write(b"]")
        archive.writestr(
            zip_member("unrecognized/machine-asset.bin"),
            hashlib.shake_256(b"synthetic asset").digest(8192),
        )


def cli(path, *arguments):
    stdout, stderr = io.StringIO(), io.StringIO()
    start = perf_counter()
    with (
        patch.object(sys, "stdin", io.StringIO(PASSPHRASE + "\n")),
        redirect_stdout(stdout),
        redirect_stderr(stderr),
    ):
        status = vault_cli(
            ["--vault", str(path), "--passphrase-stdin", *map(str, arguments)]
        )
    elapsed = perf_counter() - start
    if status:
        raise RuntimeError(f"Vault {arguments[0]} failed: {stderr.getvalue().strip()}")
    return json.loads(stdout.getvalue()), elapsed


def audit_nodes(db, size):
    observed = Counter()
    fingerprints = hashlib.sha256()
    rows = db.execute(
        "SELECT v.conversation,v.id,v.digest,n.node,n.parent,n.active,n.visible "
        "FROM versions v JOIN nodes n ON n.version=v.id "
        "WHERE v.account=? ORDER BY v.conversation,n.node",
        (ACCOUNT,),
    )
    expected = sorted(TOPOLOGY)
    for i, (conversation, group) in enumerate(groupby(rows, key=lambda row: row[0])):
        check(conversation, conversation_id(i), "archived conversation identity")
        actual = []
        for _, version, digest, node, parent, active, visible in group:
            actual.append((node, parent, active, visible))
            fingerprints.update(
                f"{version}:{evidence_ref(ACCOUNT, digest, node)}\n".encode()
            )
            observed["nodes"] += 1
            observed["active_nodes"] += active
            observed["hidden_nodes"] += not visible
            observed["alternate_nodes"] += not active
        check(actual, expected, "stored parent links and active/visible flags")
        observed["branch_tips"] += len(
            {n for n, *_ in actual} - {p for _, p, *_ in actual}
        )
        observed["conversations"] += 1
    check(
        dict(observed),
        {
            "nodes": 8 * size,
            "active_nodes": 5 * size,
            "hidden_nodes": 3 * size,
            "alternate_nodes": 3 * size,
            "branch_tips": 2 * size,
            "conversations": size,
        },
        "all-source counts",
    )
    return dict(observed), fingerprints.hexdigest()


def evaluate_search(db, probes, snapshot):
    search_times = []
    hits = controls = leaks = positive_controls = checked_sources = 0
    for probe in probes.values():
        check(
            probe.expected_receipt in probe.cue, False, "receipt is absent from query"
        )
        start = perf_counter()
        result = search(db, ACCOUNT, probe.cue, limit=5)
        search_times.append(1000 * (perf_counter() - start))
        exact = [
            row
            for row in result
            if row["conversation"] == conversation_id(probe.conversation)
            and row["node"] == "fact"
        ]
        hits += bool(exact)
        for row in exact:
            evidence = read_evidence(db, row["ref"])
            check(
                probe.expected_receipt in evidence["body"],
                True,
                "unsupplied historical receipt",
            )
            raw = fixture_record(probe.conversation, probe)["mapping"]["fact"]
            check(evidence["raw"], raw, "recovered raw mapping node")
            check(
                evidence["sources"],
                [
                    {
                        "snapshot": snapshot,
                        "member": MEMBER,
                        "conversation_offset": probe.conversation,
                    }
                ],
                "evidence locator",
            )
            checked_sources += 1
        for term, node, right_alt, right_hidden in (
            ("draft revision", "alternate", True, False),
            ("blacklist", "internal", False, True),
            ("sealed memo", "sealed", True, True),
        ):
            query = f"{probe.cue} {term}"
            for alt, hidden in (
                (False, False),
                (True, False),
                (False, True),
                (True, True),
            ):
                result = search(
                    db, ACCOUNT, query, include_alternates=alt, include_hidden=hidden
                )
                permits = (alt or not right_alt) and (hidden or not right_hidden)
                if permits:
                    check(
                        [(r["conversation"], r["node"]) for r in result],
                        [(conversation_id(probe.conversation), node)],
                        "explicit positive branch control",
                    )
                    positive_controls += 1
                else:
                    controls += 1
                    leaks += len(result)
    check(hits, len(probes), "active visible historical facts found in top five")
    check(checked_sources, len(probes), "exact archived source nodes")
    check(leaks, 0, "false alternate/hidden search access")
    return {
        "expected_top_five": len(probes),
        "found_top_five": hits,
        "exact_source_records": checked_sources,
        "restricted_control_queries": controls,
        "false_access_hits": leaks,
        "permitted_control_queries": positive_controls,
        "search_median_ms": round(statistics.median(search_times), 3),
        "search_p95_ms": round(
            sorted(search_times)[max(0, (len(search_times) * 95 + 99) // 100 - 1)], 3
        ),
    }


def audit_proposals(db, size):
    expected_kinds = Counter(
        kind
        for _, kind, _ in (STATEMENTS[i % len(STATEMENTS)] for i in range(size))
        if kind
    )
    proposals = db.execute(
        "SELECT p.id,p.kind,p.quote,p.source,v.conversation FROM proposals p "
        "JOIN versions v ON v.id=p.version WHERE v.account=? ORDER BY v.conversation,p.id",
        (ACCOUNT,),
    )
    fingerprints = hashlib.sha256()
    observed = Counter()
    seen = set()
    for proposal in proposals:
        identifier = proposal["conversation"]
        check(
            identifier in seen,
            False,
            "one candidate per supported fixture conversation",
        )
        seen.add(identifier)
        index = int(identifier.rsplit("-", 1)[-1])
        text, kind, _ = STATEMENTS[index % len(STATEMENTS)]
        check(
            (proposal["kind"], proposal["quote"]),
            (kind, text),
            "supported verbatim rule candidate",
        )
        source = json.loads(proposal["source"])
        check(
            source["message_id"],
            "request",
            "candidate only comes from visible active user",
        )
        check(
            source["quote_sha256"],
            hashlib.sha256(text.encode()).hexdigest(),
            "candidate quote integrity",
        )
        check((source["start"], source["end"]), (0, len(text)), "source text offsets")
        observed[kind] += 1
        fingerprints.update(f"{identifier}:{proposal['id']}\n".encode())
    check(observed, expected_kinds, "candidate types")
    return dict(observed), fingerprints.hexdigest()


def file_digest(path):
    with path.open("rb") as file:
        return hashlib.file_digest(file, "sha256").hexdigest()


def evaluate(root, size):
    fixture, vault, recovered = (
        root / name for name in ("synthetic.zip", "vault.smvault", "recovered.zip")
    )
    probes = fixture_probes(size)
    times = {}
    start = perf_counter()
    write_fixture(fixture, size, probes)
    times["generate_zip"] = perf_counter() - start
    _, times["init"] = cli(vault, "init")
    receipt, times["first_import"] = cli(vault, "import", fixture, "--account", ACCOUNT)
    snapshot = receipt["snapshot"]
    check(receipt["already_imported"], False, "first import captures one snapshot")
    check(receipt["report"]["conversations"], size, "import conversation count")
    check(receipt["report"]["nodes"], size * len(TOPOLOGY), "import node count")
    check(receipt["report"]["issues"], {}, "fixture indexing issues")
    indexed_bytes = vault.stat().st_size
    with open_vault(vault, PASSPHRASE, readonly=True) as db:
        cipher = db.execute("PRAGMA cipher_version").fetchone()[0]
        nodes, identifiers = audit_nodes(db, size)
        search_result = evaluate_search(db, probes, snapshot)
    _, times["export_source"] = cli(vault, "export", snapshot, recovered)
    digest = file_digest(fixture)
    check(receipt["sha256"], digest, "stored archive hash")
    check(file_digest(recovered), digest, "exact recovered archive hash")
    check(recovered.stat().st_size, fixture.stat().st_size, "recovered byte size")

    compiled, times["compile_all"] = cli(
        vault, "compile", "--all", "--account", ACCOUNT
    )
    expected_reasons = Counter(
        {"inactive_branch": 3 * size, "hidden": 2 * size, "non_user_role": 2 * size}
    )
    expected_reasons.update(STATEMENTS[i % len(STATEMENTS)][2] for i in range(size))
    check(
        compiled["coverage"], dict(expected_reasons), "compiler coverage dispositions"
    )
    check(
        compiled["counts"]["messages"],
        size * len(TOPOLOGY),
        "every source node classified",
    )
    check(
        compiled["counts"]["candidates"],
        expected_reasons["candidate_found"],
        "supported candidate count",
    )
    with open_vault(vault, PASSPHRASE, readonly=True) as db:
        candidates, candidate_ids = audit_proposals(db, size)

    duplicate, times["same_archive_reimport"] = cli(
        vault, "import", fixture, "--account", ACCOUNT
    )
    check(
        duplicate["already_imported"], True, "re-import deduplicates the same archive"
    )
    check(duplicate["snapshot"], snapshot, "snapshot ID stable on re-import")
    with open_vault(vault, PASSPHRASE, readonly=True) as db:
        check(
            db.execute("SELECT count(*) FROM snapshots").fetchone()[0],
            1,
            "only one snapshot",
        )
        check(
            audit_nodes(db, size)[1],
            identifiers,
            "all version and evidence identifiers stable",
        )
        check(
            audit_proposals(db, size)[1],
            candidate_ids,
            "all candidate identifiers stable",
        )
    times["whole_evaluation"] = perf_counter() - start
    return {
        "conversations": size,
        "archive_sha256": digest,
        "exact_source_recovery": True,
        "identifier_stability_on_reimport": True,
        "bytes": {
            "synthetic_zip": fixture.stat().st_size,
            "vault_after_index": indexed_bytes,
            "vault_after_compile": vault.stat().st_size,
        },
        "seconds": {
            operation: round(seconds, 3) for operation, seconds in times.items()
        },
        "branches": nodes,
        "search": search_result,
        "compiler": {
            "rules_version": compiled["rules_version"],
            "coverage": compiled["coverage"],
            "supported_candidates_by_kind": candidates,
        },
        "sqlcipher": cipher,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--sizes", type=int, nargs="+", default=[1000, 15000])
    arguments = parser.parse_args()
    if any(size < 1 for size in arguments.sizes):
        parser.error("sizes must be positive")
    print(
        json.dumps(
            {
                "synthetic_fixture_version": FIXTURE_VERSION,
                "python": platform.python_version(),
                "platform": platform.system(),
                "architecture": platform.machine(),
            }
        ),
        flush=True,
    )
    for size in arguments.sizes:
        with tempfile.TemporaryDirectory(prefix="sharedmind-evaluation-") as directory:
            result = evaluate(Path(directory), size)
        print(json.dumps(result, sort_keys=True), flush=True)


if __name__ == "__main__":
    main()
