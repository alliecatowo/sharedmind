"""Exercise the actual signed Mac bundle with generated images, never real archives.

Usage: uv run --project apps/vault python apps/vault/tests/smoke_frozen_ocr.py '/path/SharedMind Vault.app'
"""

import argparse
import base64
import json
import os
import subprocess
import tempfile
from hashlib import sha256
from pathlib import Path

from ocr_fixture import image_bytes
from sharedmind_vault.database import open_vault
from sharedmind_vault.ocr import validate_result
from test_ocr import add_snapshot


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("bundle", type=Path)
    bundle = parser.parse_args().bundle.resolve()
    helper = bundle / "Contents/Helpers/recognize_text"
    engine = bundle / "Contents/Resources/engine/sharedmind-engine"
    subprocess.run(
        ["/usr/bin/codesign", "--verify", "--deep", "--strict", str(bundle)], check=True
    )
    subprocess.run(
        ["/usr/bin/codesign", "--verify", "--strict", str(helper)], check=True
    )
    # Source tools and Python packages are intentionally unavailable to the frozen
    # child. Its OCR path must use the packaged native executable and resources.
    env = {
        key: value
        for key, value in os.environ.items()
        if key not in {"PYTHONPATH", "PYTHONHOME", "UV_PROJECT_ENVIRONMENT"}
    }
    env["PATH"] = "/nonexistent"
    with tempfile.TemporaryDirectory(
        prefix="sharedmind-frozen-ocr-fixture-"
    ) as directory:
        vault = Path(directory) / "generated-images.smvault"
        for kind in ("png", "jpeg"):
            image = image_bytes(kind)
            member = f"generated/image.{kind}"
            with open_vault(
                vault, "synthetic frozen OCR only", create=not vault.exists()
            ) as db:
                snapshot = add_snapshot(
                    db,
                    [(member, image)],
                    account="Frozen fixture",
                    filename=f"{kind}.zip",
                )
            direct = subprocess.run(
                [str(helper)],
                input=json.dumps(
                    {"image": base64.b64encode(image).decode("ascii")}
                ).encode(),
                capture_output=True,
                check=True,
                timeout=30,
                env=env,
            )
            direct_result = json.loads(direct.stdout)
            assert "4827" in direct_result["text"]
            before = sha256(vault.read_bytes()).hexdigest()
            frozen = subprocess.run(
                [
                    str(engine),
                    "--vault",
                    str(vault),
                    "--passphrase-stdin",
                    "ocr",
                    str(snapshot),
                    member,
                    "--account",
                    "Frozen fixture",
                ],
                input=b"synthetic frozen OCR only\n",
                capture_output=True,
                check=True,
                timeout=35,
                cwd=directory,
                env=env,
            )
            packet = json.loads(frozen.stdout)
            validate_result(packet["result"], packet["source"])
            assert packet["persisted"] is False
            assert packet["role"] == "attachment_transcription"
            assert packet["source"]["member_sha256"] == sha256(image).hexdigest()
            assert packet["source"]["snapshot"] == snapshot
            assert packet["source"]["member"] == member
            assert packet["source"]["account"] == "Frozen fixture"
            assert "4827" in packet["result"]["text"]
            assert "green tea" in packet["result"]["text"].lower()
            assert sha256(vault.read_bytes()).hexdigest() == before
            with open_vault(vault, "synthetic frozen OCR only", readonly=True) as db:
                assert db.execute("SELECT count(*) FROM nodes").fetchone()[0] == 0
                assert db.execute("SELECT count(*) FROM proposals").fetchone()[0] == 0
            print(
                f"Signed bundled helper + frozen engine: generated {kind.upper()} recognized, source proof matched, encrypted vault unchanged."
            )


if __name__ == "__main__":
    main()
