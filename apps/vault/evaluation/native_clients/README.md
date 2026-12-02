# Installed-client MCP compatibility probe

This macOS trial uses independently installed Claude Code and Gemini CLI executables and a disposable Vault containing one fictional approved note. It invokes each client's documented local MCP management commands. It also starts a fresh Gemini interactive process without providing input when its health check does not fetch a tool list. A stream relay records names of protocol methods and the two returned tools. It stores no RPC arguments, memory wording, credentials, or raw terminal transcript.

`CLAUDE_CONFIG_DIR` and `GEMINI_CLI_HOME` put client state in separate disposable folders. The only trusted folder in the Gemini trial is the disposable workspace. The probe checks for known machine-managed preference files and exits when those are present. [Claude Code configuration directories](https://code.claude.com/docs/en/settings) [Gemini CLI state isolation](https://geminicli.com/docs/cli/enterprise/#user-isolation-in-shared-environments)

The clients inherit a minimal environment. The macOS sandbox blocks IP connections, the real home directory's file contents, direct reads of the fictional archive or database, and filesystem writes outside the client workspace. The one permitted outbound endpoint is the fresh Vault Unix socket. A preflight checks that the client cannot connect to a listening local TCP socket or read the raw fictional export. The owner-side relay opens the synthetic Vault using a separate inherited pipe. The runner closes each relay and deletes the disposable client settings when finished.

## Reproduce

From the repository root, install the existing locked local dependencies once. Give the runner absolute paths to the already-installed executables and a Node executable Gemini can use. The example uses `mise` only to resolve paths. The runner makes no installation, login, or model calls.

```sh
uv sync --locked --extra mcp --project apps/vault
uv run --offline --locked --extra mcp --project apps/vault python \
  apps/vault/evaluation/native_clients/run.py \
  --claude "$(mise which claude)" \
  --gemini "$(mise which gemini)" \
  --node "$(mise which node)"
```

Use either or both client flags. The JSON report records each health status and the methods actually sent. A connected health check alone can be just a handshake and ping. Successful `tools/list` in the wire trace establishes that the client obtained the catalog. The original [observed result](observed.json) has only synthetic paths and protocol metadata.
