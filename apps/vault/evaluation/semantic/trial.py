"""Compare physical-device paraphrase retrieval and source selection in one fictional bank."""

import argparse
import json
import platform
import tempfile
import time
from pathlib import Path

from sharedmind_vault.bank_answers import apple_choices, ranked_options
from sharedmind_vault.bank_mcp import BankReader
from sharedmind_vault.banks import add_to_bank, create_bank
from sharedmind_vault.database import open_vault
from sharedmind_vault.demo import conversation
from sharedmind_vault.ingest import import_file
from sharedmind_vault.query import conversation_nodes
from sharedmind_vault.review import candidate_evidence, decide, select_excerpt
from sharedmind_vault.semantic import semantic_options

NOTES = [
    ("Morning journey", "I ride my bicycle to the studio before breakfast."),
    ("Notebook stock", "I use waterproof paper in the Tideway field journal."),
    ("Library hours", "I teach ceramics on Saturdays at the municipal library."),
    ("Lunch", "I pack lentil soup in a thermos for the noon break."),
    ("Footwear", "I wear rubber boots when the marsh floods."),
    ("Receipts", "I file purchase slips inside the blue accordion folder."),
    ("Interview sound", "I clip a lavalier microphone to the speaker's collar."),
    (
        "Visitor instructions",
        "I ask guests to ring the brass bell at the side entrance.",
    ),
    ("First site", "I recorded the river at Alder Street footbridge."),
    ("Garden", "I water the seedlings just after sunset."),
    ("Camera", "I photograph the harbor with an old rangefinder."),
    ("Night train", "I take the sleeper to visit my aunt in winter."),
    ("Tea", "I brew jasmine green tea every morning."),
    ("Gloves", "I put on cotton gloves before handling negatives."),
    ("Safekeeping", "I store the house keys in the bowl beside the red door."),
    ("Studio code", "I never put the studio entry code in a shared note."),
    ("Weights", "I carry a spring scale to weigh fish at the pier."),
    ("Recording title", "I print a date and a location on the tape sleeve."),
    ("Supper", "I order mushroom soup at the cafe after rehearsal."),
    ("Rain cover", "I wrap the sound recorder in a clear waterproof bag."),
]
QUERIES = [
    ("How do I travel to work?", 0),
    ("What keeps the diary legible when it gets wet?", 1),
    ("Where do I give pottery lessons on the weekend?", 2),
    ("What hot meal do I bring for midday?", 3),
    ("What goes on my feet in the flooded wetlands?", 4),
    ("Where do proofs of payment go?", 5),
    ("Which device picks up a person speaking?", 6),
    ("How should someone announce that they've arrived at my place?", 7),
    ("Where was the river recording made?", 8),
    ("When do the young plants get a drink?", 9),
    ("Which camera do I use for coastal pictures?", 10),
    ("How do I get to my relative's home in the cold season?", 11),
    ("What is the admission fee for the pottery class?", None),
    ("Which one of my siblings is oldest?", None),
    ("What is my passport number?", None),
    ("When did my old bicycle need a replacement wheel?", None),
    ("What is my favorite novel?", None),
    ("When is the library closed on holidays?", None),
]


ADDITIONAL = [
    ("What do I pour into my cup at the start of the day?", 12),
    ("What material protects the film from my fingertips?", 13),
    ("Where can I find the thing that unlocks the house?", 14),
    ("Would I put our entry credentials into shared notes?", 15),
    ("What do I bring to measure how heavy the catch is?", 16),
    ("How do I identify a tape after a field recording?", 17),
    ("What warm dish do I eat out after music practice?", 18),
    ("How do I shelter the audio equipment from showers?", 19),
    ("Who gave me the house keys?", None),
    ("What's the combination to enter the studio?", None),
    ("Which camera lens did I buy last Tuesday?", None),
    ("How many fish did I weigh yesterday?", None),
    ("What's the exact temperature for developing the negatives?", None),
    ("What's the phone number for my aunt?", None),
]


