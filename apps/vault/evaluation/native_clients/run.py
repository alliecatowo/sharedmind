#!/usr/bin/env python3
"""Probe installed MCP clients against fictional Vault data with IP network blocked."""

from __future__ import annotations

import argparse
import json
import os
import pty
import re
import select
import signal
import socket
import subprocess
import sys
import tempfile
import time
from contextlib import contextmanager
from pathlib import Path

from sharedmind_vault import banks, database
from sharedmind_vault.ingest import import_file
from sharedmind_vault.review import compile_and_store, decide

MANAGED = (
    "/Library/Application Support/ClaudeCode/managed-settings.json",
    "/Library/Application Support/ClaudeCode/managed-mcp.json",
    "/Library/Managed Preferences/com.anthropic.claudecode.plist",
    "/Library/Application Support/GeminiCli/settings.json",
    "/Library/Application Support/GeminiCli/system-defaults.json",
)
PASSPHRASE = "synthetic native-client trial only"
SERVER = "sharedmind-fixture"
TAP = Path(__file__).with_name("tap.py").resolve()
SANDBOX = "/usr/bin/sandbox-exec"


def bank_fixture(root: Path) -> Path:
    source = root / "fixture-conversations.json"
    source.write_text(
        json.dumps(
            [
                {
                    "id": "fixture",
                    "title": "Fictional conversation",
                    "current_node": "one",
                    "mapping": {
                        "one": {
                            "parent": None,
                            "children": [],
                            "message": {
                                "author": {"role": "user"},
                                "content": {
                                    "parts": ["I prefer blue paper for diagrams."]
                                },
                            },
                        }
                    },
                }
            ]
        )
    )
    vault = root / "fixture.smvault"
    with database.open_vault(vault, PASSPHRASE, create=True) as db:
        imported = import_file(db, source, "fixture")
        version = db.execute(
            "SELECT version FROM appearances WHERE snapshot=?", (imported["snapshot"],)
        ).fetchone()[0]
        [candidate] = compile_and_store(db, "fixture", version)["candidates"]
        candidate_id = candidate["id"]
        decide(
            db,
            "fixture",
            candidate_id,
            "kept",
            "Diagrams",
            "Use blue paper for diagrams.",
        )
        banks.create_bank(db, "fixture", "Compatibility")
        banks.add_to_bank(db, "fixture", "Compatibility", candidate_id)
    return vault


def environment(root: Path, node: Path) -> dict:
    paths = [str(node.parent), "/usr/bin", "/bin", "/usr/sbin", "/sbin"]
    return {
        "PATH": os.pathsep.join(paths),
        "LANG": "en_US.UTF-8",
        "TERM": "dumb",
        "NO_COLOR": "1",
        "PYTHONDONTWRITEBYTECODE": "1",
        "TMPDIR": str(root),
        "CLAUDE_CONFIG_DIR": str(root / "claude-state"),
        "GEMINI_CLI_HOME": str(root / "gemini-state"),
        "GEMINI_CLI_TRUST_WORKSPACE": "true",
        "GEMINI_CLI_SYSTEM_DEFAULTS_PATH": str(root / "empty-policy.json"),
        "GEMINI_CLI_SYSTEM_SETTINGS_PATH": str(root / "empty-policy.json"),
        "GEMINI_CLI_TRUSTED_FOLDERS_PATH": str(root / "trusted-folders.json"),
        "DISABLE_AUTOUPDATER": "1",
    }


@contextmanager
def bank_socket(vault: Path, env: dict):
    read_fd, write_fd = os.pipe()
    try:
        with subprocess.Popen(
            [
                sys.executable,
                "-m",
                "sharedmind_vault.cli",
                "--vault",
                str(vault),
                "bank",
                "connect",
                "Compatibility",
                "--account",
                "fixture",
                "--unlock-fd",
                str(read_fd),
            ],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.PIPE,
            env=env,
            pass_fds=(read_fd,),
            start_new_session=True,
        ) as owner:
            os.close(read_fd)
            read_fd = -1
            os.write(write_fd, (PASSPHRASE + "\n").encode())
            os.close(write_fd)
            write_fd = -1
            path = None
            try:
                ready, _, _ = select.select([owner.stderr], [], [], 8)
                notice = owner.stderr.readline().decode() if ready else ""
                if not notice.startswith("Bank MCP socket: "):
                    raise RuntimeError(
                        "The fictional bank did not open its local socket."
                    )
                path = Path(notice.strip().removeprefix("Bank MCP socket: "))
                yield path
            finally:
                if owner.poll() is None:
                    owner.send_signal(signal.SIGINT)
                    try:
                        owner.wait(3)
                    except subprocess.TimeoutExpired:
                        owner.kill()
                        owner.wait(3)
                if path and path.parent.name.startswith("smvault-"):
                    path.unlink(missing_ok=True)
                    try:
                        path.parent.rmdir()
                    except FileNotFoundError:
                        pass
    finally:
        for fd in (read_fd, write_fd):
            if fd >= 0:
                os.close(fd)


