"""Build the Mac launcher with a self-contained archive engine and bundled artwork."""

import argparse
import os
import platform
import plistlib
import shutil
import subprocess
import tempfile
import tomllib
from pathlib import Path

HERE = Path(__file__).resolve().parent
VAULT = HERE.parent
ROOT = VAULT.parents[1]
IDENTIFIER = "dev.sharedmind.localvault"


def run(*args, env=None):
    subprocess.run([str(arg) for arg in args], check=True, env=env)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, default=ROOT / "dist" / "desktop")
    parser.add_argument(
        "--open", action="store_true", help="Open the finished launcher."
    )
    args = parser.parse_args()
    if platform.system() != "Darwin":
        parser.error(
            "The desktop bundle requires macOS. The local CLI also runs on Linux."
        )
    out = args.out.resolve()
    out.mkdir(parents=True, exist_ok=True)
    bundle = out / "SharedMind Vault.app"
    if bundle.exists() or bundle.is_symlink():
        manifest = bundle / "Contents" / "Info.plist"
        if (
            bundle.is_symlink()
            or not manifest.is_file()
            or plistlib.loads(manifest.read_bytes()).get("CFBundleIdentifier")
            != IDENTIFIER
        ):
            parser.error(
                "Choose another output directory. This destination belongs to a different app."
            )
    version = tomllib.loads((VAULT / "pyproject.toml").read_text())["project"][
        "version"
    ]
    with tempfile.TemporaryDirectory(prefix=".sharedmind-build-", dir=out) as scratch:
        build = Path(scratch)
        contents = build / bundle.name / "Contents"
        resources = contents / "Resources"
        mac = contents / "MacOS"
        resources.mkdir(parents=True)
        mac.mkdir()
        env = dict(os.environ, UV_PROJECT_ENVIRONMENT=str(build / "env"))
        run(
            "uv",
            "run",
            "--locked",
            "--project",
            VAULT,
            "--extra",
            "mcp",
            "--with",
            "pyinstaller==6.22.3",
            "python",
            "-m",
            "PyInstaller",
            "--noconfirm",
            "--onedir",
            "--name",
            "sharedmind-engine",
            "--distpath",
            build / "dist",
            "--workpath",
            build / "work",
            "--specpath",
            build,
            "--collect-data",
            "sharedmind_vault",
            "--collect-data",
            "jsonschema_specifications",
            "--recursive-copy-metadata",
            "mcp",
            "--collect-submodules",
            "ijson.backends",
            "--exclude-module",
            "pytest",
            "--exclude-module",
            "unittest.mock",
            HERE / "engine.py",
            env=env,
        )
        shutil.move(build / "dist" / "sharedmind-engine", resources / "engine")
        run(
            "uv",
            "run",
            "--locked",
            "--project",
            VAULT,
            "--extra",
            "mcp",
            "--with",
            "pyinstaller==6.22.3",
            "python",
            HERE / "collect_notices.py",
            resources / "ThirdPartyNotices",
            env=env,
        )
        run(
            "xcrun",
            "swiftc",
            "-O",
            "-parse-as-library",
            HERE / "SharedMindVault.swift",
            "-o",
            mac / "SharedMindVault",
        )
        helpers = contents / "Helpers"
        helpers.mkdir()
        for name in (
            "select_memory",
            "propose_memory",
            "rank_memories",
            "recognize_text",
        ):
            helper = helpers / name
            run(
                "xcrun",
                "swiftc",
                "-O",
                "-parse-as-library",
                VAULT / "sharedmind_vault" / "native" / (name + ".swift"),
                "-o",
                helper,
            )
            run(
                "/usr/bin/codesign",
                "--force",
                "--sign",
                "-",
                "--timestamp=none",
                helper,
            )
        iconset = build / "Vault.iconset"
        iconset.mkdir()
        image = ROOT / "apps" / "web" / "public" / "sharedmind.png"
        for size in (16, 32, 128, 256, 512):
            for scale in (1, 2):
                suffix = "" if scale == 1 else "@2x"
                run(
                    "/usr/bin/sips",
                    "-z",
                    size * scale,
                    size * scale,
                    image,
                    "--out",
                    iconset / f"icon_{size}x{size}{suffix}.png",
                )
        run("xcrun", "iconutil", "-c", "icns", iconset, "-o", resources / "Vault.icns")
        (contents / "Info.plist").write_bytes(
            plistlib.dumps(
                {
                    "CFBundleName": "SharedMind Vault",
                    "CFBundleDisplayName": "SharedMind Vault",
                    "CFBundlePackageType": "APPL",
                    "CFBundleExecutable": "SharedMindVault",
                    "CFBundleIdentifier": IDENTIFIER,
                    "CFBundleIconFile": "Vault.icns",
                    "CFBundleURLTypes": [
                        {
                            "CFBundleURLName": IDENTIFIER,
                            "CFBundleURLSchemes": ["sharedmind-vault"],
                        }
                    ],
                    "CFBundleVersion": version,
                    "CFBundleShortVersionString": version,
                    "NSHighResolutionCapable": True,
                    "LSMinimumSystemVersion": platform.mac_ver()[0].split(".")[0]
                    + ".0",
                    "LSApplicationCategoryType": "public.app-category.productivity",
                }
            )
        )
        run(
            "/usr/bin/codesign",
            "--force",
            "--sign",
            "-",
            "--timestamp=none",
            contents.parent,
        )
        run("/usr/bin/codesign", "--verify", "--deep", "--strict", contents.parent)
        prior = build / "previous.app"
        if bundle.exists():
            bundle.rename(prior)
        try:
            contents.parent.rename(bundle)
        except BaseException:
            if prior.exists():
                prior.rename(bundle)
            raise
    print(bundle)
    if args.open:
        run("/usr/bin/open", bundle)


if __name__ == "__main__":
    main()
