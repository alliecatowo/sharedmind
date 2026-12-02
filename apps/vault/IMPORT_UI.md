# Import exports with the local file picker

With an initialized Vault, run this from the SharedMind checkout and enter your passphrase in the terminal.

```sh
pnpm vault import-ui --account personal
```

In the browser, choose ChatGPT, Claude.ai export, Claude Code session, Gemini Apps, or Markdown / Obsidian notes. Choose one or more files for that source, review the file list, then select **Import files**. Run the command with `--account work` or another label to bind a different source account. Use `--no-open` to print the private, one-time link when you prefer to open it yourself.

**Claude Code session** accepts individual `.jsonl` files. The importer saves each selected file and indexes supported conversation text for source browsing. [Claude Code import guide](CLAUDE_CODE.md)

If the terminal reports that the Vault needs an upgrade, run `pnpm vault snapshots` once and reopen the picker.

The picker accepts up to eight nonempty ZIP or JSON files per batch, each up to 256 MiB. It uploads them sequentially. Transfer progress shows how many file bytes the browser has sent locally. Indexing progress follows transfer and can include inspecting the archive, checking its fingerprint, and saving the index. Each result shows the saved snapshot, an existing duplicate, or a reason there is no confirmed result. Expand **Index coverage** for the number of files parsed and reported issues.

For a mixed Google Takeout ZIP, the separate checkbox authorizes saving the entire original, including files from other Google products. Only Gemini Apps activity is indexed. A Gemini-only export keeps the scope smaller.

**Cancel remaining files** stops unfinished files before their commit and leaves files already saved in the Vault. A save already committing can finish. If the browser loses the response, the picker checks the local status. If it cannot reconnect, use `pnpm vault snapshots` to confirm whether the snapshot exists. An exact re-import under the same account and provider reuses the existing snapshot. Press Ctrl-C in the terminal to close the picker.

## Local data path

The browser connects to an ephemeral numeric loopback address. An expiring session requires the one-time terminal link, and all writes require an exact same-origin request. Files start transferring only after explicit confirmation. The Vault receives the chosen file bytes through the browser, with the display filename as metadata.

The server holds an upload in encrypted SQLCipher blocks under a temporary separate key, then applies the same provider rules as the CLI and verifies the original bytes before committing to the Vault. It disposes of the staging store after success, refusal, cancellation, or an incomplete transfer. A forced stop can leave an encrypted temporary file whose random key was held in the process. The upload limit is two minutes per file, with an additional three-minute indexing budget. These limits keep the picker responsive as a normal interactive import.

Use the original CLI for archives over the browser limit or for batch scripts.

```sh
pnpm vault import /absolute/path/conversations.json --account personal --provider chatgpt
```

## Verify the local picker

The HTTP suite streams a synthetic ZIP over 12 MiB, inspects the encrypted staging file, and restores the exact captured bytes. It also tests session, origin and consent checks, cancellation, and status recovery. The browser tests use the existing Playwright dependency and an initialized temporary Vault in both desktop Chromium and a mobile Pixel viewport.

```sh
uv run --locked --project apps/vault python -m unittest discover -s apps/vault/tests -p test_import_ui.py
node --test apps/vault/tests/import_ui_browser.mjs
```