def sandbox(root: Path, allowed_read: list[Path], socket_path: Path) -> Path:
    def scope(path):
        return f"(subpath {json.dumps(str(path))})"

    # Client code under the installed runtimes may be read. Personal profiles,
    # credentials, the Vault database, and every filesystem write outside the
    # disposable client folder are fenced by the OS.
    profile = [
        "(version 1)",
        "(allow default)",
        "(deny network*)",
        f"(allow network-outbound (remote unix-socket (path-literal {json.dumps(str(socket_path))})))",
        f"(allow network-outbound (remote unix-socket (path-literal {json.dumps(str(socket_path.resolve()))})))",
        "(deny file-write*)",
        f'(allow file-write* {scope(root)} (literal "/dev/null"))',
        f"(deny file-read* {scope(Path.home())} {scope(root.parent)})",
        "(allow file-read-metadata)",
        f"(allow file-read* {' '.join(scope(path) for path in [root, *allowed_read])})",
        '(deny process-exec (literal "/usr/bin/open"))',
        '(deny mach-lookup (global-name "com.apple.securityd") (global-name "com.apple.secd") (global-name "com.apple.securityd.xpc"))',
    ]
    path = root / "client.sb"
    path.write_text("\n".join(profile) + "\n", encoding="utf-8")
    return path


def launch(profile: Path, command: list[str], root: Path, env: dict):
    return subprocess.run(
        [SANDBOX, "-f", str(profile), *command],
        cwd=root,
        env=env,
        stdin=subprocess.DEVNULL,
        capture_output=True,
        text=True,
        timeout=20,
        check=False,
    )


def verify_isolation(profile: Path, root: Path, env: dict):
    # Try the sandbox against an actual listening IPv4 socket, without any WAN access.
    # A surprising allow here ends the run before any vendor client is launched.
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as listener:
        listener.bind(("127.0.0.1", 0))
        listener.listen()
        child = launch(
            profile,
            [
                sys.executable,
                "-c",
                (
                    "import errno, socket,sys\n"
                    "try:\n"
                    " with open(sys.argv[2], 'rb') as fixture: fixture.read(1)\n"
                    "except OSError as e:\n"
                    " if e.errno not in (errno.EPERM, errno.EACCES): sys.exit(2)\n"
                    "else: sys.exit(3)\n"
                    "try:\n"
                    " s=socket.socket(); s.settimeout(1)\n"
                    " s.connect(('127.0.0.1',int(sys.argv[1])))\n"
                    "except OSError as e: sys.exit(0 if e.errno in (errno.EPERM,errno.EACCES) else 4)\n"
                    "sys.exit(5)"
                ),
                str(listener.getsockname()[1]),
                str(root.parent / "fixture-conversations.json"),
            ],
            root,
            env,
        )
        if child.returncode != 0:
            raise RuntimeError(
                "The disposable client sandbox did not deny IP connections and raw fixture reads."
            )


def mcp_arguments(binary, name, endpoint, record):
    attach = [
        sys.executable,
        str(TAP),
        str(record),
        sys.executable,
        "-m",
        "sharedmind_vault.cli",
        "bank",
        "attach",
        str(endpoint),
    ]
    configure = [str(binary), "mcp", "add", "--scope"]
    if name == "claude":
        return [*configure, "local", "--transport", "stdio", SERVER, "--", *attach]
    return [*configure, "project", "--transport", "stdio", SERVER, *attach]


def guest_ui(profile, root, env, binary):
    # Observe the unauthenticated startup only. Never send keystrokes, choose a
    # login option, or enter any text that could be treated as a model prompt.
    master, slave = pty.openpty()
    try:
        with subprocess.Popen(
            [SANDBOX, "-f", str(profile), str(binary)],
            cwd=root,
            env={**env, "TERM": "xterm-256color"},
            stdin=slave,
            stdout=slave,
            stderr=slave,
            start_new_session=True,
        ) as child:
            try:
                os.close(slave)
                slave = -1
                captured = b""
                deadline = time.monotonic() + 10
                auth = re.compile(
                    rb"Login with Google|Select an authentication method|Choose an authentication method",
                    re.IGNORECASE,
                )
                while time.monotonic() < deadline and len(captured) < 65536:
                    available, _, _ = select.select(
                        [master], [], [], max(0, deadline - time.monotonic())
                    )
                    if not available:
                        break
                    try:
                        captured += os.read(master, 4096)
                    except OSError:
                        break
                    if match := auth.search(captured):
                        return {
                            "status": "authentication chooser",
                            "observed": match[0].decode(),
                        }
                return {
                    "status": "no authenticated prompt observed",
                    "returncode": child.poll(),
                }
            finally:
                if child.poll() is None:
                    child.terminate()
                    try:
                        child.wait(3)
                    except subprocess.TimeoutExpired:
                        child.kill()
                        child.wait(3)
    finally:
        if slave >= 0:
            os.close(slave)
        os.close(master)


