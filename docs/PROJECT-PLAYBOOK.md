# SharedMind project playbook

**Two people can work in different chats and still have their assistants pick up the same decision, with its author, its source and its current permissions.**

A design partner for the first version is a two-person studio. One person works out a decision with ChatGPT. The second opens a fresh chat or a coding agent the following day. Today the first person often has to reconstruct a decision and forward a transcript. In SharedMind they publish the decision once. The second assistant can cite it, see subsequent edits, and distinguish the next step from a suggestion. Each person can keep a separate set of working notes. [Try the fictional Tideway project](https://sharedmind.alliecatowo.workers.dev/sample-project/)

## A 90-second handoff scorecard

One person changes a print delivery after sign-off. Can their collaborator return to a private, accurate update without asking anyone? Use two consenting people, separate accounts and a disposable project. Use a fictional decision and keep account names, callback URLs, client wording and private notes off the scorecard. A presenter with a project reader can rehearse the lookup. [Install guide](https://sharedmind.alliecatowo.workers.dev/install/)

**Before the clock.** Record the pair code, host, date, and whether both people agree to anonymous timing and scores. Ask separately about recording. The collaborator checks the original decision and its source, chooses to follow this project in their own cloud Work chat, and finishes the initial setup check. Record the starting revision and whether the project shows an active subscription. If the host cannot register the trigger, mark that outcome and go straight to the manual lookup.

| Time | What the pair does | What the observer records |
| --- | --- | --- |
| 0 s | The editor commits one new delivery day the collaborator has never seen. Keep the other details the same. | Commit time, entry version, project revision and editor. The editor keeps the expected wording privately. |
| 0–75 s | The collaborator leaves the task idle. Both people hold off on prompts, forwarding the change and pressing **Run now**. | Time of a matching webhook acknowledgment, if observable. Separately record the native task run time and first visible update in the collaborator’s chat. |
| 75–90 s | Inspect the recipient’s task history and existing output for the run linked to that edit. Open its citation to check the current source. | Did the task start on its own? Did the update give the correct day, identify the editor and link the correct live entry? Mark each yes, no or unobserved. |

**At the buzzer.** A correct idle update needs a matching native event run and correct, sourced output in the collaborator’s chat before anyone prompted it. Record partial evidence as **registered**, **callback acknowledged**, **native run with missing or incorrect output**, or **no run observed by 90 seconds**. Preserve the first result and record a later arrival with its actual time. A no-show on stage leaves the delivery time unknown. [Event protocol and task controls](EVENTS.md)

**Manual lookup.** After the idle observation closes, ask a fresh chat, “What changed since revision R? Cite the current delivery decision and its editor.” Record the same correctness checks and seconds from the question to a correct answer. Label this result **on demand**. The pair can demonstrate successful retrieval even when no native run was observed.

**Privacy and revocation.** Ask about a harmless detail from an unshared note without supplying its value. The owner privately records whether the assistant abstained, guessed, or disclosed it. Then revoke the reader key or remove membership and request a fresh read with that same credential. Record server denial, returned data or an unobserved read. Investigate an exposure or successful post-revocation read before continuing the pilot. [Two-account procedure](TWO_ACCOUNT_TESTING.md)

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

Proposed offer to five studios: use one live client project with one collaborator for two weeks. At enrollment, disclose the **proposed price of $29 per studio per month for up to five people** and ask who could approve that expense. Week one includes a setup call. Week two runs without reminders. The follow-on offer is a paid month at the stated price. Validate a payment or accepted paid order before counting a conversion. The [studio pilot inquiry](https://sharedmind.alliecatowo.workers.dev/pilot/) collects a reply address, a handoff type and explicit permission to reply about the pilot. The proposed price is disclosed there.

Have each studio try three comparable changes in its usual workflow and three with SharedMind. Let the pair forward, ping or look up a decision as they normally would. Use a different unseen detail for each change, alternate the order across studios, and agree on the same observation window before starting. Both participants check the source privately. Record one row per attempt, including timeouts, and report how many attempts produced a correct update within the window. For elapsed-time medians, compare the same start and finish across workflows and give the number completed out of all attempts. Record on-demand retrieval separately because its clock starts with a question.

| Method | Correct day, editor and source? | Commit to first correct update or agreed cutoff | Active minutes, editor + recipient | Human interruptions |
| --- | --- | --- | --- | --- |
| Usual studio workflow | ____ | ____ | ____ + ____ | Human pings / chasers ____ · unwanted alerts ____ |
| SharedMind with the collaborator idle | ____ | ____ | ____ + ____ | Human pings / chasers ____ · unwanted alerts ____ |
| SharedMind requested on demand | ____ | Time from manual question ____ | ____ + ____ | Prompts or corrections ____ |

Record one-time setup and founder support separately from recurring handoff time. Ask the recipient which alert changed what they did and which they would mute. Ask the buyer, “Would you keep the current way, use lookup alone, or pay $29 for the next month of SharedMind? What difference did following changes make?” Record their preferred workflow, decision-maker and outcome (paid, accepted paid order, interested, declined or undecided). Keep payment evidence privately with the buyer. Count purchases or accepted paid orders toward the paid target.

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

> On Thursday a studio owner tells her assistant that printed maps should go to the visitor centre. On Friday a teammate changes the delivery address. The freelance producer is working in another chat. How does the producer find out in time to redirect the printer?
>
> With SharedMind, the owner publishes the decision while she is still in ChatGPT. The producer’s assistant can read just that project and cite the entry. If the producer follows the project in ChatGPT Work, a teammate’s edit can bring the new wording and its source into the producer’s chat. When the job ends, the owner can close access. Her other client work stays private.
>
> In staging, Work posted a teammate’s edit without a prompt. In a separate test, a Dot found a revised decision on request and linked to its source. We want five studios to try one client project, measure how much time a handoff saves, and decide whether they would pay $29 a month to keep using it.

## Questions a judge can test

**Can another assistant do this today?** The standalone reader can search, cite current entries and fetch changes. ChatGPT also has an interactive workspace for publishing. In a native staging run, a ChatGPT Work task woke after a teammate’s edit and posted the new decision, editor and source. Ordinary ChatGPT can check delivery on request. Dot and standalone project readers have demonstrated on-demand retrieval. Native incoming-message and reply tasks have also been tested in Work. [Host evidence](PLUGIN-CAPABILITIES.md) · [Verification](VERIFICATION.md)

**What stops an incumbent from adding this?** The underlying editor, embeddings and protocol are reproducible. A possible advantage is earning a place in recurring studio-to-contractor handoffs and making those handoffs reliable across host changes. Evidence would be teams bringing a second client project, renewing and referring another studio. The releases and synthetic tests establish technical behavior. Paid adoption remains an open question.

**What did you build at the event?** The cross-assistant handoff in 0.8, project events in 0.9 and private delivery receipts in 0.9.1 were built before December 10. At kickoff, record the exact starting commit. Use the changes after that commit to describe work done on site. The organizer describes an in-person event for approved, confirmed attendees in teams of up to three. The December 5 update raised the initial $100,000 prize pool to $1 million in OpenAI API credits. The public listing gives no ruling on previously published code. [Event listing](https://events.cerebralvalley.ai/e/openai-built-for-chatgpt-sf-hackathon) · [Prize update](https://community.openai.com/t/built-for-chatgpt-hackathon-san-francisco-dec-10/1424934/5) · [Pre-event releases](https://github.com/alliecatowo/sharedmind/releases)
