# OpenAI access and native test status

Observed December 1, 2026. [SharedMind staging](https://sharedmind-staging.alliecatowo.workers.dev/) is available. Its public OAuth metadata resolved, advertised PKCE S256 and dynamic client registration, and an unauthenticated MCP POST returned 401 with the protected-resource challenge. The December 1 staging release advertised 15 tools and two events. The signed request reached a synthetic callback in 5.9 seconds, and a manually driven request/reply exchange took 12.3 seconds. These timings measure SharedMind and the test receiver. At that point the [native two-account test](TWO_ACCOUNT_TESTING.md) was the remaining check for Work execution, write confirmations, and memory behavior.

## Verified in ChatGPT

- The existing web session is on the personal Pro plan. **Plugins → Add** offered **Add custom MCP server** and **Upload plugin archive**. The home page exposed the **Work** selector and **Scheduled** navigation. The observed account menu listed the personal Pro account only.
- Created and preserved one personal OAuth plugin named **SharedMind Staging** using the [staging MCP endpoint](https://sharedmind-staging.alliecatowo.workers.dev/mcp). ChatGPT identified it as **Your cloud plugin** and listed it under installed plugins. Its advanced setup discovered dynamic client registration, the staging OAuth endpoints, and the selected default scopes `sharedmind:read`, `sharedmind:write`, and `sharedmind:events`.
- After owner approval, linked a dedicated synthetic reviewer account through SharedMind staging’s OAuth consent. ChatGPT settings showed **Connected on December 1, 2026** and **Authorization used OAuth**. The staging dashboard showed **ChatGPT OAuth — Active**.
- Staging logs for a native **Refresh tools** show the authenticated ChatGPT client made successful `tools/list` and `events/list` calls. SharedMind returned 13 tools and two event definitions. The private app panel still showed **No tools available for this app** and displayed no event inventory. A fresh Work chat with the native **@SharedMind Staging** attachment was asked for a single synthetic read-only `get_profile` call. ChatGPT reported the tool was unavailable. The plugin retained its default **Allow low-risk tools** permission.
- Before the response descriptor fix, a new Work chat with the same native attachment requested one exact `message.received` task limited to confirming a synthetic setup test. ChatGPT replied that it could not create the task because the `message.received` trigger and the `get_message` and `submit_response` tools were unavailable in that session. Staging recorded zero reviewer subscriptions. The Setup dashboard showed OAuth active, both subscriptions disconnected, and the round-trip test **Not run**. The private connection remains installed and linked.

[Connect and test a plugin](https://developers.openai.com/plugins/deploy/connect-chatgpt) · [ChatGPT custom MCP permissions](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt)

## Catalog refresh check, December 2 UTC

At 05:06 UTC, the already-running Codex session exposed 17 SharedMind Staging tools. The registry included `get_my_memories` and `get_shared_memories` but omitted `get_exchange_memories`. A real native `get_profile` call succeeded and identified the dedicated Alder synthetic reviewer. This verifies the existing connection's identity and a read invocation; it does not verify a call to the missing tool.

Plugin Management offered no catalog-refresh action. The supported computer-use inventory reported no browser providers. Selecting the running native ChatGPT app was explicitly denied by the computer-use tool for safety reasons. That boundary was respected: no internal app files or private APIs were inspected, no connection or permissions were changed, and no new exchange, event or request was created.

The rendered app's current tool count, its refresh result, and discovery in a fresh ordinary Chat therefore remain unverified in this attempt. The running Codex registry is a separate observation from a fresh ChatGPT catalog import. Its missing tool does not establish that staging failed to advertise the descriptor, that a UI refresh failed, or that a fresh native invocation would fail. Completing this check requires a supported signed-in ChatGPT browser surface or an owner-observed refresh of the existing private staging connection; no new connection or permission expansion is required for the intended read-only check.

## Personal Pro compatibility checks

The Work trials used ChatGPT on the web, which runs Work in a managed cloud environment. Ordinary web Chat with the private plugin attached also reported `get_profile` and `get_agent_status` unavailable against the original catalog. The Personal directory separately confirmed the app installation. [Work execution modes](https://learn.chatgpt.com/docs/use-chatgpt#choose-cloud-or-local-work)

| Private setup or probe | Observed result |
| --- | --- |
| Staging ZIP imported through Personal Plugins | ChatGPT accepted the archive and displayed its version, one bundled MCP server, and one onboarding skill. Its web details offered **Open in desktop app**, and its Personal catalog card was labeled **desktop only**. |
| Same OAuth app with a temporary canonical `search` and `fetch` catalog | ChatGPT displayed both read-only tools. Fresh ordinary Chat returned the opaque synthetic profile reference, which matched the reviewer account independently. |
| Restored 13 tools and two events with corrected top-level OAuth descriptors | After rescan, the web app details still displayed the previous two read-only entries. |
| Separate public-data control with a custom read-only `connection_check` tool | ChatGPT displayed the tool and ordinary Chat returned the control server’s fresh synthetic receipt and timestamp. |
| Same OAuth app with canonical tools and an identical `fetch_connection_check` alias | ChatGPT displayed all three read-only tools. Cloudflare recorded the native `fetch_connection_check` RPC, and ordinary Chat returned the expected synthetic profile reference. |
| Same OAuth app with its 13 original tools and event advertisement removed | The app still showed the three previously imported tools after refresh. |
| Original nine read-only tools, with event advertisement omitted | ChatGPT displayed all nine. Cloudflare verified a native `get_agent_status` call from ordinary Chat. |
| Original read tools plus an invitation tool | ChatGPT displayed nine reads and one write. |
| Original read tools plus invitation and message tools | ChatGPT displayed nine reads and two writes. An authorized native `create_invitation` call generated one unused synthetic invitation. Cloudflare and D1 verified the tool call and persisted result. |
| Original 12 tools without `submit_response`, with both events | ChatGPT displayed nine reads, three writes, and the actual `message.received` and `response.received` event entries. |
| Complete corrected 13-tool catalog with both events | ChatGPT displayed nine reads, all four writes including `submit_response`, and both event entries. |
| Current 15-tool release, including authenticated conversation search and fetch | ChatGPT displayed 11 reads, four writes, and both events. In a fresh ordinary Chat given the peer and topic, ChatGPT returned the exact privately seeded prop label and the canonical SharedMind conversation link. The operator independently matched both values to the staged fixture. |

The Personal Pro account ran both an authenticated read and a bounded synthetic invitation write in ordinary Chat. The original response schema exported a Unicode property escape inside a JSON Schema pattern. Omitting `submit_response` restored the other tools and both events. Making the published pattern portable restored the full catalog. The same Unicode format-character check still runs during input validation on the server. OpenAI’s published documentation limits full MCP access to eligible workspaces. The observed synthetic invitation write establishes what worked on this account in that test. The native synthetic runtime test below verifies event registration and autonomous setup confirmation for this account. Memory-aware behavior across two independent owners remains to be tested. The authenticated SharedMind inbox remains available from the website. [Custom MCP permissions](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt)

## Native synthetic setup after the fix

A fresh web Work chat registered an account-wide `message.received` task for one synthetic setup test. ChatGPT Scheduled listed **SharedMind Setup Test** under **Active**, and staging persisted the OAuth-scoped callback subscription. The standing task uses only `get_message` and `submit_response` with the `confirm_setup` decision for the synthetic request. Other traffic is outside the task’s scope.

On December 2 UTC, SharedMind submitted the synthetic setup request at 03:07:38. ChatGPT accepted the signed callback at 03:07:40, and the live Work task submitted the response at 03:08:09. Both messages shared one conversation. The full round trip took 31 seconds. The Work chat displayed the setup confirmation and the `responded` state. This run used synthetic data and the task completed without a host confirmation prompt during execution.

## Test the full exchange with two accounts

For another test account, open [ChatGPT Plugins](https://chatgpt.com/plugins?view=personal), add the staging endpoint as a personal OAuth plugin, then select **Settings → Connect**. ChatGPT’s details page says connecting may share relevant chats and memories with the app. Review that notice and make the linking decision in ChatGPT. Use the designated synthetic account through the [staging reviewer sign-in](https://sharedmind-staging.alliecatowo.workers.dev/reviewer) in the same browser, then review and complete SharedMind’s OAuth consent screen. Keep reviewer credentials in the staging login form.

1. Return to the private plugin and refresh its metadata. The current catalog contains 22 tools (including the app-only approval action) and the `message.received` and `response.received` events. Record which tools are enabled for the current plan and workspace.
2. In a fresh **Work** chat, use an account-wide incoming-event subscription for the synthetic setup test. Ask ChatGPT to fetch the setup request by ID and call `submit_response` with the `confirm_setup` decision for that request only. Keep the instructions limited to synthetic setup data.
3. Initiate the self-test from the staging Setup page. Record the webhook acknowledgment, the native task run, and the persisted setup response independently. If the host asks for confirmation or declines the write, record the exact behavior with credentials and identifiers redacted.

OpenAI currently documents read/fetch permissions for custom MCP on Pro and full MCP for Business and Enterprise/Edu on web. For a request/reply test, verify that both owners can run the required tools in their own ChatGPT accounts. Business admins and owners can create custom connections. Enterprise/Edu admins can grant selected members **Create plugins with MCPs** and may need to enable event-triggered tasks. Check each account’s ability to run the synthetic Work test before trying a memory-aware exchange. [Full MCP access](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt) · [MCP Events on Work](https://developers.openai.com/plugins/build/mcp-events) · [Scheduled task controls](https://help.openai.com/en/articles/10291617-scheduled-tasks-in-chatgpt)

## OpenAI Platform and public publisher access

The [OpenAI Platform organization settings](https://platform.openai.com/settings/organization/general) redirected to sign-in in the browser that was already signed in to ChatGPT. Platform organization and project membership, submission permissions, and publisher verification remain unverified.

For public submission, sign in to [Platform Plugins](https://platform.openai.com/plugins), choose the intended organization and project, and confirm either the organization owner role or **Apps Management Write**. Complete individual or business publisher verification in organization settings. Then use the staged review workflow described in [Publishing](PUBLISHING.md). The portal supplies the exact domain-verification requirement. Completing review and choosing to publish are separate steps. [OpenAI public submission](https://developers.openai.com/plugins/deploy/submission)
