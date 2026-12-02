"""Run a fixed, stateless Apple Foundation Models adapter on local stdin."""

import json
import platform
import subprocess
import sys
import tempfile
from contextlib import contextmanager
from importlib.resources import as_file, files
from pathlib import Path

from .database import VaultError

_ADAPTERS = {
    "select_memory.swift",
    "propose_memory.swift",
    "rank_memories.swift",
    "recognize_text.swift",
}


@contextmanager
def _binary(source_name):
    ocr = source_name == "recognize_text.swift"
    if source_name not in _ADAPTERS or platform.system() != "Darwin":
        raise VaultError("Choose a supported on-device adapter on a Mac.")
    if getattr(sys, "frozen", False):
        # Installed engine lives in .app/Contents/Resources/engine/. Resolve from the
        # executable itself; PATH, the working directory, and imported data play no role.
        helper = (
            Path(sys.executable).resolve().parents[2]
            / "Helpers"
            / Path(source_name).stem
        )
        if not helper.is_file():
            raise VaultError(
                "The app is missing its bundled on-device helper. Reinstall the Mac app."
            )
        yield helper
        return
    if (
        not Path("/usr/bin/xcrun").is_file()
        or subprocess.run(
            ["/usr/bin/xcode-select", "-p"],
            capture_output=True,
            check=False,
            timeout=10,
        ).returncode
    ):
        raise VaultError(
            "To use on-device text recognition, open the Mac app or install the Swift command-line tools."
            if ocr
            else "To use the on-device model, open the Mac app or install the Swift command-line tools."
        )
    source = files("sharedmind_vault").joinpath("native", source_name)
    with (
        tempfile.TemporaryDirectory(prefix="sharedmind-adapter-") as directory,
        as_file(source) as swift,
    ):
        binary = Path(directory) / "adapter"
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
                "This Swift SDK could not build the Apple Vision text recognizer."
                if ocr
                else "This Swift SDK could not build the Foundation Models adapter. Use macOS 26 or newer SDK."
            )
        yield binary


def _run(binary, requests, timeout):
    packet = json.dumps(requests, ensure_ascii=True, separators=(",", ":")).encode()
    if len(packet) > 1024**2:
        raise VaultError("This local model batch is too large.")
    try:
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
    except (OSError, ValueError) as error:
        raise VaultError("Unable to read the on-device model response.") from error
    if not isinstance(choices, list) or len(choices) != len(requests):
        raise VaultError("The on-device model result was incomplete.")
    return choices


@contextmanager
def adapter(source_name, *, timeout=120):
    try:
        with _binary(source_name) as binary:
            yield lambda requests: _run(binary, requests, timeout)
    except subprocess.TimeoutExpired as error:
        raise VaultError("The on-device model adapter timed out.") from error


def run_adapter(source_name, requests, *, timeout=120):
    with adapter(source_name, timeout=timeout) as run:
        return run(requests)
