"""Tests with the official MCP client and real tool subprocesses."""

import asyncio
import json
import os
import shlex
import signal
import stat
import subprocess
import sys
import tempfile
import unittest
from importlib.util import find_spec
from pathlib import Path

from sharedmind_vault.bank_mcp import _client_registration_args
from sharedmind_vault.banks import add_to_bank, create_bank, remove_from_bank
from sharedmind_vault.database import VaultError, open_vault
from sharedmind_vault.ingest import import_file
from sharedmind_vault.review import compile_and_store, decide

PASSPHRASE = b"synthetic local MCP passphrase\n"


class ClientConfigurationTests(unittest.TestCase):
    def test_vendor_command_uses_project_local_scope_and_a_safe_alias(self):
        self.assertEqual(
            _client_registration_args("claude", "approved-bank"),
            [
                "claude",
                "mcp",
                "add",
                "--scope",
                "local",
                "--transport",
                "stdio",
                "approved-bank",
                "--",
            ],
        )
        self.assertEqual(
            _client_registration_args("gemini", "approved-bank"),
            [
                "gemini",
                "mcp",
                "add",
                "--scope",
                "project",
                "--transport",
                "stdio",
                "approved-bank",
            ],
        )
        for alias in ("", "with_underscore", "-flag", "first\nsecond", "a" * 49):
            with (
                self.subTest(alias=alias),
                self.assertRaisesRegex(VaultError, "server name"),
            ):
                _client_registration_args("claude", alias)


