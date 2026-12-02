# Use a local Vault bank with Claude Code or Gemini CLI

## Connect from the Mac workspace

Open the vault with **Review memories** in the Mac launcher (or `vault browse --review`). In **Review and banks**, select the account and named bank, enable editing for that account, then choose **Claude Code** or **Gemini CLI** under **Connect this bank to a local assistant**. **Open one-use connection** authorizes only that bank for one local protocol connection, for at most five minutes including connected use. The expiration and current status are visible beside the command.

Copy **Register in this project** and run it in a terminal in the intended project directory. The app does not run registration, edit client settings, change trust/tool permissions, or start a model session. Claude Code uses its `local` scope and Gemini CLI uses `project` scope. Each opening gets a new alias rather than replacing an existing entry. The command contains the current installed engine's literal path and an owner-only random socket path, with shell quoting; it contains no Vault path, account label, bank contents or passphrase. The manual stdio command is available for clients that accept an executable and argument array.

Start or reload that client using its normal permission controls. A health/status check may consume the one-use reader, so open a fresh one for a new client session. The UI's **Revoke bank connection** closes waiting and connected readers immediately. Changing the bank or account, locking local review, or stopping the viewer also ends the grant; the hard deadline remains authoritative if the browser disappears. Closing the page makes a best-effort same-origin revocation request. **Remove this project entry afterward** shows the exact scoped command to remove the fresh alias you registered.

The local read-only projection exposes only `search_memories` and `read_memory` over currently kept, explicitly banked wording. It does not search archives or expose another bank. The selected external client may send wording it retrieves to its model, and copies already received are outside the Vault. Connecting a bank does not grant general assistant access or bypass host permissions.

The viewer's parent connection remains on its original thread. A separate worker opens its own read-only SQLCipher handle at review-workspace startup while the initial unlock is available; the unlock string is then dropped. No MCP socket or SDK session starts until the owner explicitly opens a bank connection. The worker serves one grant at a time and closes its descriptors, private directory and database handle on shutdown. No passphrase goes through commands, environment, URLs or client settings.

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

The browser-started grant was additionally tested on December 2 UTC. Both installed clients connected using the exact generated registration arguments in separate disposable project profiles with IP networking blocked. A separate method-name-only trace observed Claude Code's `tools/list` and Gemini CLI's fresh unauthenticated startup `tools/list`, each receiving the two tools. No login, model prompt, cloud inference, or owner configuration write was used. Official SDK clients also read selected wording, failed cross-bank/account reads, observed membership removal, and lost access on explicit revocation and hard expiry while connected. [Browser-grant native evidence](evaluation/native_clients/browser_onboarding_observed.json)

The signed frozen Mac bundle's actual viewer generated an attach command pointing to its own engine executable. A real MCP client read the chosen synthetic bank, was denied other bank/account IDs, and lost access after same-origin revocation with source tools absent from its PATH. Reproduce with `uv run --all-extras --project apps/vault python apps/vault/tests/smoke_frozen_bank.py '/path/SharedMind Vault.app'`. Synthetic checks do not establish a provider model's reasoning or memory behavior; independent two-person testing remains deferred.

See the [method-only trace and reproduction instructions](evaluation/native_clients/README.md).
