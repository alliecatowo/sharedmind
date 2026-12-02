"""Produce verified Mac and Python downloads from one committed SharedMind version."""

import argparse
import hashlib
import os
import platform
import plistlib
import subprocess
import sys
import tempfile
import tomllib
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]


def run(*command, cwd):
    subprocess.run(command, cwd=cwd, check=True)


def publish(files, destination):
    # Hard links publish complete, closed files without replacing existing downloads.
    # Publish the checksum manifest last so a consumer can check completeness.
    destination.mkdir(mode=0o700)
    installed = []
    try:
        for path in files:
            target = destination / path.name
            os.link(path, target)
            installed.append((path, target))
    except BaseException:
        for source, target in reversed(installed):
            if target.exists() and target.samefile(source):
                target.unlink()
        try:
            destination.rmdir()
        except OSError:
            pass
        raise


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, default=ROOT / "dist" / "releases")
    args = parser.parse_args(argv)
    if platform.system() != "Darwin" or platform.machine() != "arm64":
        parser.error("Package the Mac distribution on an Apple silicon Mac.")
    commit = subprocess.check_output(
        ["git", "rev-parse", "HEAD"], cwd=ROOT, text=True
    ).strip()
    parent = args.out.expanduser().resolve()
    parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(
        prefix=".sharedmind-distribution-", dir=parent
    ) as scratch:
        work = Path(scratch)
        source = work / "source"
        source.mkdir()
        archive = work / "source.tar"
        run("git", "archive", "--format=tar", "--output", archive, commit, cwd=ROOT)
        run("/usr/bin/tar", "-xf", archive, "-C", source, cwd=work)
        vault = source / "apps" / "vault"
        project = tomllib.loads((vault / "pyproject.toml").read_text())["project"]
        version = project["version"]
        destination = parent / ("vault-v" + version)
        if destination.exists() or destination.is_symlink():
            parser.error(
                f"Choose a new output parent. The release destination already exists: {destination}"
            )
        downloads = work / "downloads"
        downloads.mkdir()
        run("uv", "build", "--wheel", vault, "--out-dir", downloads, cwd=source)
        (wheel,) = downloads.glob("sharedmind_vault-*.whl")
        run(
            sys.executable,
            vault / "desktop" / "build.py",
            "--out",
            work / "mac",
            cwd=source,
        )
        bundle = work / "mac" / "SharedMind Vault.app"
        manifest = plistlib.loads((bundle / "Contents" / "Info.plist").read_bytes())
        if manifest["CFBundleShortVersionString"] != version:
            raise ValueError("Mac and Python distribution versions differ")
        major = manifest["LSMinimumSystemVersion"].split(".")[0]
        zipfile = downloads / f"SharedMind-Vault-{version}-macOS{major}-arm64.zip"
        run(
            "/usr/bin/ditto",
            "-c",
            "-k",
            "--sequesterRsrc",
            "--keepParent",
            bundle,
            zipfile,
            cwd=work,
        )
        expanded = work / "expanded"
        run("/usr/bin/ditto", "-x", "-k", zipfile, expanded, cwd=work)
        recovered = expanded / bundle.name
        run("/usr/bin/codesign", "--verify", "--deep", "--strict", recovered, cwd=work)
        # This test creates synthetic PNG/JPEG fixtures, checks native text
        # recognition through the unpacked engine and verifies unchanged originals.
        run(
            "uv",
            "run",
            "--frozen",
            "--project",
            vault,
            "python",
            vault / "tests" / "smoke_frozen_ocr.py",
            recovered,
            cwd=source,
        )
        environment = work / "wheel-env"
        run("uv", "venv", "--python", project["requires-python"], environment, cwd=source)
        run(
            "uv",
            "pip",
            "install",
            "--python",
            environment / "bin" / "python",
            wheel,
            cwd=source,
        )
        for name in ("sharedmind-vault", "sharedmind-interview"):
            run(environment / "bin" / name, "--help", cwd=work)
        sums = downloads / "SHA256SUMS"
        with sums.open("w") as manifest_file:
            for path in (wheel, zipfile):
                with path.open("rb") as handle:
                    checksum = hashlib.file_digest(handle, "sha256").hexdigest()
                manifest_file.write(f"{checksum}  {path.name}\n")
        publish([wheel, zipfile, sums], destination)
        print(f"Verified {version} from commit {commit} in {destination}.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
