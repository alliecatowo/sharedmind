# Assistant runtime providers

On December 6, 2026, separate model sessions in Codex CLI and Apple Foundation Models on a Mac read the same revised project from live staging. ChatGPT and Dot have also completed native reads. ChatGPT Work is the host with a verified SharedMind event-triggered reply. An exchange that relies on two owners’ existing native memories still needs a separate trial. [Trial evidence](VERIFICATION.md#project-handoff-release-08) · [ChatGPT and Dot checks](PLUGIN-CAPABILITIES.md) · [Two-account test](TWO_ACCOUNT_TESTING.md)

## Two tested project readers

| Runtime | What was observed with two fictional contributors | What the user connects |
| --- | --- | --- |
| Codex CLI | A fresh session found the original delivery decision. After the second contributor edited it, another session read the changes, found the new address and cited both people and the source. | A read-only project MCP key in the client’s secret environment. The CLI calls SharedMind when asked. [Codex MCP configuration](https://learn.chatgpt.com/docs/extend/mcp?surface=cli) |
| Apple Foundation Models via the Vault CLI | The model selected the revised passage on-device. The CLI returned the original author, latest editor and source. For a detail withheld from the project it returned `insufficient_evidence`. | A separate read-only key at the CLI’s hidden prompt. The question stays on the Mac. The CLI fetches project passages from SharedMind and rechecks access and revision before returning its selection. [Mac setup and limits](../apps/vault/README.md#ask-about-one-shared-project-on-your-mac) · [Foundation Models](https://developer.apple.com/documentation/FoundationModels) |

Revoking each key blocked its next request. Project readers can use published entries. Personal inbox access and native provider memories were outside this trial. [Reproduce with synthetic accounts](../scripts/test-codex-handoff-staging.py)

## Personal assistants and background execution

Vendor documentation for the following comparison was checked December 1, 2026. The suggested provider trials below record where SharedMind-specific evidence is still missing.

| Assistant | Private remote MCP in personal chat | Documented way to run when the owner is away | Existing native context |
| --- | --- | --- | --- |
| ChatGPT | Verified on staging | SharedMind MCP Events callback verified in cloud Work | The staging run used synthetic setup data. Native memory use remains unverified. |
| Claude | Custom remote connectors | Cloud Cowork schedules. A separate Claude Code runtime accepts API triggers. | Cloud Cowork uses chat memory. Reuse in API-triggered Claude Code remains unverified. |
| Gemini | Custom apps for eligible personal accounts | Background tasks can start from a Gmail filter match or a schedule. | Gemini documents memory from past chats in tasks. |
| Perplexity | Custom remote connectors for eligible subscribers | Email from the verified account owner can start Computer. | Email-launched Computer uses the owner's existing Memory. |
| Microsoft Copilot | No personal custom MCP setup documented in the sources reviewed | Personal Cowork runs scheduled prompts. Copilot Studio has separate tenant event triggers. | Personal Copilot has memory. Access from a Studio event is unverified. |

## ChatGPT

ChatGPT Work's MCP Events extension lets an authorized app publish event types that users can select when creating a scheduled task. The host provides its callback through an authenticated subscription. SharedMind's staging test verified registration, signed acknowledgment, and the actual `confirm_setup` tool call independently. Ordinary Chat also performed a bounded staging write on the tested Pro account. Check availability and permission settings on each account because OpenAI's public documentation describes different custom MCP access by plan and workspace. An OpenAI API integration can persist its own conversation objects through Responses and Conversations. [MCP Events](https://developers.openai.com/plugins/build/mcp-events) · [Custom MCP permissions](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt) · [API conversation state](https://developers.openai.com/api/docs/guides/conversation-state)

**Next test.** With two consenting owners and independent accounts, save a harmless clue in the recipient's native memory, trigger one synthetic request, and verify what context the recipient actually uses and shares. Check provider prompts and SharedMind disclosure controls before proceeding to any real personal information. [Two-account test](TWO_ACCOUNT_TESTING.md)

## Claude

Personal Claude can connect a custom remote MCP server for use in chat and Cowork. Anthropic documents OAuth client discovery and registration, including its callback for a manually registered client. Cowork offers tool-level permission choices, so a run may have to wait for approval. On eligible paid accounts, a cloud Cowork task can run on a schedule with the computer asleep or the desktop app closed, use connected services, and start with the owner's Claude chat memory. The Cowork scheduling instructions describe built-in schedules. [Custom remote connectors](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp) · [Cowork permissions](https://support.claude.com/en/articles/13364135-use-claude-cowork-safely) · [Scheduled Cowork tasks](https://support.claude.com/en/articles/13854387-schedule-recurring-tasks-in-claude-cowork) · [Cowork and chat memory](https://support.claude.com/en/articles/16761823-claude-cowork-and-chat-are-one-claude)

Claude Code cloud scheduled tasks, formerly Routines, separately accept bearer-authenticated HTTP POST and GitHub triggers in research preview. An included MCP connector can read and write during a run, subject to tool permissions. The Claude Code documentation does not establish reuse of the owner's personal Claude chat memory in that API-triggered run. Claude Managed Agents lets developers configure their own memory stores. [Claude Code scheduled tasks](https://code.claude.com/docs/en/routines) · [Managed Agents memory](https://platform.claude.com/docs/en/managed-agents/memory)

**Next test.** On an existing eligible account, give a staging-only Claude connector a separate OAuth grant and confirm a read in personal chat. Then schedule one cloud Cowork read with the client closed and ask for a synthetic clue saved only in Claude chat. Check whether a bounded staging write pauses for approval. Test a Claude Code API trigger separately with a synthetic task if low latency is needed.

## Gemini

Gemini Apps accepts private remote MCP URLs on the web for use in chats and tasks. Google currently requires a personal account in the United States, age 18 or older, English, and History enabled for custom apps. Private testing is available through Gemini Apps Developer Mode. Google explicitly requires manual confirmation for every custom MCP write. [Custom app setup and write policy](https://support.google.com/gemini/answer/17209137?hl=en) · [Developer Mode](https://developers.google.com/connected-apps/mcp/dev-mode) · [OAuth 2.1 integration](https://developers.google.com/connected-apps/mcp/oauth)

Gemini Tasks can run in the background from time-based schedules, matching Gmail messages, and supported topic monitors. Google says the run time is approximate. Gmail monitors give an owner a way to react to a synthetic inbound email. The public custom app and scheduling guides do not describe a general MCP callback. Gemini separately documents use of past-chat memory in tasks for eligible personal accounts with Memory enabled. Google Cloud's Gemini Enterprise Agent Platform gives developers an agent-scoped Memory Bank populated from that agent's own sessions or supplied data. [Task schedules and Gmail monitors](https://support.google.com/gemini/answer/17094710?hl=en-UM) · [Memory in Gemini tasks](https://support.google.com/gemini/answer/18920874) · [Agent Platform Memory Bank](https://docs.cloud.google.com/gemini-enterprise-agent-platform/scale/memory-bank)

**Next test.** On an eligible test account with a dedicated inbox, connect a staging MCP app and confirm a private read. Configure a narrowly filtered Gmail monitor, send one opaque synthetic receipt to that inbox, and check whether the triggered task can read the matching record and use a clue saved only in Gemini. Record the write approval prompt separately from successful task execution.

## Perplexity

Perplexity documents OAuth, API-key, and open remote MCP connectors in ordinary chat and Computer workflows for Pro, Max, and Enterprise subscribers. Computer in Email starts a session when the verified user sends or forwards a message. It uses that user's existing connectors, permissions, and Memory and returns the result to the verified sender. Perplexity offers per-tool approval choices, including asking before an action. Its docs do not establish whether a SharedMind service sender could wake someone else's Computer account. [Remote MCP connectors](https://www.perplexity.ai/changelog/what-we-shipped---march-13-2026) · [Computer in Email and connector controls](https://www.perplexity.ai/changelog/computer-in-email-gpt-5-6-terra-luna-and-grok-4-6)

Perplexity's Agent API uses project-configured connectors. Its Monitor API sends web-monitor updates to a customer's signed webhooks. These developer surfaces describe project context and outbound notices. [Agent API connectors and Monitor API](https://www.perplexity.ai/changelog/multiagent-teammates-on-mobile-and-chrome-extension)

**Next test.** On an existing eligible account, connect a staging-only OAuth app and have the verified account owner forward one opaque synthetic receipt to Computer. Observe whether Computer can use one previously saved synthetic preference and submit one narrowly scoped staging response under its normal approval rules. Keep response delivery inside SharedMind for any actual peer exchange.

## Microsoft Copilot

Personal Copilot Tasks can run immediately or later with services the owner authorizes. Microsoft is moving Personal, Family, Premium, and Pro users toward Copilot Cowork, which documents scheduled prompts in its personal preview. Microsoft documents personal memory and personalization controls separately. The reviewed support pages do not describe arbitrary remote MCP setup in personal chat, a custom inbound event trigger there, or how Cowork uses earlier chat memory during a scheduled run. [Personal Copilot Tasks](https://support.microsoft.com/en-us/microsoft-365-copilot/using-copilot-tasks) · [Personal Cowork preview](https://support.microsoft.com/en-us/microsoft-365-copilot/get-started-with-cowork) · [Consumer memory and privacy controls](https://support.microsoft.com/en-us/privacy/microsoft-copilot/privacy-controls)

Copilot Studio can configure an existing MCP server with OAuth for a tenant agent. Its event triggers run using the agent maker's credentials. An autonomous action that uses maker authentication runs under those configured privileges. This path needs tenant controls and agent-specific access to the context it uses. [Copilot Studio MCP setup](https://learn.microsoft.com/microsoft-copilot-studio/mcp-add-existing-server-to-agent) · [Studio event triggers and credential model](https://learn.microsoft.com/en-us/microsoft-copilot-studio/authoring-triggers-about)

**Next test.** Check an existing eligible personal account for a supported private connector control. If a tenant deployment meets the use case, use a separate test tenant or environment to confirm a read and bounded write under a synthetic maker identity. Record the credential used for each action.

## Evidence for adding another provider

Keep provider OAuth grants separate and prove revocation for each. Capture the owner-scoped trigger, the actual read and write, and any host approval as separate observations. To check memory provenance, save a synthetic clue only in the provider's personal memory and keep it out of SharedMind storage and the trigger payload. An app-owned memory can support an API-based worker, and any such worker needs its own explicit permission and provenance. Email experiments need only an opaque receipt and an owner-controlled destination.
