"""Scan every Dockerfile in the selected Wrangler environment before a manual release."""
import argparse
import json
import os
from pathlib import Path
import subprocess

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("target", choices=("staging", "production"))
target = parser.parse_args().target
api = Path(__file__).resolve().parents[1] / "apps/api"
containers = json.loads((api / "wrangler.json").read_text())["env"][target]["containers"]
if not containers:
    raise SystemExit(f"No release containers configured for {target}.")

grype = os.environ.get("GRYPE", "grype")
env = {**os.environ, "GRYPE_CHECK_FOR_APP_UPDATE": "false", "GRYPE_DB_REQUIRE_UPDATE_CHECK": "true"}
subprocess.run([grype, "db", "update"], env=env, check=True)
env.update(GRYPE_DB_AUTO_UPDATE="false", GRYPE_DB_VALIDATE_AGE="true")
for container in containers:
    tag = "sharedmind-release-scan:" + container["class_name"].lower()
    print(f"Scanning {container['class_name']} for {target}", flush=True)
    # Match Wrangler's linux/amd64 build, including the Dockerfile on stdin, so
    # its later deploy on this runner can reuse the already-scanned build layers.
    build = ["docker", "build", "--load", "-t", tag, "--platform", "linux/amd64", "--provenance=false"]
    for name, value in container.get("image_vars", {}).items():
        build.extend(["--build-arg", f"{name}={value}"])
    with (api / container["image"]).open("rb") as dockerfile:
        subprocess.run([*build, "-f", "-", container["image_build_context"]], cwd=api, stdin=dockerfile, check=True)
    subprocess.run([grype, "docker:" + tag, "--fail-on", "high"], env=env, check=True)
