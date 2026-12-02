"""Actual frozen viewer → generated attach command → official MCP client.

Only disposable fictional banks; no external clients, config or network service.
"""

import argparse
import asyncio
import http.client
import json
import os
import re
import select
import shlex
import signal
import subprocess
import tempfile
import time
from pathlib import Path
from urllib.parse import urlsplit

from mcp import Client, MCPError, StdioServerParameters
from test_bank_connections import SECRET, fixture


async def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("bundle", type=Path)
    bundle = parser.parse_args().bundle.resolve()
    engine = bundle / "Contents/Resources/engine/sharedmind-engine"
    subprocess.run(  # noqa: ASYNC221 - startup before any protocol task exists.
        ["/usr/bin/codesign", "--verify", "--deep", "--strict", str(bundle)], check=True
    )
    env = {
        key: value
        for key, value in os.environ.items()
        if key not in {"PYTHONHOME", "PYTHONPATH", "UV_PROJECT_ENVIRONMENT"}
    }
    env["PATH"] = "/nonexistent"
    with tempfile.TemporaryDirectory(prefix="sharedmind-frozen-bank-") as directory:
        vault, ids = fixture(Path(directory))
        with subprocess.Popen(  # noqa: ASYNC220 - bounded owner fixture, joined in finally.
            [
                str(engine),
                "--vault",
                str(vault),
                "--passphrase-stdin",
                "browse",
                "--review",
                "--no-open",
            ],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            env=env,
            cwd=directory,
        ) as owner:
            owner.stdin.write((SECRET + "\n").encode())
            owner.stdin.flush()
            try:
                captured = b""
                deadline = time.monotonic() + 15
                while time.monotonic() < deadline:
                    ready, _, _ = select.select([owner.stdout], [], [], 0.2)
                    if ready:
                        captured += os.read(owner.stdout.fileno(), 4096)
                    if match := re.search(
                        rb"http://127\.0\.0\.1:\d+/#([A-Za-z0-9_-]+)", captured
                    ):
                        break
                else:
                    raise RuntimeError("The frozen synthetic viewer did not start.")
                link = match[0].decode()
                parts = urlsplit(link)
                origin = f"{parts.scheme}://{parts.netloc}"
                cookie = None

                def request(path, body, token=None):
                    nonlocal cookie
                    connection = http.client.HTTPConnection(
                        parts.hostname, parts.port, timeout=5
                    )
                    headers = {"Origin": origin, "Content-Type": "application/json"}
                    if cookie:
                        headers["Cookie"] = cookie
                    if token:
                        headers["X-SharedMind-Review"] = token
                    try:
                        connection.request("POST", path, json.dumps(body), headers)
                        result = connection.getresponse()
                        if result.getheader("Set-Cookie"):
                            cookie = result.getheader("Set-Cookie").split(";", 1)[0]
                        payload = json.loads(result.read())
                        if result.status != 200:
                            raise RuntimeError(
                                "A frozen local authorization step failed."
                            )
                        return payload
                    finally:
                        connection.close()

                request("/session", {"secret": parts.fragment})
                grant = request(
                    "/api/review/confirm", {"account": "Demo", "confirmation": "Demo"}
                )
                opened = request(
                    "/api/bank-link/start",
                    {"account": "Demo", "name": "Chosen bank", "client": "claude"},
                    grant["reviewToken"],
                )["connection"]
                args = shlex.split(opened["attach"])
                assert args[0] == str(engine)
                assert args[1:3] == ["bank", "attach"]
                assert (
                    SECRET not in opened["registration"]
                    and str(vault) not in opened["registration"]
                )
                async with Client(
                    StdioServerParameters(command=args[0], args=args[1:], env=env),
                    read_timeout_seconds=3,
                    mode="legacy",
                ) as client:
                    assert {
                        tool.name for tool in (await client.list_tools()).tools
                    } == {"search_memories", "read_memory"}
                    assert (
                        await client.call_tool("read_memory", {"id": ids[0]})
                    ).structured_content["memory"]["text"] == "Use teal paper."
                    assert (
                        await client.call_tool("read_memory", {"id": ids[1]})
                    ).is_error
                    assert (
                        await client.call_tool("read_memory", {"id": ids[2]})
                    ).is_error
                    request(
                        "/api/bank-link/revoke",
                        {"account": "Demo", "name": "Chosen bank", "id": opened["id"]},
                    )
                    try:
                        await client.list_tools()
                    except MCPError:
                        pass
                    else:
                        raise AssertionError(
                            "Revocation did not close the frozen bank reader."
                        )
                print(
                    "Frozen signed viewer generated its own literal engine attach command; official MCP client read only the chosen bank and revocation ended access. No source tools or passphrase in command/config/environment."
                )
            finally:
                if owner.poll() is None:
                    owner.send_signal(signal.SIGINT)
                    try:
                        owner.wait(5)
                    except subprocess.TimeoutExpired:
                        owner.kill()
                        owner.wait(5)


if __name__ == "__main__":
    asyncio.run(main())
