"""Restartable synthetic local viewer for compiler-pass browser verification."""

import json
import os
import sys
from functools import partial
from pathlib import Path
from unittest.mock import patch

from sharedmind_vault import compiler_pass, viewer
from sharedmind_vault.database import open_vault
from sharedmind_vault.demo import conversation
from sharedmind_vault.ingest import import_file

root = Path(sys.argv[1])
path = root / "fixture.smvault"
key = "synthetic compiler pass only"
if not path.exists():
    with open_vault(path, key, create=True) as db:
        specs = (
            (
                "Pass owner",
                "North bank journal",
                ("blanc", "vert", "noir", "rouge", "gris", "violet"),
            ),
            ("Pass owner", "South bank journal", ("mauve", "doré", "bleu", "indigo")),
            (
                "Pass owner",
                "Outside the selected journals",
                ("roux", "rose", "brun", "perle", "clair", "olive", "argent"),
            ),
            ("Other account", "Other account’s journal", ("crème",)),
        )
        for index, (account, title, kinds) in enumerate(specs):
            source = root / f"source-{index}.json"
            turns = [("user", f"Je bois du thé {kind} chaque matin.") for kind in kinds]
            source.write_text(
                json.dumps(
                    [conversation(str(index), title, turns)], ensure_ascii=False
                ),
                encoding="utf-8",
            )
            import_file(db, source, account)


def select(packets):
    return [{"status": "ok", "number": 1, "kind": "routine"} for _ in packets]


if engine := os.getenv("SHAREDMIND_COMPILER_PACKAGED_ENGINE"):
    os.execv(
        engine,
        [
            engine,
            "--vault",
            str(path),
            "--passphrase-stdin",
            "browse",
            "--review",
            "--no-open",
        ],
    )

server_type = viewer._VaultServer


def synthetic_model_server(*args, **options):
    options["apple_available"] = True
    return server_type(*args, **options)


with (
    patch.object(compiler_pass, "batch", partial(compiler_pass.batch, classify=select)),
    patch.object(viewer, "_VaultServer", synthetic_model_server),
):
    viewer.serve(path, key, open_browser=False, review=True)
