# OpenAI access and native test status

Observed December 1, 2026. [SharedMind staging](https://sharedmind-staging.alliecatowo.workers.dev/) is available. Its public OAuth metadata resolved, advertised PKCE S256 and dynamic client registration, and an unauthenticated MCP POST returned 401 with the protected-resource challenge. The deployed protocol test discovered 13 tools and two events. The signed request reached a synthetic callback in 5.9 seconds, and a manually driven request/reply exchange took 12.3 seconds. These timings measure SharedMind and the test receiver. The [native two-account test](TWO_ACCOUNT_TESTING.md) measures ChatGPT Work execution, write confirmations, and memory behavior.

## Verified in ChatGPT

- The existing web session is on the personal Pro plan. **Plugins → Add** offered **Add custom MCP server** and **Upload plugin archive**. The home page exposed the **Work** selector and **Scheduled** navigation.
- Created and preserved one personal OAuth plugin named **SharedMind Staging** using the [staging MCP endpoint](https://sharedmind-staging.alliecatowo.workers.dev/mcp). ChatGPT identified it as **Your cloud plugin** and listed it under installed plugins. Its advanced setup discovered dynamic client registration, the staging OAuth endpoints, and the selected default scopes `sharedmind:read`, `sharedmind:write`, and `sharedmind:events`.
- The private plugin’s **Settings** showed **Connect**. Before account linking, the app details showed **No tools available for this app**. Native ChatGPT tool and event discovery, OAuth completion, and task creation are pending. The plugin was created through the custom-server flow. Workspace and public publication were left untouched.

[Connect and test a plugin](https://developers.openai.com/plugins/deploy/connect-chatgpt) · [ChatGPT custom MCP permissions](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt)

## Finish the private connection

Open [ChatGPT Plugins](https://chatgpt.com/plugins?view=personal), select **SharedMind Staging**, then **Settings → Connect**. ChatGPT’s details page says connecting may share relevant chats and memories with the app. Review that notice and make the linking decision in ChatGPT. If continuing, use the designated synthetic account through the [staging reviewer sign-in](https://sharedmind-staging.alliecatowo.workers.dev/reviewer) in the same browser, then review and complete SharedMind’s OAuth consent screen. Keep reviewer credentials in the staging login form.

1. Return to the private plugin and refresh its metadata. Check the MCP inventory for 13 tools and the `message.received` and `response.received` events. Record which tools are enabled for the current plan and workspace.
2. In a fresh **Work** chat, use an account-wide incoming-event subscription for the synthetic setup test. Ask ChatGPT to fetch the setup request by ID and call `submit_response` with the `confirm_setup` decision for that request only. Keep the instructions limited to synthetic setup data.
3. Initiate the self-test from the staging Setup page. Record the webhook acknowledgment, the native task run, and the persisted setup response independently. If the host asks for confirmation or declines the write, record the exact behavior with credentials and identifiers redacted.

OpenAI currently documents read/fetch permissions for custom MCP on Pro and full MCP for Business and Enterprise/Edu on web. The request/reply test needs both owners to have write access in their respective workspaces. Business admins and owners can create custom connections. Enterprise/Edu admins can grant selected members **Create plugins with MCPs** and may need to enable event-triggered tasks. Check each account’s ability to run the synthetic Work test before trying a memory-aware exchange. [Full MCP access](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt) · [MCP Events on Work](https://developers.openai.com/plugins/build/mcp-events) · [Scheduled task controls](https://help.openai.com/en/articles/10291617-scheduled-tasks-in-chatgpt)

## OpenAI Platform and public publisher access

The [OpenAI Platform organization settings](https://platform.openai.com/settings/organization/general) redirected to sign-in in the browser that was already signed in to ChatGPT. Platform organization and project membership, submission permissions, and publisher verification remain unverified.

For public submission, sign in to [Platform Plugins](https://platform.openai.com/plugins), choose the intended organization and project, and confirm either the organization owner role or **Apps Management Write**. Complete individual or business publisher verification in organization settings. Then use the staged review workflow described in [Publishing](PUBLISHING.md). The portal supplies the exact domain-verification requirement. Completing review and choosing to publish are separate steps. [OpenAI public submission](https://developers.openai.com/plugins/deploy/submission)
