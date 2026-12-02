# Import a Claude Code session

In the Mac app, open **Import an export**, choose **Claude Code session (.jsonl)**, and select the individual session files you want to archive. The same option is available in the local `import-ui` command. From the terminal, choose the source explicitly.

```sh
pnpm vault import ./selected-session.jsonl --provider claude-code --account personal
pnpm vault search "notebook" --provider claude-code --account personal
```

Claude Code writes local JSONL transcripts. SharedMind supports the on-disk conversation rows represented in Anthropic’s public Agent SDK tests, including `sessionId`, turn `uuid`, `parentUuid`, and matching user or assistant message roles. Choose **Claude.ai export** for the account export from Claude.ai. Each supported JSONL file represents one session. [Claude Code session docs](https://code.claude.com/docs/en/how-claude-code-works#work-with-sessions) · [Anthropic session reader](https://github.com/anthropics/claude-agent-sdk-python/blob/main/src/claude_agent_sdk/_internal/sessions.py) · [Anthropic transcript fixtures](https://github.com/anthropics/claude-agent-sdk-python/blob/main/tests/test_sessions.py)

The Vault keeps the selected file byte for byte in encrypted storage. The viewer shows supported text with its session, turn, parent, source line, and byte location. An updated file with the same session ID adds a version of that session. Unchanged files deduplicate by their archive digest, and earlier snapshots remain available under their original references. Use **Compare imports** to inspect the versions and `vault export` to recover the exact selected file.

The searchable projection contains supported user and assistant messages. Recognized tool results, hooks, sidechains, compacted summaries, thinking, commands, and injected metadata stay in the original file. Some also appear as structural nodes that preserve parent links. The importer leaves the active branch unconfirmed when competing visible branches, missing links, conflicting IDs, or damaged records prevent a clean reconstruction. In that case, use **Include alternate branches** to inspect the supported turns. Unrecognized rows can be recovered from the encrypted original.

Claude Code sessions are for source browsing. They contribute coverage counts to compilation and are excluded from memory proposals, selected excerpts, and carry-forward. Session text may contain pasted material or another person’s wording. Use a separately written note and the ordinary owner review workflow to create a memory.

Within the existing file-picker size limit, each selected file can be archived. Indexing uses the smaller of `--index-mib` and 64 MiB, with at most 20,000 physical lines and 1 MiB per line. Larger files stay encrypted as originals. Individual malformed or oversized lines are reported, and unambiguous records elsewhere in the file can still be browsed. Select a stable copy if Claude Code is still writing to the file.
