"""Build deterministic production and private staging ZIPs from the same package."""

from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipInfo, ZipFile
import argparse
import json
import shutil

ROOT = Path(__file__).resolve().parents[1]
source = ROOT / "plugin"
origins = {
    "production": "https://sharedmind.alliecatowo.workers.dev",
    "staging": "https://sharedmind-staging.alliecatowo.workers.dev",
}
package_files = {
    "plugin.json",
    "mcp.json",
    "skills/get-started/SKILL.md",
    "assets/icon.png",
    "assets/icon-dark.png",
    "assets/logo.png",
    "assets/logo-dark.png",
}


def validate_transport(files, origin):
    config = json.loads(files["mcp.json"])
    if set(config) != {"$schema", "mcpServers"} or set(config["mcpServers"]) != {"sharedmind"}:
        raise ValueError("The package must use only the SharedMind MCP server.")
    server = config["mcpServers"]["sharedmind"]
    if set(server) != {"type", "url", "extensions"} or server["type"] != "streamable-http" or server["url"] != origin + "/mcp":
        raise ValueError("Only the configured HTTPS SharedMind endpoint may be packaged.")
    required_auth = {
        "type": "oauth",
        "client": {"mode": "dcr"},
        "baseScopes": ["sharedmind:read", "sharedmind:write", "sharedmind:events", "offline_access"],
    }
    if server["extensions"] != {"com.openai": {"auth": required_auth}}:
        raise ValueError("Packaged authentication must use SharedMind OAuth with the reviewed scopes.")


def validate_listing(files):
    extension = json.loads(files["plugin.json"])["extensions"]["com.openai"]
    if set(extension) != {"interface", "onboardingSkill", "review", "publication"}:
        raise ValueError("Unexpected OpenAI plugin extension.")
    interface = extension["interface"]
    for field in ("displayName", "shortDescription"):
        value = interface[field]
        if not isinstance(value, str) or not value.strip() or len(value) > 30:
            raise ValueError(f"{field} must contain 1 to 30 characters.")
    references = [extension["onboardingSkill"]]
    references.extend(
        interface[field]
        for field in ("composerIcon", "composerIconDark", "logo", "logoDark")
    )
    for reference in references:
        if not reference.startswith("./") or reference[2:] not in files:
            raise ValueError(f"Referenced package file is missing: {reference}")


def build(stage):
    destination = ROOT / "artifacts" / f"sharedmind-{stage}.zip"
    destination.parent.mkdir(exist_ok=True)
    files = {}
    for path in sorted(source.rglob("*")):
        if path.is_symlink():
            raise ValueError(f"Symbolic link in plugin: {path.relative_to(source)}")
        if not path.is_file():
            continue
        relative = path.relative_to(source).as_posix()
        if relative not in package_files:
            raise ValueError(f"Unexpected package file: {relative}")
        data = path.read_bytes()
        if path.suffix == ".json":
            data = data.decode().replace(origins["production"], origins[stage]).encode()
            json.loads(data)
        files[relative] = data
    missing = package_files - files.keys()
    if missing:
        raise ValueError("Missing package files: " + ", ".join(sorted(missing)))
    validate_transport(files, origins[stage])
    validate_listing(files)

    with ZipFile(destination, "w") as archive:
        for relative, data in files.items():
            info = ZipInfo(relative, (2026, 1, 1, 0, 0, 0))
            info.create_system = 3
            info.external_attr = 0o100644 << 16
            archive.writestr(info, data, compress_type=ZIP_DEFLATED, compresslevel=9)
    print(destination.relative_to(ROOT))


def export_marketplace(destination):
    """Materialize only the reviewed catalog, instructions, and production package."""
    catalog_path = Path(".agents/plugins/marketplace.json")
    catalog = json.loads((ROOT / catalog_path).read_text())
    entries = catalog["plugins"]
    if len(entries) != 1 or entries[0]["name"] != "sharedmind" or entries[0]["source"] != {"source": "local", "path": "./plugin"}:
        raise ValueError("Marketplace must contain only the local SharedMind plugin.")
    destination.mkdir(parents=True, exist_ok=False)
    (destination / catalog_path.parent).mkdir(parents=True)
    shutil.copyfile(ROOT / catalog_path, destination / catalog_path)
    shutil.copyfile(ROOT / "docs/marketplace/README.md", destination / "README.md")
    with ZipFile(ROOT / "artifacts/sharedmind-production.zip") as archive:
        if set(archive.namelist()) != package_files:
            raise ValueError("Unexpected production archive contents.")
        for name in sorted(package_files):
            target = destination / "plugin" / name
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(archive.read(name))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--marketplace-out", type=Path, help="Write a distribution-only repository tree to a new directory")
    args = parser.parse_args()
    for environment in origins:
        build(environment)
    if args.marketplace_out:
        export_marketplace(args.marketplace_out)
