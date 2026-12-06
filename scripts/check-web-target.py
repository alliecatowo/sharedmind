"""Verify an exported installation guide and archive against the selected Worker before deployment."""
import json
from pathlib import Path
import sys
from zipfile import ZipFile, is_zipfile

root = Path(__file__).resolve().parents[1]
target = sys.argv[1] if len(sys.argv) == 2 else ""
if target not in {"development", "staging", "production"}:
    raise SystemExit("Choose development, staging or production.")
worker = json.loads((root / "apps/api/wrangler.json").read_text())
origin = (worker if target == "development" else worker["env"][target])["vars"]["ORIGIN"]
out = root / "apps/web/out"
binary = out / "downloads/sharedmind-plugin.zip"
guide = (out / "install/index.html").read_text()
if origin + "/mcp" not in guide:
    raise SystemExit("The installation guide does not point to the selected Worker's MCP endpoint.")
if target == "development":
    if binary.exists() and is_zipfile(binary):
        raise SystemExit("The local development export contains a hosted plugin.")
else:
    with ZipFile(binary) as archive:
        package = json.loads(archive.read("plugin.json"))
        name = package["extensions"]["com.openai"]["interface"]["displayName"]
        if name != ("SharedMind Staging" if target == "staging" else "SharedMind"):
            raise SystemExit("The install package has the wrong display name for this environment.")
        server = json.loads(archive.read("mcp.json"))["mcpServers"]["sharedmind"]
        auth = server["extensions"]["com.openai"]["auth"]
        expected = (origin, origin + "/mcp", origin + "/authorize", origin + "/oauth/token", origin + "/oauth/register")
        actual = (package["homepage"], server["url"], auth["authorizationUrl"], auth["tokenUrl"], auth["registrationUrl"])
        if actual != expected:
            raise SystemExit("The downloadable plugin or its OAuth configuration points to the wrong environment.")
print(f"Verified installation target {target} ({origin}).")
