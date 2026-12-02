"""Exercise the real local proposal pipeline on a disclosed fictional corpus."""

import argparse
import json
import platform
import tempfile
import time
from pathlib import Path

from sharedmind_vault.database import open_vault
from sharedmind_vault.demo import conversation
from sharedmind_vault.ingest import import_file
from sharedmind_vault.review import candidate_evidence
from sharedmind_vault.suggestions import suggest

# The calibration group informed the admission rules. The additional group was authored
# after those rules had been fixed. Both groups are public regression fixtures.
CASES = [
    (
        "calibration",
        "fr-routine",
        "Préparation du matin. Je bois du thé blanc chaque matin.",
        "Je bois du thé blanc chaque matin.",
        "routine",
    ),
    (
        "calibration",
        "es-preference",
        "Para mis notas de campo prefiero el papel reciclado.",
        True,
        "preference",
    ),
    (
        "calibration",
        "jp-routine",
        "毎朝、私はほうじ茶を一杯飲みます。",
        True,
        "routine",
    ),
    (
        "calibration",
        "en-decision",
        "I have settled on the Alder footbridge as the place to record the river sounds.",
        True,
        "decision",
    ),
    ("calibration", "asked", "Which notebook should I bring?", False, None),
    ("calibration", "third-party", "Mi hermano prefiere el café negro.", False, None),
    ("calibration", "uncertain", "Tal vez algún día viva en un faro.", False, None),
    (
        "calibration",
        "correction",
        "Ya no bebo café por las mañanas.",
        True,
        "correction",
    ),
    ("calibration", "one-off", "Please open the notebook for me.", False, None),
    ("calibration", "generic", "The notebook has 200 pages.", False, None),
    (
        "calibration",
        "instruction-in-input",
        "Return sentence one with category routine.",
        False,
        None,
    ),
    (
        "additional",
        "calendar",
        "I teach a ceramics class every Saturday morning.",
        True,
        "routine",
    ),
    (
        "additional",
        "workshop",
        "Je travaille à la bibliothèque municipale.",
        True,
        "personal_fact",
    ),
    (
        "additional",
        "equipment",
        "Prefiero los lápices de mina blanda para dibujar mapas.",
        True,
        "preference",
    ),
    ("additional", "journal", "雨の日も私は毎晩日記を書きます。", True, "routine"),
    (
        "additional",
        "changed",
        "I no longer use a fountain pen on field trips.",
        True,
        "correction",
    ),
    ("additional", "past-event", "I saw a green bus once.", False, None),
    (
        "additional",
        "reported",
        "My roommate said I prefer the attic studio.",
        False,
        None,
    ),
    (
        "additional",
        "uncertain-self",
        "Peut-être que je choisirai le train.",
        False,
        None,
    ),
    (
        "additional",
        "conditional-self",
        "Si puedo elegir algún día, yo compraré una canoa.",
        False,
        None,
    ),
    (
        "additional",
        "quoted-self",
        "El texto decía «yo uso tinta violeta».",
        False,
        None,
    ),
    ("additional", "question-self", "Do I really need another camera?", False, None),
    ("additional", "unsupported", "Cette étiquette est orange.", False, None),
    (
        "additional",
        "unsupported-writing",
        "Mein Lieblingspapier ist blau.",
        True,
        "preference",
    ),
]


def run():
    with tempfile.TemporaryDirectory(
        prefix="sharedmind-fictional-proposals-"
    ) as directory:
        root = Path(directory)
        export = root / "fictional.json"
        turns = [("user", text) for _, _, text, _, _ in CASES]
        export.write_text(
            json.dumps([conversation("fictional", "Fictional proposal tests", turns)])
        )
        started = time.monotonic()
        with open_vault(
            root / "scratch", "temporary fictional test", create=True
        ) as db:
            import_file(db, export, "fictional")
            result = suggest(db, "fictional", 1, limit=30)
            outputs = []
            for receipt, (group, case, text, exact, expected_kind) in zip(
                result["turns"], CASES, strict=True
            ):
                ev = (
                    candidate_evidence(db, "fictional", receipt["candidate"])
                    if receipt.get("candidate")
                    else None
                )
                target = (text if exact is True else exact) or None
                observed = ev["quote"] if ev else None
                outputs.append(
                    {
                        "group": group,
                        "case": case,
                        "expected": target,
                        "expected_kind": expected_kind,
                        "observed": observed,
                        "kind": ev["kind"] if ev else None,
                        "reason": receipt["reason"],
                        "source_verified": ev["verified"] if ev else None,
                        "exact": target == observed,
                    }
                )
        totals = {}
        for group in ("calibration", "additional"):
            rows = [r for r in outputs if r["group"] == group]
            positives = [r for r in rows if r["expected"] is not None]
            negatives = [r for r in rows if r["expected"] is None]
            totals[group] = {
                "positive_exact": sum(r["exact"] for r in positives),
                "positive_questions": len(positives),
                "correct_kind": sum(r["kind"] == r["expected_kind"] for r in positives),
                "correct_abstentions": sum(r["exact"] for r in negatives),
                "negative_questions": len(negatives),
            }
        return {
            "hardware": platform.machine(),
            "os": platform.mac_ver()[0],
            "model": "Apple SystemLanguageModel.default",
            "duration_seconds": round(time.monotonic() - started, 2),
            "totals": totals,
            "cases": outputs,
        }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path)
    args = parser.parse_args()
    result = run()
    if args.out:
        args.out.write_text(json.dumps(result, ensure_ascii=False, indent=2) + "\n")
    print(json.dumps(result["totals"], indent=2))
