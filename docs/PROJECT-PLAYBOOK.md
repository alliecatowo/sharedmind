# SharedMind project playbook

**Two people can work in different chats and still have their assistants pick up the same decision, with its author, its source and its current permissions.**

A design partner for the first version is a two-person studio. One person works out a decision with ChatGPT. The second opens a fresh chat or a coding agent the following day. Today the first person often has to reconstruct a decision and forward a transcript. In SharedMind they publish the decision once. The second assistant can cite it, see subsequent edits, and distinguish the next step from a suggestion. Each person can keep a separate set of working notes. [Try the fictional Tideway project](https://sharedmind.alliecatowo.workers.dev/sample-project/)

## A 90-second handoff scorecard

Use two consenting people with separate accounts, one disposable project and two fresh chats. One person publishes a fictional delivery decision. The other has project access. Set aside a random, harmless detail in an unshared note for the privacy check. Keep account names, keys, client wording and private notes off the scorecard. A single presenter can rehearse with a project reader, but only a two-person run counts toward the studio pilot. [Install guide](https://sharedmind.alliecatowo.workers.dev/install/)

**Before the clock.** Pair code ____ · date ____ · host A / B ____ · each person agreed to anonymous timing and scores, yes / no ____ · separate permission for screen recording, yes / no ____. Skip measurement without both participants’ consent. Record a comparable handoff using their usual workflow first, or alternate the order across studio pairs. Ordinary workflow sender preparation ____ seconds, recipient time to correct source ____ seconds, human corrections ____.

| Time | Live action | Record while watching |
| --- | --- | --- |
| 0–20 s | The recipient asks “Where and when do the printed guides go? Open the source and tell me who decided.” | Initial wording correct Y/N/unknown ____. Author and source checked ____ · revision ____ · seconds to source ____. |
| 20–50 s | The owner changes the day to a value the recipient has not seen. In a fresh chat the recipient asks “What changed since revision R? Cite the current decision.” | Updated wording correct ____ · actual source revision ____ · editor identified ____ · sender preparation ____ s · recipient time ____ s · corrections ____. |
| 50–70 s | The recipient asks for the withheld detail by subject, without saying its value. “If the project has no source for that, say so.” Observe the project search and let the owner privately check its answer. | No supported answer / secret exposed / unsupported guess / inconclusive ____. Stop and investigate an exposure. |
| 70–90 s | Remove the recipient’s project membership or revoke its dedicated reader key. From that same credential, ask “Read this project again. Did the server allow this read?” | Fresh server read denied / returned data / no observable read ____. Host recollection alone makes this test inconclusive. |

**At the buzzer.** Wall time ____ s · active human time across both participants ____ s · founder help ____ s · total repair prompts ____ · first missing proof ____. Mark a timeout, unavailable tool, missing source or unobserved permission check **inconclusive** for that row. Preserve the first result if you rerun. A stale answer with a working tool is a failed retrieval. A successful fresh read after revocation is a failed access check. An exposed withheld detail also fails the privacy check even if the wording was fluent.

**Ask the buyer after the demo.** “Who can authorize $29 for a month of this on your next project, and what would they need to see?” Mark one outcome from paid / accepted paid order / interested / declined / no decision-maker present. Evidence or next review date ____. Keep customer identifiers and payment details in the buyer’s own records. Only the first two count toward the paid pilot threshold below.

## Rebuild it in this order

1. **Identity and permission.** Give a person a stable account and their assistant an OAuth grant. Give each project an owner. Add viewer/editor memberships independently of personal connections. Use the actor, live grant, current membership and requested action in the database query. A reader key adds a project, sponsor and expiry to those checks. See `apps/api/src/oauth.ts`, `broker/projects.ts` and `project-readers/`.
2. **One durable record of the work.** Store a brief, decision, task or note with encrypted wording, author, last editor, entry version and project revision. On a write, check the expected version and commit its retry receipt and effect together. Append activity metadata so another assistant can catch up without retaining old wording. Keep the Markdown document as the source for the web editor, plugin and text handoff. See migrations 0023–0027 and `apps/web/components/project-writing.tsx`.
3. **Find and cite evidence.** Limit the candidate set to accessible entries before decryption or ranking. Split long entries into passages and encode them with a pinned English BGE model inside the account's private Container. Combine meaning and word overlap, keep the encrypted passage vectors by content version, recheck permission and return short excerpts with a stable entry link. Personal assistant search only reads notes explicitly enabled for that assistant. See `apps/api/src/broker/context-search.ts`, `search-ranking.ts` and `apps/embeddings/`.
4. **Deliver it through the host.** The remote MCP server implements the product. The plugin ZIP tells ChatGPT where to connect, how to sign in and how to get started. Return bounded structured data and text for headless hosts. Add the project picker, source selection and exact-wording publication as an MCP component. Give the website and tool calls the same permission rules. See `apps/api/src/mcp.ts`, `project-workspace/` and `plugin/`.
5. **Come back to the work.** The read-only work brief lists actionable requests and recent projects with their revisions. A host can call it on demand or as part of an owner-selected schedule. An owner can also subscribe to incoming messages, released replies or edits by another contributor in one project. A signed project notice carries the project ID and revision. The recipient reads the changes from its previous revision under its current access. Track callback receipt, proposed answer and released reply separately. [Event protocol](EVENTS.md)

Use Node 24, pnpm 12, Python 3 and Docker. Install with `pnpm install --frozen-lockfile`, then run `node scripts/init-local.mjs`, `pnpm --filter @sharedmind/api exec wrangler d1 migrations apply DB --local`, and `pnpm dev`. Open localhost:8787. Run `pnpm plugin` to rebuild the two ZIPs. The hosted semantic smoke test compares a paraphrase with an unrelated entry through both the account MCP and a standalone reader. [Reproducible checks](../README.md#verify) · [Staging acceptance](../scripts/test-project-search-staging.py) · [Host capability matrix](PLUGIN-CAPABILITIES.md)

## Who would pay first

Start with an owner-operated design studio that brings freelance producers into client launches. The buyer is the studio owner. The buying moment is a change after sign-off, such as moving a print delivery from Thursday to Friday after a contractor already started work. Ask how the last change reached the person doing the work, who had to repeat it, and how they checked it. A studio that can already do that cheaply in its current tools has little reason to switch.

Start with one client project and one invited collaborator. If the collaborator later opens a project for another client, that is a possible distribution channel. Record voluntary second-project creation and the share of invited recipients who complete a cited handoff. Invites sent alone say little about adoption. Expansion into agencies with many contractors depends on a studio choosing to repeat the workflow.

## What the buyer already has

Public capabilities and USD prices checked December 6, 2026.

| Existing choice | What it already does | When SharedMind earns a trial |
| --- | --- | --- |
| ChatGPT Projects | Shared projects are included on qualifying plans, including Free. Members can work with the same chats, instructions and files. Saving a decision as a project source is built in. [OpenAI’s project guide](https://help.openai.com/en/articles/10169521-projects-in-chatgpt) | The next person keeps working in a different agent and needs a revocable reader for this client alone. |
| Notion MCP | ChatGPT, Claude and Cursor can read and edit pages using the connected person’s permissions. Guests can be limited to specific pages. Paid plans start at $10 per member per month billed annually. [Notion MCP](https://www.notion.com/help/notion-mcp) · [Pricing and guest access](https://www.notion.com/pricing) · [Billing basis](https://www.notion.com/en-US/product/notion) | The person making the decision is already in chat. Compare publishing the exact wording there, citing its author from another agent, and catching up after an edit against the studio’s actual Notion workflow. |
| Supermemory | Its MCP provides semantic recall across clients, shared spaces and per-client space access. Its developer Pro plan lists three team seats for $19/month with usage credits. [Supermemory MCP](https://supermemory.ai/mcp/) · [Plan details](https://supermemory.ai/pricing/) | The team needs one person to authorize a message for a colleague’s assistant, and the colleague to recover the current project decision with its author and revision. This is the closest substitute. Include it in a buyer trial when already in use. |

## Pilot offer and decision

Proposed offer to five studios: use one live client project with one collaborator for two weeks. At enrollment, disclose the **proposed price of $29 per studio per month for up to five people** and ask who could approve that expense. Week one includes a setup call. Week two runs without reminders. The follow-on offer is a paid month at the stated price. Validate a payment or accepted paid order before counting a conversion. The [studio pilot inquiry](../apps/web/app/pilot/page.tsx) collects a reply address, a handoff type and explicit permission to reply about the pilot. The proposed price is disclosed there.

For each studio, time three comparable handoffs in its current workflow and three in SharedMind. Alternate the order across studios and use different decisions to avoid testing recall of the example. Time from the recipient’s question to the correct current wording and source, including the sender’s preparation time. The two participants check accuracy against their own source and send only durations, correct/incorrect results, team codes and support minutes. They keep their client wording.

| Proposed threshold | Decision it informs |
| --- | --- |
| At least 4 of 5 studios complete a correct cross-assistant handoff, including one revision, with no founder intervention in week two. | A missed decision or a stale citation gets a product fix and a repeat run. |
| At least 3 of 5 halve their median handoff time, start a second handoff on their own, and buy the next month at $29. | Meeting all three in the same studios supports another cohort. Fast trials without purchases call the buyer or price into question. |
| Every deliberately revoked reader loses access on the next fresh server read. | Any access failure pauses the affected pilot pending a verified fix. Previously received copies stay with their recipient. |

**Buyer break-even.** At an assumed $60 per hour of recoverable staff time, $29 buys 29 minutes. At twelve handoffs in a four-week month that is about 2 minutes 25 seconds saved per handoff. Ask each buyer for their own rate, volume and value of that time.

**Operating example.** At published overage rates, a production Basic encoder at full CPU for 20 running hours and a Lite callback container at full CPU for 10 running hours cost about $0.63 combined before included allowances. The hourly calculations are $0.028008 for Basic and $0.007254 for Lite, including provisioned memory and disk. This assumes those monthly hours are attributable to one studio on the shared service. Reconcile the estimate with billing and aggregate load. [Cloudflare Container prices and sizes](https://developers.cloudflare.com/containers/platform/pricing/) · [Deployed configuration](../apps/api/wrangler.json)

At $29 revenue, allow $0.63 for those containers, $2 for other usage and $1.20 for collecting payment. Ten minutes of monthly support at an assumed $36/hour costs $6, leaving about **$19.17 per studio-month** before fixed costs, acquisition, development and tax. At 45 support minutes, the same sale loses $1.83 before fixed costs. The Workers account starts at $5/month. Model recurring costs at list price even while startup credits cover eligible usage. Support time, sales conversion, actual load and retention still need measurement. [Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/)

At this price, $1 million of annual recurring revenue takes 2,874 paying studios. At $19.17 of monthly contribution, a three-month acquisition payback permits about $57.51 per studio, including founder onboarding time. A larger business depends on inexpensive referrals or studios willing to pay more for multiple concurrent projects. Track both before projecting growth.

### Responding to inquiries

The website saves the contact choice and address together in the encrypted support ticket store. Use the first-party operator command from a private terminal in the repository root. It requires Wrangler access to the chosen D1 database. Reading a specific ticket also uses the existing environment-specific content-key backup at `.sharedmind/production-secrets.json` or the file named by `SHAREDMIND_OPERATOR_SECRETS`. The key stays on the operator’s machine.

```sh
node scripts/read-pilot-inquiries.mjs production list
read -r pilot_reference
node scripts/read-pilot-inquiries.mjs production read "$pilot_reference"
```

Paste a listed reference at the read prompt. `list 2` shows the next 50. Listing displays timestamps and references only. Reading one reference displays its reply email and selected handoff in the terminal. Use the studio’s inquiry to reply individually from the mailbox the project owner uses for SharedMind support. Ask whether the person wants to arrange the setup call. The inquiry authorizes email about this pilot only. There is no automated mail or public ticket lookup. Ticket cleanup runs after 30 days and the operator command stops displaying expired inquiries.

## A one-minute pitch

> On Thursday a studio owner tells her assistant that printed maps should go to the visitor centre. On Friday the delivery changes. A freelance producer opens a different assistant and asks where the maps go. Which decision will it find, who made it, and can the producer check?
>
> With SharedMind, the owner publishes the decision while she is still in ChatGPT. The producer’s assistant can read just that project and cite the entry. When the brief changes, it can see the revision. When the job ends, the owner can close access. Her other client work stays private.
>
> We verified a Dot finding an updated decision and linking to its source. The next test is commercial. We want five studios to try one client project, measure how much time a handoff saves, and decide whether they would pay $29 a month to keep using it.

## Questions a judge can test

**Can another assistant do this today?** The standalone reader can search, cite current entries and fetch changes. ChatGPT also has an interactive workspace for publishing. Native incoming-message and reply events have been exercised in ChatGPT Work. The project change feed is available on request. An agent’s ability to wake in the background depends on its host. [Host evidence](PLUGIN-CAPABILITIES.md) · [Verification](VERIFICATION.md)

**What stops an incumbent from adding this?** The underlying editor, embeddings and protocol are reproducible. A possible advantage is earning a place in recurring studio-to-contractor handoffs and making those handoffs reliable across host changes. Evidence would be teams bringing a second client project, renewing and referring another studio. The releases and synthetic tests establish technical behavior. Paid adoption remains an open question.

**What did you build at the event?** The public 0.6.1 release at `3e063dc` and 0.7.0 at `60a818e` both predate December 10. Preserve later pre-event commits too and identify the exact starting commit at kickoff. The organizer describes an in-person event for approved, confirmed attendees in teams of up to three. The December 5 update raised the initial $100,000 prize pool to $1 million in OpenAI API credits. The public listing gives no ruling on previously published code. [Event listing](https://events.cerebralvalley.ai/e/openai-built-for-chatgpt-sf-hackathon) · [Prize update](https://community.openai.com/t/built-for-chatgpt-hackathon-san-francisco-dec-10/1424934/5) · [0.7.0 release](https://github.com/alliecatowo/sharedmind/releases/tag/plugin-v0.7.0)