@unittest.skipUnless(
    os.name == "posix" and find_spec("mcp"), "requires POSIX and the mcp extra"
)
class BankMCPTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.vault = self.root / "local.smvault"
        self.db = self.enterContext(
            open_vault(self.vault, PASSPHRASE.decode().strip(), create=True)
        )
        self.arguments = ["-m", "sharedmind_vault.cli", "--vault", str(self.vault)]
        self.field_note = self.bank_memory(
            "personal", "Field Notes", "Heron", "Track hōjicha and herons."
        )
        self.off_limits = self.bank_memory(
            "personal", "Professional", "Budget", "Keep leadership forecasts private."
        )
        self.other_account = self.bank_memory(
            "work", "Field Notes", "Meeting", "Project timeline belongs to work."
        )

    def bank_memory(self, account, bank, title, wording):
        create_bank(self.db, account, bank)
        source = self.root / (title + ".json")
        source.write_text(
            json.dumps(
                [
                    {
                        "id": "conversation-" + title,
                        "title": "Private archive title for " + title,
                        "current_node": "private-node",
                        "mapping": {
                            "private-node": {
                                "parent": None,
                                "message": {
                                    "author": {"role": "user"},
                                    "content": {
                                        "parts": [
                                            "I prefer original unreviewed wording."
                                        ]
                                    },
                                },
                            }
                        },
                    }
                ]
            ),
            encoding="utf-8",
        )
        receipt = import_file(self.db, source, account)
        version = self.db.execute(
            "SELECT version FROM appearances WHERE snapshot=?", (receipt["snapshot"],)
        ).fetchone()[0]
        [proposal] = compile_and_store(self.db, account, version)["candidates"]
        candidate = proposal["id"]
        decide(self.db, account, candidate, "kept", title, wording)
        add_to_bank(self.db, account, bank, candidate)
        return candidate

    async def test_official_stdio_reader_is_bound_and_rechecks_revocation(self):
        from mcp import Client, StdioServerParameters

        unlock = self.root / "unlock"
        os.mkfifo(unlock, 0o600)
        with os.fdopen(
            os.open(unlock, os.O_RDWR | os.O_NONBLOCK), "wb", buffering=0
        ) as output:
            output.write(PASSPHRASE)
            launcher = """
import os, sys
fd = os.open(sys.argv[1], os.O_RDONLY)
os.set_inheritable(fd, True)
os.execv(sys.executable, [sys.executable, *sys.argv[2:], "--unlock-fd", str(fd)])
"""
            params = StdioServerParameters(
                command=sys.executable,
                args=[
                    "-c",
                    launcher,
                    str(unlock),
                    *self.arguments,
                    "bank",
                    "serve",
                    "Field Notes",
                ],
            )
            async with Client(params, read_timeout_seconds=5) as client:
                catalog = (await client.list_tools()).tools
                self.assertEqual(
                    [tool.name for tool in catalog], ["search_memories", "read_memory"]
                )
                for tool in catalog:
                    self.assertTrue(tool.annotations.read_only_hint)
                    self.assertFalse(tool.annotations.open_world_hint)
                    self.assertFalse(tool.input_schema["additionalProperties"])
                result = await client.call_tool(
                    "search_memories", {"query": "HŌJICHA heron"}
                )
                self.assertEqual(
                    result.structured_content,
                    {"matches": [{"id": self.field_note, "title": "Heron"}]},
                )
                result = await client.call_tool("read_memory", {"id": self.field_note})
                allowed = {
                    "memory": {
                        "id": self.field_note,
                        "title": "Heron",
                        "text": "Track hōjicha and herons.",
                    }
                }
                self.assertEqual(result.structured_content, allowed)
                self.assertEqual(json.loads(result.content[0].text), allowed)
                for foreign in (self.off_limits, self.other_account):
                    denied = await client.call_tool("read_memory", {"id": foreign})
                    self.assertTrue(denied.is_error)
                    self.assertIn("not found in this bank", denied.content[0].text)
                for query in (
                    "leadership",
                    "timeline",
                    "unreviewed",
                    "Private archive title",
                ):
                    result = await client.call_tool("search_memories", {"query": query})
                    self.assertEqual(result.structured_content, {"matches": []})
                extra = await client.call_tool(
                    "read_memory", {"id": self.field_note, "account": "work"}
                )
                self.assertTrue(extra.is_error)
                remove_from_bank(self.db, "personal", "Field Notes", self.field_note)
                revoked = await client.call_tool("read_memory", {"id": self.field_note})
                self.assertTrue(revoked.is_error)
                self.assertEqual(
                    (
                        await client.call_tool("search_memories", {"query": "heron"})
                    ).structured_content,
                    {"matches": []},
                )

    async def test_official_client_attaches_to_a_one_use_owner_socket_without_a_tty(
        self,
    ):
        from mcp import Client, StdioServerParameters

        read_fd, write_fd = os.pipe()
        try:
            owner = await asyncio.create_subprocess_exec(
                sys.executable,
                *self.arguments,
                "bank",
                "connect",
                "Field Notes",
                "--account",
                "work",
                "--client-config",
                "gemini",
                "--server-name",
                "approved-bank",
                "--unlock-fd",
                str(read_fd),
                stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.PIPE,
                pass_fds=(read_fd,),
                start_new_session=True,
            )
            os.write(write_fd, PASSPHRASE)
        finally:
            os.close(read_fd)
            os.close(write_fd)
        try:
            notice = (
                await asyncio.wait_for(owner.stderr.readline(), timeout=5)
            ).decode()
            self.assertTrue(notice.startswith("Bank MCP socket: "), notice)
            endpoint = Path(notice.strip().split(": ", 1)[1])
            self.assertEqual(stat.S_IMODE(endpoint.parent.stat().st_mode), 0o700)
            self.assertEqual(stat.S_IMODE(endpoint.stat().st_mode), 0o600)
            printed = (
                (await asyncio.wait_for(owner.stderr.readline(), timeout=5))
                .decode()
                .strip()
            )
            vendor, *arguments = shlex.split(printed)
            self.assertEqual(vendor, "gemini")
            self.assertEqual(
                arguments[:7],
                [
                    "mcp",
                    "add",
                    "--scope",
                    "project",
                    "--transport",
                    "stdio",
                    "approved-bank",
                ],
            )
            self.assertEqual(
                arguments[7:],
                [
                    sys.executable,
                    "-m",
                    "sharedmind_vault.cli",
                    "bank",
                    "attach",
                    str(endpoint),
                ],
            )
            for private in (
                str(self.vault),
                PASSPHRASE.decode().strip(),
                "Field Notes",
                self.other_account,
                "Project timeline",
            ):
                self.assertNotIn(private, printed)
            params = StdioServerParameters(
                command=arguments[7],
                args=arguments[8:],
            )
            async with Client(params, read_timeout_seconds=5, mode="legacy") as client:
                self.assertFalse(endpoint.exists(), "socket must be one-use")
                result = await client.call_tool(
                    "read_memory", {"id": self.other_account}
                )
                self.assertEqual(
                    result.structured_content,
                    {
                        "memory": {
                            "id": self.other_account,
                            "title": "Meeting",
                            "text": "Project timeline belongs to work.",
                        }
                    },
                )
                self.assertTrue(
                    (
                        await client.call_tool("read_memory", {"id": self.field_note})
                    ).is_error
                )
                decide(
                    self.db,
                    "work",
                    self.other_account,
                    "kept",
                    "Meeting",
                    "Revised wording.",
                )
                self.assertTrue(
                    (
                        await client.call_tool(
                            "read_memory", {"id": self.other_account}
                        )
                    ).is_error
                )
            self.assertEqual(await asyncio.wait_for(owner.wait(), timeout=5), 0)
            self.assertFalse(endpoint.parent.exists())
        finally:
            if owner.returncode is None:
                owner.send_signal(signal.SIGINT)
                try:
                    await asyncio.wait_for(owner.wait(), timeout=2)
                except TimeoutError:
                    owner.kill()
                    await owner.wait()

    async def test_missing_tty_does_not_consume_protocol_input_as_a_passphrase(self):
        for variables, reason in (
            ([], b"controlling terminal"),
            (["--passphrase-stdin"], b"reserves standard input"),
        ):
            result = await asyncio.to_thread(
                subprocess.run,
                [
                    sys.executable,
                    *self.arguments,
                    *variables,
                    "bank",
                    "serve",
                    "Field Notes",
                ],
                input=PASSPHRASE,
                capture_output=True,
                start_new_session=True,
                timeout=5,
                check=False,
            )
            self.assertEqual(result.returncode, 1, result.stderr)
            self.assertEqual(result.stdout, b"")
            self.assertIn(reason, result.stderr)
            self.assertNotIn(PASSPHRASE.strip(), result.stderr)

    async def test_mcp_launch_rejects_regular_files_as_unlock_descriptors(self):
        path = self.root / "not-an-unlock-pipe"
        path.touch()
        with path.open("rb") as source:
            result = await asyncio.to_thread(
                subprocess.run,
                [
                    sys.executable,
                    *self.arguments,
                    "bank",
                    "serve",
                    "Field Notes",
                    "--unlock-fd",
                    str(source.fileno()),
                ],
                pass_fds=(source.fileno(),),
                capture_output=True,
                timeout=5,
                check=False,
            )
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertEqual(result.stdout, b"")
        self.assertIn(b"separate inherited pipe", result.stderr)


if __name__ == "__main__":
    unittest.main()
