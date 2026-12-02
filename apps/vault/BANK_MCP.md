# Use one local memory bank from an MCP host

Create a bank for the context you want the host to use, such as Personal or Professional. Add each item explicitly by its kept candidate ID. The bank reader opens the encrypted vault read-only and resolves the selected account and bank to one bank ID for the life of the process. Each tool call checks current membership and review state again.

The reader offers two tools. `search_memories` finds up to 20 matching IDs and approved titles in the selected bank. `read_memory` takes an ID from that bank and returns its approved title and wording. The tools accept no account or bank arguments. They expose no archive search, source transcript, file metadata, or bank export.

An MCP host can send tool results to the model it uses. Connect a bank only to a host you want reading those particular entries. Removing a bank item stops future reads. Copies already received by the host are outside the vault.

## Install

From `apps/vault`, install the optional MCP extra once. The installed command can then start locally without invoking the package manager. [Official MCP Python SDK stdio guide](https://py.sdk.modelcontextprotocol.io/run/)

```sh
uv sync --locked --extra mcp
```

Use the absolute path to `apps/vault/.venv/bin/sharedmind-vault` as the host's subprocess command. A direct launch uses an owner-controlled terminal, while a desktop host can connect through a one-use socket on macOS or Linux.

## Launch from a host with a controlling terminal

Configure the local MCP subprocess with these arguments. Change the vault path, account label, and bank name to match the context you intend to disclose.

```text
--vault /absolute/path/personal.smvault bank serve "Professional" --account personal
```

When the host starts the subprocess, its controlling terminal prompts for the vault passphrase without echo. Standard input and output carry MCP messages. A trusted launcher can instead pass a single passphrase line through a separate inherited pipe and specify its descriptor number as `--unlock-fd N`. Keep the passphrase out of subprocess arguments, environment variables, and host configuration.

## Connect a desktop host without a terminal

The Mac's **Review memories → Review and banks** workspace can open an explicit one-use connection for the selected bank and show project-scoped Claude Code or Gemini CLI commands, expiry and revocation. This browser-granted route has a hard five-minute lifetime even while connected. It never changes client configuration automatically. [Mac bank connection steps](NATIVE_MCP.md#connect-from-the-mac-workspace)

Unlock the chosen bank in your own terminal first. Leave this command running.

```sh
/path/to/apps/vault/.venv/bin/sharedmind-vault --vault /absolute/path/personal.smvault bank connect "Professional" --account personal
```

Copy the socket path printed by the terminal. In a local host that accepts a subprocess command and argument array, use a configuration like this, substituting the displayed path and your installed command.

```json
{
  "mcpServers": {
    "sharedmind-professional": {
      "command": "/path/to/apps/vault/.venv/bin/sharedmind-vault",
      "args": ["bank", "attach", "/tmp/smvault-EXAMPLE/mcp.sock"]
    }
  }
}
```

Reload the host so it launches the subprocess within five minutes. The random socket sits in a directory accessible only to your OS user. The first connection consumes the socket. The desktop subprocess forwards MCP traffic across it and receives no passphrase. Another launch or a switch of bank requires a fresh foreground `bank connect` and its new path. Stop the foreground process to end access.

The socket is for a host running on the same machine as the vault, under the same OS account and with permission to reach the socket path. [Official MCP Python SDK local host setup](https://py.sdk.modelcontextprotocol.io/get-started/real-host/)

For Claude Code and Gemini CLI, `bank connect` can also print the client's project-local registration command. See [local CLI setup and observed compatibility](NATIVE_MCP.md).

## Ask a question on your Mac

```sh
pnpm vault bank ask Fieldwork "What paper should I use for the Tideway notebook?" --account Demo --engine apple
```

Use your own account and bank names in a persistent vault. The default `--engine lookup` ranks notes within the chosen bank by the words in a question. On a compatible Mac, `--engine apple` sends only that shortlist of titles and approved wording to a fresh on-device Apple Foundation Models session. The model picks one entry number or abstains. SharedMind verifies the selected note’s current bank access, approved wording and original evidence before displaying it. The returned ID opens the original passage with `show`. Matching a source verifies the quotation. The owner still decides whether it supports the conclusion.

The Apple route uses the system model already available on the device, requires Apple Intelligence and Swift command-line tools, and compiles the small included selector in a temporary directory. It makes no API calls to an inference provider. The nearest-name or keyword match can still be wrong. [Apple’s on-device model documentation](https://developer.apple.com/documentation/foundationmodels/systemlanguagemodel)

A separately installed local server that supports OpenAI-compatible Chat Completions and JSON Schema can also select a note. Start your chosen local model and supply the exact port and model ID:

```sh
pnpm vault bank ask Fieldwork "Which notebook paper?" --engine loopback --port 1234 --model YOUR_LOCAL_MODEL
```

This command connects directly to `127.0.0.1` on the port you supply. It sends the question and shortlisted approved notes with temporary numbers. The selected server controls its own logging and model configuration. Choose a locally running model you trust with those notes. The harness tested llama.cpp with Qwen on this Mac. LM Studio and Ollama document compatible endpoints; their specific installed model and structured-output behavior require separate verification. [LM Studio API](https://lmstudio.ai/docs/developer/openai-compat) · [Ollama compatibility](https://docs.ollama.com/api/openai-compatibility)
