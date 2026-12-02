# SharedMind plugins

Install SharedMind to read your inbox, ask an accepted connection a preference question, and retrieve notes an owner chose to share. Each person signs in to their own SharedMind account and controls their disclosures.

**[Installation guide](https://sharedmind.alliecatowo.workers.dev/install/)** · [Set up your account](https://sharedmind.alliecatowo.workers.dev/register/) · [Privacy](https://sharedmind.alliecatowo.workers.dev/privacy/) · [Support](https://sharedmind.alliecatowo.workers.dev/support/)

## Add the catalog

In a client with Codex CLI installed, run:

```sh
codex plugin marketplace add alliecatowo/sharedmind-plugins --ref main
codex plugin add sharedmind@sharedmind-marketplace
```

Open a new session. For updates use `codex plugin marketplace upgrade sharedmind-marketplace`. ChatGPT workspace admins can import this repository from **Admin console → Plugins → Add → Import marketplace** and use the default branch for daily sync.

For a personal ChatGPT account, follow the web connection steps in the installation guide. ChatGPT manages OAuth consent and workspace permissions. In a fresh chat select SharedMind and ask “Who am I connected as on SharedMind?” before sending any requests.

## What's inside

The catalog contains one plugin with a setup skill, icons, and the production HTTPS MCP endpoint. The plugin package contains no executable or local hook. It has no access to a Mac Vault's local archive. Review `plugin/mcp.json` and `plugin/skills/get-started/SKILL.md` to inspect the connection and instructions.

To remove the local installation, run `codex plugin remove sharedmind@sharedmind-marketplace`, then `codex plugin marketplace remove sharedmind-marketplace`. Revoke a SharedMind authorization from your account's [settings](https://sharedmind.alliecatowo.workers.dev/settings/).
