# SharedMind project playbook

**Two people can work in different chats and still have their assistants pick up the same decision, with its author, its source and its current permissions.**

A design partner for the first version is a two-person studio. One person works out a decision with ChatGPT. The second opens a fresh chat or a coding agent the following day. Today the first person often has to reconstruct a decision and forward a transcript. In SharedMind they publish the decision once. The second assistant can cite it, see subsequent edits, and distinguish the next step from a suggestion. Each person can keep a separate set of working notes. [Try the fictional Tideway project](https://sharedmind.alliecatowo.workers.dev/sample-project/)

## A three-minute demonstration

| Person and surface | Action | What the audience should see |
| --- | --- | --- |
| First owner, ChatGPT | Attach SharedMind. Ask “Open my SharedMind workspace.” Create a project called Tideway field guide. | The project opens with one owner. An empty project has a real empty state. |
| Owner, project | Publish “Deliver printed maps to the visitor centre on Thursday” as a decision. Invite a second person as an editor from People. | The author, entry version and project revision accompany the wording. An invitation opens only this project. |
| Editor, separate chat | Connect their own account. Ask “Where and when should the paper guides arrive? Cite the decision and who made it.” | A project search returns the decision, its author and a link to the source entry. The editor can open it and check the wording. |
| Editor, workspace | Change Thursday to Friday. Note the new revision. | The decision keeps its original author. The edit has its own contributor and version. |
| Owner, Dot | Ask “Check my SharedMind work brief. What changed in Tideway since revision R?” Substitute the actual earlier revision. | The brief identifies the project. The change tool identifies the edit. The assistant can follow the source to get Friday. |
| Owner, project | Remove the editor. Have the editor query the project again. | The server checks membership on the next read. A previously downloaded copy can persist. |

A single-person presenter can give another compatible agent a short-lived, read-only key for this project. Keep the key off screen. The agent can search for the decision and read its handoff. Two distinct accounts are needed to demonstrate editor attribution and membership revocation. The public sample works immediately and keeps changes in the browser tab. [Install guide](https://sharedmind.alliecatowo.workers.dev/install/)

## Rebuild it in this order

1. **Identity and permission.** Give a person a stable account and their assistant an OAuth grant. Give each project an owner. Add viewer/editor memberships independently of personal connections. Use the actor, live grant, current membership and requested action in the database query. A reader key adds a project, sponsor and expiry to those checks. See `apps/api/src/oauth.ts`, `broker/projects.ts` and `project-readers/`.
2. **One durable record of the work.** Store a brief, decision, task or note with encrypted wording, author, last editor, entry version and project revision. On a write, check the expected version and commit its retry receipt and effect together. Append activity metadata so another assistant can catch up without retaining old wording. Keep the Markdown document as the source for the web editor, plugin and text handoff. See migrations 0023–0027 and `apps/web/components/project-writing.tsx`.
3. **Find and cite evidence.** Limit the candidate set to accessible entries before decryption or ranking. Split long entries into passages and encode them with a pinned English BGE model inside the account's private Container. Combine meaning and word overlap, keep the encrypted passage vectors by content version, recheck permission and return short excerpts with a stable entry link. Personal assistant search only reads notes explicitly enabled for that assistant. See `apps/api/src/broker/context-search.ts`, `search-ranking.ts` and `apps/embeddings/`.
4. **Deliver it through the host.** The remote MCP server implements the product. The plugin ZIP tells ChatGPT where to connect, how to sign in and how to get started. Return bounded structured data and text for headless hosts. Add the project picker, source selection and exact-wording publication as an MCP component. Give the website and tool calls the same permission rules. See `apps/api/src/mcp.ts`, `project-workspace/` and `plugin/`.
5. **Come back to the work.** The read-only work brief lists actionable requests and recent projects with their revisions. A host can call it on demand or as part of an owner-selected schedule. A separate signed MCP event wakes a subscribed host on incoming messages and released replies. Read the referenced item on delivery. Track callback receipt, proposed answer and released reply separately. [Event protocol](EVENTS.md)

Use Node 24, pnpm 12, Python 3 and Docker. Install with `pnpm install --frozen-lockfile`, then run `node scripts/init-local.mjs`, `pnpm --filter @sharedmind/api exec wrangler d1 migrations apply DB --local`, and `pnpm dev`. Open localhost:8787. Run `pnpm plugin` to rebuild the two ZIPs. The hosted semantic smoke test compares a paraphrase with an unrelated entry through both the account MCP and a standalone reader. [Reproducible checks](../README.md#verify) · [Staging acceptance](../scripts/test-project-search-staging.py) · [Host capability matrix](PLUGIN-CAPABILITIES.md)

## What the investment case rests on

The initial buyer hypothesis is a small team already paying for AI tools and regularly switching between chats or providers. The product gives them a shared answer to “What have we decided?” that carries forward across those boundaries. Shared documents and chat projects already bring collaborators together. SharedMind’s specific value is a permissioned handoff that a second assistant can query by meaning, cite to the original author, and revisit by revision.

The most informative pilot is a real team handing over a live project for a week. Record how long a second person takes to find the right decision and original source, whether they return after a change, and whether the team repeats the handoff the following week. Collect timings, success counts and voluntary feedback without collecting project wording. Team pricing, willingness to pay and repeat use are hypotheses until pilot customers demonstrate them.

For the December 10 event, preserve the earlier public release at `3e063dc`, this release and event-day commits separately. The organizer lists OpenAI API credits as prizes and a finalist pitch. Check the organizer's rules for using existing work before presenting it as event output. [Event listing](https://events.cerebralvalley.ai/e/openai-built-for-chatgpt-sf-hackathon)
