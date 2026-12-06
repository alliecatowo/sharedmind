# SharedMind in ChatGPT and Dot

SharedMind lets two people give their assistants a shared place to work. A project handoff carries its revision, contributors and source URL across chats. Each assistant reads with its owner's current access. A participant can also send a request to a trusted connection and retrieve its released reply. The project and the exchange remain available when a chat ends. [Project architecture](ARCHITECTURE.md) · [Broker contracts](BROKER.md)

## Verified host behavior

On December 6, 2026, a signed-in Dot in Safari called SharedMind Production on 0.6.1 and reported zero projects. An independent account read matched. On staging, the same Dot then found a newly created private project at revision 3 with two entries. [Dot guide](https://help.openai.com/en/articles/20001530-getting-started-with-your-dot)

**Staging 0.7.0.** The Dot initially reported the new tools unavailable. In ChatGPT, we opened Settings → SharedMind Staging → Refresh tools, then reloaded the Dot. Its work brief reported one project at revision 4. Asked where to park, it returned the updated garage location, bay 43 beside the orange lift, which had changed after the previous handoff. It attributed the decision, linked the exact entry at version 2, and reported hybrid search over both synthetic entries. The staging website independently showed the same wording, author, version and entry URL. This was an on-demand Dot turn on the desktop web host. The Activity panel did not expose a raw per-call trace. [Refresh and test an app](https://developers.openai.com/plugins/deploy/connect-chatgpt)

In ChatGPT’s plugin directory, **Open plugin** launched the native global project workspace. Selecting the rehearsal project showed its current revision and both attributed entries. The Decisions filter showed only the decision. **Discuss in chat** inserted the selected project ID, entry ID and revision into an editable composer draft. [Plugin extension verification](PLUGIN-EXTENSIONS.md)

| Host surface | What the user can do | Design consequence |
| --- | --- | --- |
| ChatGPT conversation | Discover tools, read a project handoff, review an exact change in a card | Return the same essential result in structured text. Link to the project for a durable source. [MCP tools and UI](https://developers.openai.com/plugins/build/chatgpt-ui) |
| Dot | Call the connected tools directly, or delegate a continuing responsibility | Give it a short, read-only account brief. Dot's current host cannot render iframe-based MCP components. Include actionable IDs and links for work that needs the owner. [Headless interaction](https://developers.openai.com/commerce/guides/build-a-plugin) · [Dot responsibilities](https://developers.openai.com/training/walkthroughs/personalize-your-dot) |
| Work tasks | Subscribe to an incoming request or a released reply | Installation, subscription, receipt and release are separate milestones. Inspect the subscribed chat, verify receipt by event ID, and recover a missed item from the inbox. Scheduling requires an eligible host and an owner-chosen task. [SharedMind event lifecycle](EVENTS.md) · [Plugin events](https://developers.openai.com/plugins/build/mcp-events) · [ChatGPT tasks](https://help.openai.com/en/articles/10291617-scheduled-tasks-in-chatgpt) |

## Which extensions fit

A project switcher belongs in the global sidebar. A board for the current project belongs beside the chat. A deep link should reopen the selected project. When a person selects an entry, send its ID and revision as model context so “what led to this decision?” has an unambiguous source. Preserve a text handoff for smaller and headless hosts. Present a review card for a proposed edit when the acting member can publish it. Show the exact wording and who can read the result. [Plugin extensions](https://developers.openai.com/plugins/build/extensions) · [UI and model context](https://developers.openai.com/plugins/build/chatgpt-ui)

Settings and conversational onboarding can surface the current account, project permissions and event status. Composer mentions and forms can help disambiguate a named project. File viewers, an editor and a new-chat handoff become valuable when SharedMind exposes a stable file type or a concrete continuation. Prioritize opening, citing and updating one real project over collecting host integrations. Verify explicit, implicit and unrelated prompts in a new chat after a catalog refresh. [Extension catalog](https://developers.openai.com/plugins/build/extensions) · [Testing in ChatGPT](https://developers.openai.com/plugins/deploy/connect-chatgpt)

## Repeat the staging acceptance check

Run `python3 scripts/test-project-search-staging.py` with a Wrangler identity for the staging database and the repository dependencies installed. The check provisions two temporary accounts, publishes two synthetic entries and asks where to park a car. It requires both the account MCP and the project-only MCP to rank the underground garage first with actual semantic coverage. It also checks the on-demand work brief, excludes a private memory, revokes access and removes the fixtures. The public event catalog and host scheduler are exercised separately. [Staging probe](../scripts/test-project-search-staging.py) · [Event verification](VERIFICATION.md)

## Distribution and competition

The public GitHub catalog and private ChatGPT installation supply test builds. Public ChatGPT directory distribution requires a separate submission, review and publication. The repository's reviewer guide covers synthetic accounts and a repeatable walkthrough. [Release guide](PUBLISHING.md) · [Plugin submission](https://developers.openai.com/plugins/deploy/submission)

The organizer lists a fully in-person San Francisco event on December 10, 2026. The announced prize is $1 million in **OpenAI API credits**. Finalists pitch a panel including OpenAI and investors. Teams have up to three people. Each builder applies individually and needs approval and confirmation. The listing gives no judging weights or eligibility terms for existing code. Keep the baseline commit and event-day changes identifiable. [Organizer's event listing](https://cerebralvalley.ai/e/openai-built-for-chatgpt-sf-hackathon)