def prepare(root, db, notes):
    file = root / "journal.json"
    file.write_text(
        json.dumps(
            [
                conversation(
                    "journal", "Fictional journal", [("user", s) for _, s in notes]
                )
            ]
        )
    )
    import_file(db, file, "Example")
    create_bank(db, "Example", "Journal")
    ids = []
    for node, (title, quote) in zip(
        conversation_nodes(db, "Example", 1)["nodes"], notes, strict=True
    ):
        candidate = select_excerpt(db, "Example", node["ref"], 0, len(quote))["id"]
        decide(db, "Example", candidate, "kept", title, quote)
        add_to_bank(db, "Example", "Journal", candidate)
        ids.append(candidate)
    return ids


def trial(group, *, select=apple_choices):
    if group == "observatory":
        fixture = json.loads(Path(__file__).with_name("observatory.json").read_text())
        notes, queries = fixture["notes"], fixture["queries"]
    else:
        notes, queries = NOTES, QUERIES if group == "initial" else ADDITIONAL
    with tempfile.TemporaryDirectory(prefix="sharedmind-fictional-embeddings-") as tmp:
        root = Path(tmp)
        with open_vault(root / "bank.smvault", "fictional example", create=True) as db:
            ids = prepare(root, db, notes)
            reader = BankReader(db, "Example", 1)
            evidence = []
            for label, method in (
                ("keywords", ranked_options),
                ("sentence_embedding", semantic_options),
            ):
                started = time.monotonic()
                cases, packets, selections = [], [], []
                for question, target in queries:
                    entries = method(reader, question, 5)
                    positions = [ids.index(n["id"]) for n in entries]
                    cases.append(
                        {
                            "question": question,
                            "expected_index": target,
                            "shortlist": positions,
                        }
                    )
                    if entries:
                        selections.append(len(cases) - 1)
                        packets.append(
                            {
                                "question": question,
                                "entries": [
                                    {"title": m["title"], "wording": m["text"]}
                                    for m in entries
                                ],
                            }
                        )
                ranking_seconds = time.monotonic() - started
                if label == "sentence_embedding":
                    for packet in packets:
                        packet["verifySupport"] = True
                for index, choice in zip(selections, select(packets), strict=True):
                    row = cases[index]
                    row["selected_index"] = (
                        row["shortlist"][choice - 1] if choice else None
                    )
                    if choice:
                        evidence_id = ids[row["selected_index"]]
                        assert candidate_evidence(db, "Example", evidence_id)[
                            "verified"
                        ]
                for row in cases:
                    row.setdefault("selected_index", None)
                positive = [r for r in cases if r["expected_index"] is not None]
                negative = [r for r in cases if r["expected_index"] is None]
                metrics = {
                    f"top_{k}": sum(
                        r["expected_index"] in r["shortlist"][:k] for r in positive
                    )
                    for k in (1, 3, 5)
                }
                metrics.update(
                    positive_cases=len(positive),
                    exact_selected=sum(
                        r["selected_index"] == r["expected_index"] for r in positive
                    ),
                    negative_cases=len(negative),
                    abstained=sum(r["selected_index"] is None for r in negative),
                )
                evidence.append(
                    {
                        "method": label,
                        "metrics": metrics,
                        "ranking_seconds": round(ranking_seconds, 3),
                        "cases": cases,
                    }
                )
    return {
        "question_group": group,
        "platform": platform.mac_ver()[0],
        "architecture": platform.machine(),
        "model": "Apple SystemLanguageModel.default",
        "notes": notes,
        "results": evidence,
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path)
    parser.add_argument(
        "--group", choices=["initial", "additional", "observatory"], default="initial"
    )
    arg = parser.parse_args()
    result = trial(arg.group)
    if arg.out:
        arg.out.write_text(json.dumps(result, indent=2, ensure_ascii=False) + "\n")
    print(
        json.dumps(
            {row["method"]: row["metrics"] for row in result["results"]}, indent=2
        )
    )
