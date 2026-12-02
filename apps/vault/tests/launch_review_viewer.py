"""Disposable multi-account review/bank fixture, containing no real history."""

import argparse
import json
import sys
import tempfile
from pathlib import Path

from sharedmind_vault import banks, review
from sharedmind_vault.database import open_vault
from sharedmind_vault.demo import conversation
from sharedmind_vault.ingest import import_file
from sharedmind_vault.query import evidence_ref, list_conversations
from sharedmind_vault.viewer import serve

parser = argparse.ArgumentParser()
parser.add_argument("--review", action="store_true")
parser.add_argument("--reconciliation", action="store_true")
args = parser.parse_args()


def seed_reconciliation(db, root):
    account = "Review account"
    source = root / "reconciliation.json"
    quote = "For tea, I prefer jasmine."
    turns = [
        ("user", "Tea context."),
        ("user", quote),
        ("assistant", "Saved for the day."),
    ]
    for suffix in ([], [("user", "New tasting event.")]):
        item = conversation(
            "import-difference", "Synthetic reconciliation notebook", turns + suffix
        )
        for i, node in enumerate(item["mapping"].values(), start=1):
            node["message"]["create_time"] = f"2023-04-0{i}T23:59:59Z"
        source.write_text(json.dumps([item]))
        import_file(db, source, account)
        if not suffix:
            digest = db.execute("SELECT digest FROM versions WHERE id=1").fetchone()[0]
            selection = review.select_excerpt(
                db, account, evidence_ref(account, digest, "node-2"), 0, len(quote)
            )
            review.decide(
                db,
                account,
                selection["id"],
                "kept",
                "Tea preference",
                "Jasmine tea is my preference.",
            )


with tempfile.TemporaryDirectory(prefix="sharedmind-review-test-") as directory:
    root = Path(directory)
    path = root / "synthetic.smvault"
    if args.reconciliation:
        with open_vault(path, "synthetic review fixture only", create=True) as db:
            seed_reconciliation(db, root)
        serve(
            path,
            "synthetic review fixture only",
            open_browser=False,
            review=args.review,
        )
        sys.exit(0)
    with open_vault(path, "synthetic review fixture only", create=True) as db:
        for account, count in (("Review account", 126), ("Other account", 1)):
            mapping = {}
            for index in range(count):
                node = f"turn-{index}"
                mapping[node] = {
                    "id": node,
                    "parent": f"turn-{index - 1}" if index else None,
                    "children": [f"turn-{index + 1}"] if index + 1 < count else [],
                    "message": {
                        "id": f"message-{index}",
                        "author": {"role": "user"},
                        "create_time": 1796148000 + index,
                        "content": {
                            "content_type": "text",
                            "parts": [
                                f"For topic {index}, I prefer green tea."
                                if account == "Review account"
                                else "I prefer espresso in the other account."
                            ],
                        },
                    },
                }
            source = root / f"{account}.json"
            source.write_text(
                json.dumps(
                    [
                        {
                            "id": "synthetic-review-source",
                            "title": "Review source conversation"
                            if account == "Review account"
                            else "Other account private source",
                            "current_node": f"turn-{count - 1}",
                            "mapping": mapping,
                        }
                    ]
                )
            )
            import_file(db, source, account)
            version = list_conversations(db, account)[0]["version"]
            outcome = review.compile_and_store(db, account, version)
            if len(outcome["candidates"]) != count:
                raise RuntimeError("Synthetic review fixture coverage changed.")
        banks.create_bank(db, "Review account", "Everyday")
        banks.create_bank(db, "Review account", "Large bank")
        for item in review.candidates(db, "Review account", limit=200)[:61]:
            review.decide(
                db,
                "Review account",
                item["id"],
                "kept",
                "Seeded preference",
                item["quote"],
            )
            banks.add_to_bank(db, "Review account", "Large bank", item["id"])
        first = review.candidates(db, "Review account", "kept", limit=1)[0]
        for _ in range(35):
            review.decide(
                db,
                "Review account",
                first["id"],
                "kept",
                first["edited_title"],
                first["edited_text"],
            )
        multilingual = root / "multilingual.json"
        multilingual.write_text(
            json.dumps(
                [
                    {
                        "id": "zz-curation-source",
                        "title": "Multilingual exact source",
                        "current_node": "visible",
                        "mapping": {
                            "visible": {
                                "id": "visible",
                                "parent": None,
                                "children": [],
                                "message": {
                                    "id": "assistant-quote",
                                    "author": {"role": "assistant"},
                                    "content": {
                                        "content_type": "text",
                                        "parts": [
                                            "🙂🌿\r\n引用: 私は緑茶が好きです。大阪で会いましょう。"
                                        ],
                                    },
                                },
                            },
                            "alternate": {
                                "id": "alternate",
                                "parent": None,
                                "children": [],
                                "message": {
                                    "id": "alternate-message",
                                    "author": {"role": "user"},
                                    "content": {
                                        "content_type": "text",
                                        "parts": [
                                            "Alternate source must not be proposed."
                                        ],
                                    },
                                },
                            },
                            "hidden": {
                                "id": "hidden",
                                "parent": None,
                                "children": [],
                                "message": {
                                    "id": "hidden-message",
                                    "author": {"role": "user"},
                                    "metadata": {
                                        "is_visually_hidden_from_conversation": True
                                    },
                                    "content": {
                                        "content_type": "text",
                                        "parts": [
                                            "Hidden source must not be proposed."
                                        ],
                                    },
                                },
                            },
                        },
                    }
                ]
            )
        )
        import_file(db, multilingual, "Review account")
    serve(path, "synthetic review fixture only", open_browser=False, review=args.review)
