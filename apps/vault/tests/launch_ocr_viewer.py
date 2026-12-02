"""Disposable, fully local OCR viewer fixture; generated images only."""

import platform
import tempfile
from pathlib import Path

from ocr_fixture import image_bytes
from sharedmind_vault.database import open_vault
from sharedmind_vault.viewer import serve
from test_ocr import add_snapshot, png

with tempfile.TemporaryDirectory(prefix="sharedmind-ocr-browser-") as directory:
    vault = Path(directory) / "synthetic.smvault"
    image = image_bytes() if platform.system() == "Darwin" else png()
    with open_vault(vault, "synthetic local OCR browser only", create=True) as db:
        add_snapshot(
            db,
            [
                ("images/receipt.png", image),
                ("<script>window.__imageExecuted=true</script>.png", image),
                *[(f"images/page-{index}.png", image) for index in range(35)],
                ("unsupported.svg", b"<svg onload='alert(1)'/>"),
            ],
        )
        add_snapshot(db, [("same-image.png", image)], filename="second-snapshot.zip")
        add_snapshot(db, [("other-private.png", image)], account="Other account")
    serve(vault, "synthetic local OCR browser only", open_browser=False)
