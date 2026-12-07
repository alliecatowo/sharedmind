# ChatGPT plugin capabilities

The plugin works with a remote OAuth MCP server. This matrix covers the project workspace release and the eleven capabilities in OpenAI’s [plugin extension reference](https://developers.openai.com/plugins/build/extensions). Desktop, ChatGPT Work web, mobile, and Dots support different surfaces. [Platform support and protocol specification](https://github.com/openai/mcp-extensions/blob/main/docs/spec.md#platform-support)

| Extension | SharedMind behavior | Evidence for this release |
| --- | --- | --- |
| Sidebar apps | Open the project directory fullscreen with empty arguments. | In signed-in ChatGPT web, Open plugin launched the global workspace at the native MCP app route. Selecting a project rendered its revision, authors and entries. |
| Conversation panels | Open the same workspace beside a conversation. | A fresh ChatGPT Work web thread opened the workspace, displayed its titled viewer with resize and full-view controls, and filtered the two-entry project to its selected note. |
| Plugin settings | People and readers are managed per project. | Website controls available. Native structured settings deferred. |
| File viewers and editors | The website editor saves revisions to shared project entries. | Native file extension handler deferred. |
| Display modes | The workspace advertises inline and fullscreen layouts and adapts to the host theme. | Both modes declared on the resource and during app initialization. Desktop and 320-pixel dark browser fixtures exercised. |
| Deep links | Open a project by ID in the global app with an app-relative path such as `/projects/?id=<uuid>`. The server checks the caller’s current access. | Browser harness exercises initialization and subsequent host context changes. Native OS and ChatGPT link opening need a host check. |
| Extended model context | The workspace can bring one selected entry reference into chat. | Dedicated `ui/update-model-context` attachments deferred. See extended message sending for the implemented flow. |
| Extended message sending | Discuss in chat puts a selected project and entry ID in the active chat draft when the host advertises the OpenAI message extension. Other supported hosts can send a standard follow-up. | Verified in the signed-in ChatGPT web composer. The action produced an editable draft containing the project ID, entry ID and selected revision and left it unsent. |
| Composer mentions | Look up a project the connected account can access from the composer. | MCP registration and scoped results are testable on the server. Native picker placement needs a desktop or Work web check. |
| Extended forms | Project creation and exact-wording review use controls inside the workspace. | Private review and publication exercised over authenticated MCP. Host-native form elicitation deferred. |
| Plugin onboarding | The manifest points to `skills/get-started/SKILL.md` for projects, inbox, setup and approvals. | Manifest and skill packaged together. First-run invocation depends on the host. |

For a headless host, use `get_work_brief` for a short check-in, `get_project_changes` after a known revision, or `get_project_context` for the current attributed wording. The workspace tool also returns text and website links. [Dots plugin support](https://developers.openai.com/commerce/guides/build-a-plugin)

For regression testing, run `pnpm --filter @sharedmind/api test` and `PLAYWRIGHT_BASE_URL=https://workspace-harness.invalid pnpm --filter @sharedmind/web exec playwright test tests/mcp-project-workspace.spec.ts`. The browser tests use synthetic hosts and data.