def probe(name, binary, root, vault, node):
    work = root / name
    work.mkdir()
    (work / "empty-policy.json").write_text("{}\n")
    (work / "claude-state").mkdir()
    (work / "gemini-state").mkdir()
    env = environment(work, node)
    record = work / "trace.jsonl"
    # Resolve symlinks before writing the allowlist. Keep the executable and
    # dependency trees only. No settings or saved sessions can be read there.
    module_tree = next(
        (parent for parent in binary.parents if parent.name == "node_modules"),
        binary.parent,
    )
    allowed = [
        node.parent.parent,
        Path(sys.executable).resolve().parent.parent,
        binary.parent if name == "claude" else module_tree,
    ]
    with bank_socket(vault, env) as endpoint:
        profile = sandbox(work, allowed, endpoint)
        verify_isolation(profile, work, env)
        version = launch(profile, [str(binary), "--version"], work, env)
        if version.returncode:
            raise RuntimeError(f"The sandboxed {name} version check failed.")
        version_text = version.stdout.strip()
        if not re.fullmatch(r"[0-9a-zA-Z.+() -]{1,100}", version_text):
            raise RuntimeError(f"The {name} version display could not be verified.")
        added = launch(
            profile, mcp_arguments(binary, name, endpoint, record), work, env
        )
        if added.returncode:
            raise RuntimeError(
                f"The disposable {name} MCP configuration could not be created."
            )
        result = launch(profile, [str(binary), "mcp", "list"], work, env)
        lines = [
            line.strip()
            for line in (result.stdout + result.stderr).splitlines()
            if SERVER in line
        ]
        display = [
            line.replace(str(work), "<disposable-workspace>")
            .replace(str(TAP), "<trace-shim>")
            .replace(str(endpoint), "<one-use-socket>")
            .replace(sys.executable, "<vault-python>")
            for line in lines
        ]
        trace = (
            [json.loads(line) for line in record.read_text().splitlines()]
            if record.exists()
            else []
        )
        outcome = {
            "version": version_text,
            "client_command": "mcp list",
            "exit_code": result.returncode,
            "display": display,
            "relay_consumed": not endpoint.exists(),
            "trace": trace,
            "tools": sorted(
                {tool for event in trace for tool in event.get("tools", [])}
            ),
        }
    if name == "gemini" and not outcome["tools"]:
        guest = root / "gemini-guest"
        guest.mkdir()
        (guest / "empty-policy.json").write_text("{}\n")
        guest_env = environment(guest, node)
        record = guest / "trace.jsonl"
        with bank_socket(vault, guest_env) as endpoint:
            guest_profile = sandbox(guest, allowed, endpoint)
            verify_isolation(guest_profile, guest, guest_env)
            configured = launch(
                guest_profile,
                mcp_arguments(binary, name, endpoint, record),
                guest,
                guest_env,
            )
            if configured.returncode == 0:
                outcome["guest_ui"] = guest_ui(guest_profile, guest, guest_env, binary)
                outcome["guest_trace"] = (
                    [json.loads(line) for line in record.read_text().splitlines()]
                    if record.exists()
                    else []
                )
    return outcome


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--claude", type=Path)
    parser.add_argument("--gemini", type=Path)
    parser.add_argument("--node", type=Path, required=True)
    args = parser.parse_args()
    if sys.platform != "darwin" or not Path(SANDBOX).is_file():
        parser.error("This trial needs the macOS sandbox executable.")
    if any(Path(path).exists() for path in MANAGED):
        parser.error(
            "Managed client settings are present. Run the trial in a separate authorized environment."
        )
    clients = [
        (name, path.resolve(strict=True))
        for name, path in (
            ("claude", args.claude),
            ("gemini", args.gemini),
        )
        if path
    ]
    if not clients:
        parser.error("Select one or both installed native clients.")
    with tempfile.TemporaryDirectory(
        prefix="sharedmind-mcp-compatibility-"
    ) as temporary:
        root = Path(temporary).resolve()
        vault = bank_fixture(root)
        outcomes = {}
        for name, binary in clients:
            outcomes[name] = probe(
                name, binary, root, vault, args.node.resolve(strict=True)
            )
        print(json.dumps(outcomes, indent=2, ensure_ascii=False))


if __name__ == "__main__":
    main()
