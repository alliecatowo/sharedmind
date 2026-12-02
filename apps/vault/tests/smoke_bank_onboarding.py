"""Installed vendor discovery against browser-style grants, IP network fenced.

Uses the existing isolated native-client harness; never logs in, prompts a model,
or writes the owner's client configuration. All Vault data is synthetic.
"""

import argparse
import importlib.util
import json
import shlex
import sys
import tempfile
import time
from contextlib import contextmanager
from pathlib import Path

from sharedmind_vault.bank_connections import BankConnections


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--claude", type=Path, required=True)
    parser.add_argument("--gemini", type=Path, required=True)
    parser.add_argument("--node", type=Path, required=True)
    args = parser.parse_args()
    source = Path(__file__).resolve().parents[1] / "evaluation/native_clients/run.py"
    spec = importlib.util.spec_from_file_location("native_probe", source)
    probe = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(probe)
    if sys.platform != "darwin" or any(Path(path).exists() for path in probe.MANAGED):
        parser.error(
            "Use an authorized Mac without machine-managed client preferences."
        )
    node = args.node.resolve(strict=True)
    with tempfile.TemporaryDirectory(prefix="sharedmind-bank-onboarding-") as directory:
        root = Path(directory).resolve()
        vault = probe.bank_fixture(root)
        manager = BankConnections(vault, probe.PASSPHRASE)
        try:
            outcomes = {}
            for name, binary in [
                ("claude", args.claude.resolve(strict=True)),
                ("gemini", args.gemini.resolve(strict=True)),
            ]:
                grant = manager.start(
                    "fixture", "Compatibility", name, deadline=time.monotonic() + 90
                )
                endpoint = Path(shlex.split(grant["attach"])[-1])
                work = root / f"exact-{name}"
                work.mkdir()
                (work / "empty-policy.json").write_text("{}")
                env = probe.environment(work, node)
                module_tree = next(
                    (p for p in binary.parents if p.name == "node_modules"),
                    binary.parent,
                )
                profile = probe.sandbox(
                    work,
                    [
                        node.parent.parent,
                        Path(sys.executable).resolve().parent.parent,
                        binary.parent if name == "claude" else module_tree,
                    ],
                    endpoint,
                )
                probe.verify_isolation(profile, work, env)
                command = shlex.split(grant["registration"])
                command[0] = str(binary)
                registered = probe.launch(profile, command, work, env)
                if registered.returncode:
                    raise RuntimeError(f"The isolated {name} registration failed.")
                health = probe.launch(profile, [str(binary), "mcp", "list"], work, env)
                if (
                    health.returncode
                    or "Connected" not in health.stdout + health.stderr
                ):
                    raise RuntimeError(
                        f"The isolated {name} generated-command connection failed."
                    )
                state_files = [path for path in work.rglob("*.json") if path.is_file()]
                for path in state_files:
                    if probe.PASSPHRASE in path.read_text(errors="replace") or str(
                        vault
                    ) in path.read_text(errors="replace"):
                        raise RuntimeError(
                            "A client configuration contained forbidden unlock metadata."
                        )
                manager.revoke("fixture", "Compatibility", grant["id"])
                outcomes[name] = {
                    "exact_generated_registration_connected": True,
                    "isolated_project_config_only": True,
                }

            # Follow up with the existing method-name-only trace shim. This proves
            # native catalog discovery separately from each exact command's health.
            @contextmanager
            def browser_socket(_vault, _env):
                grant = manager.start(
                    "fixture",
                    "Compatibility",
                    current_client,
                    deadline=time.monotonic() + 90,
                )
                try:
                    yield Path(shlex.split(grant["attach"])[-1])
                finally:
                    manager.revoke("fixture", "Compatibility", grant["id"])

            probe.bank_socket = browser_socket
            for name, binary in [
                ("claude", args.claude.resolve()),
                ("gemini", args.gemini.resolve()),
            ]:
                current_client = name
                outcomes[name]["instrumented_discovery"] = probe.probe(
                    name, binary, root, vault, node
                )
            print(json.dumps(outcomes, indent=2))
        finally:
            manager.close()


if __name__ == "__main__":
    main()
