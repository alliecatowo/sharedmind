"""Run a bundled, stateless Apple Foundation Models adapter on local stdin."""

import json
import platform
import subprocess
import tempfile
from importlib.resources import as_file, files
from pathlib import Path

from .database import VaultError


def run_adapter(source_name, requests, *, timeout=120):
    """Compile the bundled adapter in a private temporary folder; only stdin carries selected wording."""
    if platform.system() != "Darwin" or not Path("/usr/bin/xcrun").is_file():
        raise VaultError(
            "Apple on-device model processing requires a Mac with Foundation Models and the Swift command-line tools."
        )
    if subprocess.run(
        ["/usr/bin/xcode-select", "-p"], capture_output=True, check=False, timeout=10
    ).returncode:
        raise VaultError(
            "The Swift command-line tools are required for Apple on-device model processing."
        )
    source = files("sharedmind_vault").joinpath("native", source_name)
    try:
        with (
            tempfile.TemporaryDirectory(prefix="sharedmind-selector-") as directory,
            as_file(source) as swift,
        ):
            binary = Path(directory) / "selector"
            compiled = subprocess.run(
                [
                    "/usr/bin/xcrun",
                    "swiftc",
                    "-parse-as-library",
                    str(swift),
                    "-o",
                    str(binary),
                ],
                capture_output=True,
                check=False,
                timeout=90,
            )
            if compiled.returncode:
                raise VaultError(
                    "This Swift SDK could not build the local Foundation Models adapter. Use a macOS 26 or newer SDK."
                )
            packet = json.dumps(
                requests, ensure_ascii=True, separators=(",", ":")
            ).encode()
            if len(packet) > 1024**2:
                raise VaultError("This local model batch is too large.")
            response = subprocess.run(
                [str(binary)],
                input=packet,
                capture_output=True,
                check=False,
                timeout=timeout,
            )
            if response.returncode:
                raise VaultError("The on-device model adapter could not complete.")
            choices = json.loads(response.stdout)
    except subprocess.TimeoutExpired as error:
        raise VaultError("On-device model processing timed out.") from error
    if not isinstance(choices, list) or len(choices) != len(requests):
        raise VaultError("The on-device model result was incomplete.")
    return choices
