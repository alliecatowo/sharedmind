# Use a local Vault bank with Claude Code or Gemini CLI

Choose a reviewed bank for the context this CLI should have. Install the Vault's optional MCP dependency as described in [the bank MCP guide](BANK_MCP.md). In a terminal, start a single-bank relay and enter the Vault passphrase there.

```sh
/path/to/apps/vault/.venv/bin/sharedmind-vault --vault /path/to/local.smvault bank connect "Professional" --account personal
```

Copy the socket path printed by the terminal. Configure the client from the project where you want it to have access. Use the absolute command path and the socket path you just received. The Vault key stays with the foreground process.

To print a ready-to-copy registration command, add `--client-config claude` or `--client-config gemini` to `bank connect`. You can set `--server-name approved-bank` to give the entry a project-local alias. Review and run the printed command yourself if you want to save the entry. The printed command contains the executable, the one-use socket, and its alias. Vault paths, bank contents, account labels, and passphrases stay out of the configuration.

```sh
/path/to/apps/vault/.venv/bin/sharedmind-vault --vault /path/to/local.smvault \
  bank connect "Professional" --account personal --client-config claude
```

## Claude Code

```sh
claude mcp add --scope local --transport stdio sharedmind-local -- \
  /path/to/apps/vault/.venv/bin/sharedmind-vault bank attach /tmp/smvault-EXAMPLE/mcp.sock
claude mcp list
```

The local scope applies to the current project within the selected Claude Code profile. [Claude Code local stdio and server status documentation](https://code.claude.com/docs/en/mcp#server-status)

## Gemini CLI

```sh
gemini mcp add --scope project --transport stdio sharedmind-local \
  /path/to/apps/vault/.venv/bin/sharedmind-vault bank attach /tmp/smvault-EXAMPLE/mcp.sock
gemini mcp list
```

Gemini CLI health-checks a stdio server in a trusted folder. The interactive `/mcp list` shows tools in a normal Gemini CLI session. [Gemini MCP commands and listing](https://geminicli.com/docs/tools/mcp-server/#listing-servers-gemini-mcp-list) [Gemini trusted folders](https://geminicli.com/docs/cli/trusted-folders/)

Each relay accepts one connection. A status check can consume it. Start a fresh relay and replace the saved socket path before launching another client session. The owner can close the foreground process to end access. Use separate relays for separate contexts. A provider-backed session can send retrieved wording to the model it uses.

When you reuse an alias, remove the previous entry you created with `claude mcp remove --scope local sharedmind-local` or `gemini mcp remove --scope project sharedmind-local`, then run the new registration command.

## What was verified

The installed official binaries were exercised on December 1, 2026 on arm64 macOS using a disposable, fictional encrypted Vault. Both clients reported a connected local stdio server and returned the two-tool catalog through their native MCP protocols.

| Installed client | Observed result |
| --- | --- |
| Claude Code 2.1.318 | `claude mcp list` showed `✔ Connected`. The client sent `server/discover` and `tools/list`, which returned `search_memories` and `read_memory`. |
| Gemini CLI 0.67.0 | `gemini mcp list` showed `✓ … (stdio) - Connected` and performed legacy initialization and ping. A separate, fresh interactive startup with no input then sent `tools/list` and received `search_memories` and `read_memory`. The negotiated version was `2025-06-18`. |

The installed `mcp --help` commands offered configuration and status operations. The trial stopped at discovery without a standalone tool invocation, login, or model call. Authenticated model tool selection, native provider memory, hosted connectors, and event delivery remain unverified by this trial.

Both generated registration command forms also connected a direct relay in separate disposable client configurations.

See the [method-only trace and reproduction instructions](evaluation/native_clients/README.md).
