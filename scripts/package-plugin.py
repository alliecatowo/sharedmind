"""Build deterministic production and private staging ZIPs from the same package."""

from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipInfo, ZipFile
import json, sys

ROOT = Path(__file__).resolve().parents[1]
source = ROOT / "plugin"
origins = {
    "production": "https://sharedmind.alliecatowo.workers.dev",
    "staging": "https://sharedmind-staging.alliecatowo.workers.dev",
}


def build(stage):
    destination = ROOT / "artifacts" / f"sharedmind-{stage}.zip"
    destination.parent.mkdir(exist_ok=True)
    with ZipFile(destination, "w") as archive:
        for path in sorted(source.rglob("*")):
            if not path.is_file():
                continue
            relative = path.relative_to(source).as_posix()
            if relative not in {
                "plugin.json",
                "mcp.json",
                "skills/get-started/SKILL.md",
                "assets/icon.png",
                "assets/icon-dark.png",
                "assets/logo.png",
                "assets/logo-dark.png",
            }:
                raise ValueError(f"Unexpected package file: {relative}")
            data = path.read_bytes()
            if path.suffix == ".json":
                data = (
                    data.decode()
                    .replace(origins["production"], origins[stage])
                    .encode()
                )
                json.loads(data)
            info = ZipInfo(relative, (2026, 1, 1, 0, 0, 0))
            info.create_system = 3
            info.external_attr = 0o100644 << 16
            archive.writestr(info, data, compress_type=ZIP_DEFLATED, compresslevel=9)
    print(destination.relative_to(ROOT))


if __name__ == "__main__":
    for environment in origins:
        build(environment)
