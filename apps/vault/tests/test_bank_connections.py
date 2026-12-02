"""Browser-started bank grants with real MCP stdio clients and encrypted fixtures."""

import asyncio
import json
import shlex
import stat
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch

from sharedmind_vault import banks, review
from sharedmind_vault.bank_connections import BankConnections, attach_command, supported
from sharedmind_vault.database import VaultError, open_vault
from sharedmind_vault.ingest import import_file

SECRET = "synthetic GUI bank connection only"


def fixture(root):
    path = root / "private.smvault"
    with open_vault(path, SECRET, create=True) as db:
        ids = []
        for index, (account, bank, wording) in enumerate(
            [
                ("Demo", "Chosen bank", "Use teal paper."),
                ("Demo", "Other bank", "Keep the budget private."),
                ("Other", "Chosen bank", "Other account private wording."),
            ]
        ):
            source = root / f"{index}.json"
            source.write_text(
                json.dumps(
                    [
                        {
                            "id": str(index),
                            "current_node": "n",
                            "mapping": {
                                "n": {
                                    "message": {
                                        "author": {"role": "user"},
                                        "content": {"parts": ["I prefer green tea."]},
                                    }
                                }
                            },
                        }
                    ]
                )
            )
            receipt = import_file(db, source, account)
            version = db.execute(
                "SELECT version FROM appearances WHERE snapshot=?",
                (receipt["snapshot"],),
            ).fetchone()[0]
            [candidate] = review.compile_and_store(db, account, version)["candidates"]
            review.decide(
                db, account, candidate["id"], "kept", f"Note {index}", wording
            )
            banks.create_bank(db, account, bank)
            banks.add_to_bank(db, account, bank, candidate["id"])
            ids.append(candidate["id"])
    return path, ids


