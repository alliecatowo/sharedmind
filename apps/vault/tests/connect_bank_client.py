"""Synthetic browser fixture's actual MCP host. Emits protocol metadata only."""

import asyncio
import json
import shlex
import sys

from mcp import Client, MCPError, StdioServerParameters


async def run():
    command = shlex.split(sys.argv[1])
    async with Client(
        StdioServerParameters(command=command[0], args=command[1:]),
        read_timeout_seconds=3,
        mode="legacy",
    ) as client:
        tools = await client.list_tools()
        matches = await client.call_tool("search_memories", {"query": "green tea"})
        rows = matches.structured_content["matches"]
        read = (
            await client.call_tool("read_memory", {"id": rows[0]["id"]})
            if rows
            else None
        )
        print(
            json.dumps(
                {
                    "tools": sorted(tool.name for tool in tools.tools),
                    "readSucceeded": bool(read and not read.is_error),
                }
            ),
            flush=True,
        )
        await asyncio.to_thread(sys.stdin.readline)
        try:
            await client.list_tools()
        except MCPError:
            print(json.dumps({"closed": True}), flush=True)
        else:
            print(json.dumps({"closed": False}), flush=True)


asyncio.run(run())
