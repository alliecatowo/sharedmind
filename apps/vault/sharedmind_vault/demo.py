"""Build an ephemeral vault from fictional conversations for the guided local demo."""

import json
import secrets
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZIP_DEFLATED, ZipFile

from .banks import add_to_bank, create_bank
from .database import open_vault
from .ingest import import_file
from .review import candidates, compile_account, decide


def conversation(identifier, title, lines):
    mapping = {}
    parent = None
    for index, (role, text) in enumerate(lines, start=1):
        key = f"node-{index}"
        mapping[key] = {
            "id": key,
            "parent": parent,
            "children": [],
            "message": {
                "id": f"{identifier}-message-{index}",
                "author": {"role": role},
                "content": {"content_type": "text", "parts": [text]},
            },
        }
        if parent:
            mapping[parent]["children"].append(key)
        parent = key
    return {
        "id": identifier,
        "title": title,
        "current_node": parent,
        "mapping": mapping,
    }


def seed(folder, secret):
    source = folder / "fictional-field-notebook.zip"
    first = conversation(
        "tideway",
        "The Tideway field notebook",
        [
            ("user", "For project Tideway, we decided to use waterproof paper."),
            ("assistant", "I’ll put waterproof paper on the packing list."),
            (
                "user",
                "The first sound recording was taken at the Alder Street footbridge.",
            ),
        ],
    )
    alternate = dict(first["mapping"]["node-3"])
    alternate["id"] = "alternate-take"
    alternate["message"] = {
        "id": "discarded-take",
        "author": {"role": "user"},
        "content": {
            "content_type": "text",
            "parts": ["An alternate draft called the location Juniper Pier."],
        },
    }
    first["mapping"]["alternate-take"] = alternate
    first["mapping"]["node-2"]["children"].append("alternate-take")
    second = conversation(
        "captions",
        "How I edit field recordings",
        [
            ("user", "Please always include units in the field log."),
            ("assistant", "I’ll include the units next to each reading."),
            ("user", "For tea, I prefer jasmine."),
        ],
    )
    with ZipFile(source, "w", ZIP_DEFLATED) as archive:
        archive.writestr("conversations.json", json.dumps([first, second]))
        archive.writestr(
            "assets/field-log.txt",
            "Fictional field recording: alder footbridge, 07:12.\n",
        )
    vault = folder / "demo.smvault"
    with open_vault(vault, secret, create=True) as db:
        import_file(db, source, "Demo")
        compile_account(db, "Demo")
        entry = next(
            item
            for item in candidates(db, "Demo")
            if "waterproof paper" in item["quote"]
        )
        decide(
            db,
            "Demo",
            entry["id"],
            "kept",
            "Tideway notebook paper",
            "Use waterproof paper for the Tideway field notebook.",
        )
        create_bank(db, "Demo", "Fieldwork")
        add_to_bank(db, "Demo", "Fieldwork", entry["id"])
    return vault


def run_demo(open_browser=True):
    from .viewer import serve

    with TemporaryDirectory(prefix="sharedmind-demo-") as directory:
        secret = secrets.token_urlsafe(32)
        path = seed(Path(directory), secret)
        print(
            "Opened a temporary vault with two fictional chats. Search for footbridge or review the Fieldwork bank.",
            flush=True,
        )
        serve(path, secret, open_browser=open_browser, review=True, demo_mode=True)


def sample_interview(db):
    from .interview import parse_study, verify_study
    from .query import evidence_ref, list_conversations

    version = next(
        row
        for row in list_conversations(db, "Demo")
        if row["conversation"] == "tideway"
    )
    quote = "For project Tideway, we decided to use waterproof paper."
    result = {
        "format": "sharedmind.interview.v1",
        "questions": [
            {
                "id": "notebook-paper",
                "question": "Which paper should we use for the Tideway field notebook?",
                "expectation": "known",
                "variants": [
                    "waterproof paper",
                    "Use waterproof paper for the Tideway field notebook.",
                ],
                "sources": [
                    {
                        "ref": evidence_ref("Demo", version["digest"], "node-1"),
                        "start": 0,
                        "end": len(quote),
                        "quote": quote,
                    }
                ],
            },
            {
                "id": "paper-donor",
                "question": "Who donated the paper for the Tideway notebook?",
                "expectation": "unknown",
                "variants": [],
                "sources": [],
            },
        ],
    }
    verify_study(db, parse_study(result), account_scope="Demo")
    return result