class CommandTests(unittest.TestCase):
    def test_source_venv_and_packaged_paths_are_literal_not_shell_code(self):
        executable = "/Applications/SharedMind Vault's $(touch BAD).app/Contents/Resources/engine/sharedmind-engine"
        endpoint = Path("/tmp/a 'quoted' $(touch BAD)/mcp.sock")
        with (
            patch.object(sys, "executable", executable),
            patch.object(sys, "frozen", True, create=True),
        ):
            args = attach_command(endpoint)
            self.assertEqual(
                shlex.split(shlex.join(args)),
                [executable, "bank", "attach", str(endpoint)],
            )
        with patch.object(sys, "executable", "/tmp/project/.venv/bin/python"):
            self.assertEqual(
                attach_command(endpoint)[:3],
                ["/tmp/project/.venv/bin/python", "-m", "sharedmind_vault.cli"],
            )

    def test_copyable_shell_command_does_not_expand_an_executable_path(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            executable = root / "SharedMind $(touch PWN)'s helper"
            executable.write_text("#!/bin/sh\nprintf '%s\\n' \"$@\"\n")
            executable.chmod(0o700)
            with (
                patch.object(sys, "executable", str(executable)),
                patch.object(sys, "frozen", True, create=True),
            ):
                command = shlex.join(
                    attach_command(Path("/tmp/literal 'quoted'/mcp.sock"))
                )
            result = subprocess.run(
                ["/bin/sh", "-c", command],
                cwd=root,
                capture_output=True,
                text=True,
                check=True,
            )
            self.assertEqual(
                result.stdout.splitlines(),
                ["bank", "attach", "/tmp/literal 'quoted'/mcp.sock"],
            )
            self.assertFalse((root / "PWN").exists())


@unittest.skipUnless(supported(), "requires local Unix sockets and MCP extra")
class BankConnectionTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.vault, self.ids = fixture(self.root)
        self.manager = BankConnections(self.vault, SECRET)
        self.addCleanup(self.manager.close)

    def start(self, seconds=30, client="claude"):
        return self.manager.start(
            "Demo", "Chosen bank", client, deadline=time.monotonic() + seconds
        )

    async def test_one_bank_official_client_rechecks_current_membership_and_revoke(
        self,
    ):
        from mcp import Client, MCPError, StdioServerParameters

        grant = self.start()
        args = shlex.split(grant["attach"])
        endpoint = Path(args[-1])
        self.assertEqual(stat.S_IMODE(endpoint.parent.stat().st_mode), 0o700)
        self.assertEqual(stat.S_IMODE(endpoint.stat().st_mode), 0o600)
        self.assertIsNone(self.manager.status("Other", "Chosen bank"))
        self.assertIsNone(self.manager.status("Demo", "Other bank"))
        with self.assertRaises(VaultError):
            self.manager.revoke("Other", "Chosen bank", grant["id"])
        for private in (SECRET, str(self.vault), self.ids[0], "Chosen bank", "Demo"):
            self.assertNotIn(private, grant["registration"])
        self.assertEqual(
            shlex.split(grant["registration"])[:6],
            ["claude", "mcp", "add", "--scope", "local", "--transport"],
        )
        async with Client(
            StdioServerParameters(command=args[0], args=args[1:]),
            read_timeout_seconds=3,
            mode="legacy",
        ) as client:
            self.assertEqual(
                {tool.name for tool in (await client.list_tools()).tools},
                {"search_memories", "read_memory"},
            )
            self.assertFalse(endpoint.exists())
            self.assertEqual(
                self.manager.status("Demo", "Chosen bank")["state"], "connected"
            )
            for identifier in self.ids[1:]:
                self.assertTrue(
                    (await client.call_tool("read_memory", {"id": identifier})).is_error
                )
            reply = await client.call_tool("read_memory", {"id": self.ids[0]})
            self.assertEqual(
                reply.structured_content["memory"]["text"], "Use teal paper."
            )
            with open_vault(self.vault, SECRET) as db:
                banks.remove_from_bank(db, "Demo", "Chosen bank", self.ids[0])
            self.assertTrue(
                (await client.call_tool("read_memory", {"id": self.ids[0]})).is_error
            )
            with self.assertRaises(VaultError):
                self.start()
            self.manager.revoke("Demo", "Chosen bank", grant["id"])
            self.assertEqual(
                self.manager.status("Demo", "Chosen bank")["state"], "revoked"
            )
            with self.assertRaises(MCPError):
                await client.list_tools()
        self.assertFalse(endpoint.parent.exists())

    async def test_expiry_closes_an_already_connected_client_and_allows_fresh_grant(
        self,
    ):
        from mcp import Client, MCPError, StdioServerParameters

        grant = self.start(seconds=2, client="gemini")
        args = shlex.split(grant["attach"])
        self.assertIn("--scope project", grant["registration"])
        async with Client(
            StdioServerParameters(command=args[0], args=args[1:]),
            read_timeout_seconds=3,
            mode="legacy",
        ) as client:
            await client.list_tools()
            await asyncio.sleep(2.1)
            self.assertEqual(
                self.manager.status("Demo", "Chosen bank")["state"], "expired"
            )
            with self.assertRaises(MCPError):
                await client.call_tool("read_memory", {"id": self.ids[0]})
        fresh = self.start()
        self.assertNotEqual(fresh["id"], grant["id"])
        self.assertNotEqual(fresh["alias"], grant["alias"])
        self.manager.revoke_account("Demo")
        self.assertEqual(self.manager.status("Demo", "Chosen bank")["state"], "revoked")

    async def test_startup_unknown_bank_waiting_expiry_shutdown_and_key_queue_cleanup(
        self,
    ):
        with self.assertRaises(VaultError):
            BankConnections(self.vault, "wrong synthetic key")
        self.assertTrue(self.manager._key.empty())
        with self.assertRaises(VaultError):
            self.manager.start(
                "Other", "Other bank", "claude", deadline=time.monotonic() + 30
            )
        grant = self.start(seconds=1.2)
        endpoint = Path(shlex.split(grant["attach"])[-1])
        await asyncio.sleep(1.3)
        self.assertEqual(self.manager.status("Demo", "Chosen bank")["state"], "expired")
        self.assertFalse(endpoint.exists())
        fresh = self.start()
        endpoint = Path(shlex.split(fresh["attach"])[-1])
        self.manager.close()
        self.assertFalse(endpoint.parent.exists())
        self.assertFalse(self.manager._worker.is_alive())


if __name__ == "__main__":
    unittest.main()
