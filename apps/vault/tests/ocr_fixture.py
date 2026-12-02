"""Generate synthetic text raster in memory with macOS's local drawing engine."""

import subprocess
from pathlib import Path


def image_bytes(kind="png"):
    return subprocess.run(
        ["/usr/bin/xcrun", "swift", str(Path(__file__).with_suffix(".swift")), kind],
        capture_output=True,
        check=True,
        timeout=60,
    ).stdout
