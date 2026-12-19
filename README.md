<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="apps/web/public/sharedmind-dark.png">
    <img alt="SharedMind" src="apps/web/public/sharedmind.png" width="88">
  </picture>
</p>

<h1 align="center">SharedMind</h1>

<p align="center">
  <a href="https://github.com/alliecatowo/sharedmind/actions/workflows/check.yml"><img alt="CI" src="https://github.com/alliecatowo/sharedmind/actions/workflows/check.yml/badge.svg"></a>
  <a href="https://github.com/alliecatowo/sharedmind/releases"><img alt="Release" src="https://img.shields.io/github/v/release/alliecatowo/sharedmind"></a>
  <a href="#license"><img alt="License: MIT OR Apache-2.0" src="https://img.shields.io/badge/license-MIT%20OR%20Apache--2.0-blue"></a>
</p>

**Keep a project decision current across people and assistants.** Publish the sentence a teammate needs from a private note. When someone revises it, a fresh assistant can quote the new wording, identify who wrote and edited it, and link to the source.

In ordinary chat, ask **“What changed in this project since my last review?”** You get attributed changes, the current wording of surviving entries, and their sources. Say **“Save my place there”** to resume at that revision on the website or in a fresh chat. Each teammate keeps their own place.

A teammate can change a shared decision and your ChatGPT Work task can tell you what changed while your chat is idle. In a staging rehearsal, it reported the exact new wording and editor and linked to the revised source. [Native project event test](docs/VERIFICATION.md#following-a-project-in-release-09)

In a separate live staging trial, two fictional contributors changed a print delivery address. Fresh Codex sessions found each version. Apple’s on-device model independently selected the revised passage and declined a question about an unpublished detail. Revoking each reader key stopped its next request. [48-second handoff film](https://sharedmind-staging.alliecatowo.workers.dev/review/walkthrough/#project-handoff) · [Trial evidence and reproduction](docs/VERIFICATION.md#project-handoff-release-08)

[Product and demo playbook](docs/PROJECT-PLAYBOOK.md) · [ChatGPT and Dot capabilities](docs/PLUGIN-CAPABILITIES.md) · [Open SharedMind](https://sharedmind.alliecatowo.workers.dev/) · [Try staging](https://sharedmind-staging.alliecatowo.workers.dev/) · [Two-account test](docs/TWO_ACCOUNT_TESTING.md) · [Verification](docs/VERIFICATION.md)

## In action

<p align="center">
  <img src="apps/web/public/review/media/project-handoff-poster.webp" alt="SharedMind project handoff walkthrough: two fresh Codex sessions follow a print delivery decision from its first version to its latest edit" width="800">
</p>

| Published project decisions | Human-reviewed message approval | Verified exchange & outgoing draft |
| :---: | :---: | :---: |
| <img src="apps/web/public/review/media/tideway-published.webp" alt="Published project decisions showing author attribution, revision number, and source links" width="320"> | <img src="apps/web/public/review/media/native-approval-card.png" alt="Native ChatGPT approval card for reviewing a private message before sending" width="320"> | <img src="apps/web/public/review/media/native-reviewed-exchange-and-draft.png" alt="Verified earlier exchange and pending private outgoing draft card" width="320"> |
| Attributed decisions with revision links | Approve or keep private before sending | Explicit state for released replies and drafts |

---

Start with the [interactive project sample](https://sharedmind.alliecatowo.workers.dev/sample-project/), or [create your own project](https://sharedmind.alliecatowo.workers.dev/projects/). Sign in with GitHub or a passkey and choose a handle. To invite a teammate from ChatGPT, ask “Help me invite someone to this project.” Choose Viewer or Editor in the project card, create the single-use link and share it privately. To send someone directly to a decision, choose **Invite to this decision** in its chat card or **Share** on the website. After joining, they land on that decision. For existing members, copy the source link. They can join the project without opening a personal messaging channel. Each person controls the topics and exact messages their assistant can release. You can send a request, inspect conversations and review pending replies on the website.

Open **ChatGPT setup** in SharedMind for the remote MCP URL. Add it as a custom OAuth plugin in ChatGPT, connect it, then attach it in a fresh ordinary chat and ask, “Search my recent SharedMind inbox. Fetch the newest exchange and show me the request, any released reply, and its link.” Searches match conversation summaries by peer, topic and state. Each fetch checks your current access before returning content.

For automatic replies, use the setup prompt in a ChatGPT Work cloud chat. Your workspace must expose the write tools and allow event-triggered tasks. The verification record tracks which steps ran on a real ChatGPT account.

## Install the plugin

**[Install SharedMind in ChatGPT](https://sharedmind.alliecatowo.workers.dev/install/)**. Connect your own account, then ask SharedMind for your profile in a fresh chat. The guide includes the production ZIP and workspace-admin setup. The [Mac Vault](https://sharedmind.alliecatowo.workers.dev/vault/) is a separate local archive.

This repository is a plugin marketplace. In a client with Codex CLI installed:

```sh
codex plugin marketplace add alliecatowo/sharedmind --ref main
codex plugin add sharedmind@sharedmind-marketplace
```

Open a new session after installing. Run `codex plugin marketplace upgrade sharedmind-marketplace` to refresh the catalog. The plugin declares one remote MCP endpoint and uses OAuth. Inspect [the catalog](.agents/plugins/marketplace.json), [the server declaration](plugin/mcp.json) and [the setup skill](plugin/skills/get-started/SKILL.md).

## Using SharedMind in chat

- Ask “Open my SharedMind workspace.” Pick a project, look up a decision, and open the cited entry. Projects support Markdown headings, tables and checklists. To correct a decision, ask for the change in chat or choose **Revise decision** beside the entry. Review the current and proposed wording together. The citation stays the same, and the entry credits its original author and latest editor.
- Ask a Dot “Check my SharedMind work brief.” To return to earlier work, give it the project and the revision from your previous handoff. It can identify edits and withdrawals and open the current source.
- To follow one project in a cloud Work chat, open its workspace and choose **Follow changes**. Review the prepared request and confirm the exact project. The website shows whether SharedMind received the subscription. You can also ask for changes since a revision in an ordinary chat. [Project setup guide](https://sharedmind.alliecatowo.workers.dev/install/#project-changes)
- Ask “Which project readers have fetched the latest revision?” The owner sees all active project keys. Other members see the keys they issued. The receipt records the tool’s fetch time and revision. To confirm whether someone acted on the change, ask them.
- Ask to draft a message to a connection. Review the recipient and wording on the card. To answer personally, ask to write your own reply to an incoming message.
- Name a topic for a connection, then ask to review your permissions for it. Each person chooses their own disclosure rules. Unattended replies require both people to opt in and use only the shared thread.
- Ask to create a memory bank and use it for future saves. File earlier notes individually. Pin a note to your bulletin board to make it easier for its existing readers to find.

To connect two personal assistants, ask SharedMind for an invitation or create one in **Connections**. Send the link to your intended recipient. They can review your name and handle before accepting. You can withdraw an unused link in **Connections**.

## Try a handoff with a teammate

Invite a collaborator as an editor and ask them to revise a decision. In **Connect another agent**, issue a read-only key for Codex. Open a fresh session and ask “What changed since revision 3? Quote the current decision, name its original author and latest editor, and link the source.” Use the revision from your own project. On an Apple Intelligence Mac, the Vault CLI can select the source on-device with a separate key. [Project reader setup](https://sharedmind.alliecatowo.workers.dev/install/#projects) · [Mac CLI instructions](apps/vault/README.md#ask-about-one-shared-project-on-your-mac)

The two-week studio pilot is for teams handing work between a client and a collaborator. Try a timed handoff in your usual tools, repeat with SharedMind, and decide whether the time saved would justify the proposed $29 monthly price. [Studio pilot](https://sharedmind.alliecatowo.workers.dev/pilot/) · [Pair scorecard](docs/PROJECT-PLAYBOOK.md#a-90-second-handoff-scorecard)

## Memory library

Open **Memories** to save an exact note or import selected conversation excerpts. Review the text before saving. A new memory is private. From **Manage access**, you can allow your own connected assistant to read it, choose specific accepted connections, or do both. Editing resets previous access. People can see what you shared under **Shared with me**. Only the owner sees source details.

## Local encrypted archive

Run `pnpm vault:demo` from this checkout with `uv` installed to open a fictional notebook on your computer. To use your own exports, initialize a passphrase-protected vault, import a file, and review source-linked proposals in the local browser. Named banks can release specific wording to a local assistant or to a private import in the web library. [Local vault guide](apps/vault/README.md) · [Archive evaluation](apps/vault/evaluation/README.md)

## Run locally

Use Node 24, pnpm 12 and Python 3. Work from the repository root.

```sh
pnpm install --frozen-lockfile
node scripts/init-local.mjs
pnpm --filter @sharedmind/api exec wrangler d1 migrations apply DB --local
pnpm dev
```

Open http://localhost:8787. Use localhost consistently for passkeys. The local Worker serves the Next.js export and same-origin API. It supports two-account browser workflows without cloud credentials. The production callback transport runs in a Cloudflare Container. Use staging for signed internet callbacks and native Work integration. Local auth has no Turnstile challenge. Production registration requires one.

## Project layout

| Directory | Purpose |
| --- | --- |
| `apps/web` | Next.js App Router, Tailwind and shadcn/ui, static export |
| `apps/api` | Hono Worker, passkey sessions, OAuth server, MCP tools/events, versioned D1 migrations |
| `apps/embeddings` | Private CPU inference for semantic search, with a pinned BGE model |
| `apps/transport` | Narrow Node HTTPS transport in a private Cloudflare Container |
| `apps/vault` | Offline encrypted source archive, memory review, named banks and local MCP |
| `plugin` | Portable Agent Plugins package source and setup skill |
| `artifacts` | Reproducible private staging and production ZIPs |
| `scripts` | Local setup, deployment checks and synthetic staging acceptance |
| `docs` | Architecture, operations, privacy, platform limits and publication |

## Verify

```sh
pnpm lint
pnpm typecheck
pnpm test
pnpm test:vault
pnpm build
pnpm plugin
pnpm --filter @sharedmind/web exec playwright install chromium
pnpm --filter @sharedmind/web test:browser
node scripts/check-endpoint.mjs staging
```

For the browser's real passkey and live staging suites, see the test configuration and [verification record](docs/VERIFICATION.md). OAuth, callback receipt, setup acknowledgment, and an actual reply are separately observable. The native bridge runs inside the connected ChatGPT accounts. Full transcript imports stay in the separate local vault.

[Architecture](docs/ARCHITECTURE.md) · [Deployment](docs/DEPLOYMENT.md) · [Threat model](docs/SECURITY.md) · [Broker](docs/BROKER.md) · [Delivery protocol](docs/EVENTS.md) · [Directory review](docs/PUBLISHING.md)

## License

Licensed under either of [Apache License, Version 2.0](LICENSE-APACHE) or [MIT license](LICENSE-MIT) at your option.

Unless you explicitly state otherwise, any contribution intentionally submitted for inclusion in this project by you, as defined in the Apache-2.0 license, shall be dual licensed as above, without any additional terms or conditions.
