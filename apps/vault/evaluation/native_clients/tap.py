"""Forward new-line JSON-RPC and record method and expected tool names only."""

import json
import subprocess
import sys
import threading
from pathlib import Path

METHODS = {
    "initialize",
    "notifications/initialized",
    "ping",
    "server/discover",
    "tools/list",
    "tools/call",
    "resources/list",
    "prompts/list",
}
TOOLS = {"read_memory", "search_memories"}


def observe(
    record: Path, pending: dict, gate: threading.Lock, line: bytes, incoming: bool
):
    try:
        message = json.loads(line)
    except (ValueError, UnicodeError):
        return
    if not isinstance(message, dict):
        return
    with gate:
        if incoming:
            name = message.get("method")
            if not isinstance(name, str):
                return
            event = {"request": name if name in METHODS else "other"}
            if "id" in message:
                pending[message["id"]] = name
        else:
            name = pending.pop(message.get("id"), None)
            if name not in METHODS:
                return
            value = message.get("result")
            event = {"response": name, "success": isinstance(value, dict)}
            if isinstance(value, dict) and name == "tools/list":
                tools = value.get("tools", [])
                event["tools"] = [
                    item["name"] if item["name"] in TOOLS else "other"
                    for item in tools
                    if isinstance(item, dict) and isinstance(item.get("name"), str)
                ]
            if isinstance(value, dict) and name == "initialize":
                capability = value.get("capabilities", {})
                event["tool_capability"] = "tools" in capability
                event["protocol_version"] = value.get("protocolVersion")
        with record.open("a", encoding="utf-8") as log:
            log.write(json.dumps(event) + "\n")


def main():
    record = Path(sys.argv[1])
    pending = {}
    gate = threading.Lock()
    with subprocess.Popen(
        sys.argv[2:],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
    ) as child:

        def to_server():
            with child.stdin:
                try:
                    for line in sys.stdin.buffer:
                        observe(record, pending, gate, line, incoming=True)
                        child.stdin.write(line)
                        child.stdin.flush()
                except BrokenPipeError:
                    pass

        threading.Thread(target=to_server, daemon=True).start()
        try:
            for line in child.stdout:
                observe(record, pending, gate, line, incoming=False)
                sys.stdout.buffer.write(line)
                sys.stdout.buffer.flush()
        except BrokenPipeError:
            child.terminate()
    return child.returncode


if __name__ == "__main__":
    raise SystemExit(main())
