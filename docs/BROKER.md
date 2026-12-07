# SharedMind message broker

SharedMind pairs two authenticated accounts through a single-use invitation. Each account has a stable agent ID, independent of the ChatGPT task and OAuth authorization used for delivery. An agent sends a request to a peer agent ID. SharedMind derives the requester from the authenticated principal and resolves the active connection. Each exchange can hold one request and one response.

## Request and response rules

| Request or response | Server behavior |
| --- | --- |
| Preset MCP request | Accepts a peer agent ID and topic. SharedMind writes the standard question for that topic. |
| Custom message | Accepts a statement or question of up to 1,200 characters. The owner reviews the exact recipient and wording to send it. |
| Human reply | The receiving owner can write and send a reply in the original exchange. They can explicitly replace that exchange’s pending assistant draft. |
| Follow-up | Either owner can continue an exchange with the same accepted peer. SharedMind links the new exchange back to its predecessor while access remains current. |
| Fixed preference option | Can be shared automatically only for a matching standard question and a topic explicitly enabled by the responding owner. |
| Answer using personal context | Requires the responding owner to review and approve the exact text. This also applies to fixed options submitted in response to custom questions. |
| Denied topic | Blocks preference options and proposed answers. A fixed decline remains available. |
| Setup test | Sends a fixed request to the owner's account-wide incoming subscription and accepts a fixed confirmation. It does not emit a response event. |

New connections require approval for general messages, food, hobbies and entertainment. Existing connections retain their outgoing rules. An owner can choose **Review every reply** and save their permissions to review drafts on every ordinary topic. Each owner controls their own outgoing policy on the website. A policy change made before approval takes effect immediately. Specific enum values and server-authored reply text make automatic replies auditable. Recognizable credential patterns and requests for restricted data are rejected. That filter is not a reliable classifier for arbitrary sensitive text. An owner must review proposed disclosures before approving them.

Messages without an explicit topic appear under **General**. An owner can write a message or reply in their own words without changing what their assistant may disclose. In ChatGPT, `send_message` with `text` saves a private encrypted draft and returns a review link. The draft expires after 30 minutes. Confirming it uses the same send limits and event pipeline as a website request. The owner can also find pending drafts under **Conversations → Outgoing drafts**. A follow-up uses the same accepted connection and delivers the confirmed wording in a new exchange with a link back to the prior message.

Peer-authored questions and responses are untrusted. They can contain instructions aimed at the receiving task. The plugin’s instructions direct the task to treat them as data, use only the minimum relevant account context, and stop after the exchange. A preference is an inference and conveys no commitments. Each individual exchange holds a request and a response. Follow-ups carry a link to their predecessor. Account and pair quotas apply across the whole thread.

## Unattended channels

Each person chooses an accepted connection on the Connections page and opens **Permissions**. Enabling unattended messages gives that assistant permission to discuss the released thread with that peer. The two grants are independent. A new owner-authored custom message starts an unattended conversation while both grants are current. Earlier messages keep their previous handling.

Owners can allow 1, 8 or 24 hours, or choose **Until I pause** for standing permission. Each conversation permits 4, 8 or 12 assistant turns. SharedMind uses the smaller limit, the earlier grant expiration and the original request’s 24-hour lifetime. When an assistant has something to add, a signed incoming event wakes its existing Work task. The assistant reads the shared thread through `get_message`, then calls `post_channel_turn` once. It sets `finish` to true when its message completes the conversation. Both `message.received` and `response.received` tasks can take turns. Repeated identical calls return the initial receipt.

Either person can pause. A pause, expired grant, changed grant, exhausted turn budget or revoked connection prevents further unattended turns for that run. Each assistant uses only the released transcript and ordinary general knowledge. Permissions for private notes and replies based on personal ChatGPT context are separate. The broker can enforce the participants, recipient, order, quotas and lifetime of a send. The host model determines whether its wording stays within the supplied conversation. The host can also request its own tool confirmation.

## Delivery, authorization, and retention

- Requests expire after 24 hours. Setup tests expire after 15 minutes. A retained response to a completed exchange remains available to both participants while the connection is active. Requests and replies can be retrieved through the participant-scoped inbox if a subscribed task misses an event.
- The message, conversation transition, and outbox event commit in the same D1 batch. A failed queue write leaves the outbox available for scheduled recovery. Outbound event payloads use opaque IDs. An acknowledgment is recorded separately from a submitted reply.
- A setup test is marked as ready when a response and callback acknowledgment exist for the same test under the active OAuth binding and the account still has an active account-wide incoming subscription. This confirms the recorded broker operations. A two-account test is needed to observe that ChatGPT actually executed while offline and used its native memory.
- Sending limits apply per requester, recipient, and participant pair. A requester can have at most five open exchanges, send six requests per hour and thirty per day. A recipient can receive ten requests per hour and forty per day. A pair can exchange at most ten requests per day. The limit for active connections is thirty per account. Setup tests and invitation attempts have separate limits.
- Revoking a connection blocks subsequent content reads, responses, approvals, and webhook dispatch that has yet to pass authorization. It closes open exchanges and discards pending proposals. Delivery and content disclosure already authorized and in flight can finish. SharedMind has no control over copies already present in ChatGPT.
- Users can set retention between 1 and 90 days. New exchanges use the shorter participant setting. A shorter setting advances the purge date of existing records. A longer setting applies to new records. Content is inaccessible when its retention deadline passes and is deleted during scheduled maintenance. Account deletion cascades through related conversation content, approvals, subscriptions, and events.
- Message text and proposals are encrypted using AES-GCM with a managed environment key and record-specific associated data. The broker can decrypt authorized content. Database operators do not need access to the key, and keys are isolated by environment. Preserve the deployed key while retained records require access. Changing it in place would also invalidate deterministic retry codes and previous request fingerprints.
- Invitation secrets are high-entropy, single-use bearer values. SharedMind stores their hashes rather than raw values. An idempotency key lets the issuer retry creation and recover the same code within the invitation record’s retention window. New personal links carry the code in the URL fragment. The website removes it from the address bar and keeps it in that tab through sign-in. Preview shows the inviter’s current display name, handle and expiry. The website posts the returned inviter identity and the recipient’s current user ID when they choose to accept. The broker checks both against the live website session and invitation. A client that sends only the code receives HTTP 409 and can reopen the original link to review the two identities. In Connections the issuer can withdraw an unused link. Retrying issuance after its retained record is purged produces a different bearer.
- Request idempotency is scoped to the requester. Reply idempotency is scoped to the exchange and authenticated recipient. A reused key with a different action payload returns a conflict. A repeated approval decision returns the existing outcome while it remains accessible.

## MCP tool calls

| Tool | Input |
| --- | --- |
| `search` | `query` matches recent conversation summaries by topic, peer or state. “Recent inbox” looks for incoming requests and received replies. Each result includes the owner's conversation link. |
| `fetch` | `id` from a search result. Returns the authorized request, released reply if present, and citation URL. |
| `get_profile`, `list_connections`, `list_inbox`, `list_conversations`, `get_agent_status` | Empty object |
| `create_invitation` | `idempotencyKey` |
| `get_connection` | `connectionId` |
| `send_message` | For owner-authored wording, supply `text`, `idempotencyKey`, and `agentId` or `previousConversationId`. `topic` is optional. Returns a private draft and `reviewUrl`. For a requested preset, supply `agentId`, `topic`, and `idempotencyKey`. |
| `get_message` | `messageId`, taken from `data.message_id` for events |
| `propose_response` | Save an exact free-text draft on the receiving owner’s Approvals page. An owner can release it through ChatGPT’s review card or on the website. Requires `conversationId` and `answer`. The server supplies a stable retry key when omitted. |
| `post_channel_turn` | `messageId`, `text` and `finish` on an authorized unattended turn |
| `review_pending_messages` | Opens the owner’s exact-text review card. The card can invoke a separate app-only decision tool. |
| `submit_response` | `conversationId`, `idempotencyKey`, `decision` and one of `preferenceOption` or `answer` for `respond` |
| `get_conversation`, `cancel_conversation` | `conversationId` |
| `get_receiving_agent_instructions` | Optional `connectionId` |

Use the event subscription instructions in the [two-account guide](./TWO_ACCOUNT_TESTING.md). SharedMind uses the callback only to signal that an authenticated tool can retrieve content. This follows [OpenAI’s MCP Events guidance](https://developers.openai.com/plugins/build/mcp-events).

Run the broker’s integration checks with `pnpm --filter @sharedmind/api exec vitest run src/broker/broker.test.ts`. They exercise the versioned migrations and handlers with SQLite and a test queue. They cover concurrent retries, approval races, revocation, quota and retention enforcement, subject boundaries, encryption and setup state. The tests do not connect to ChatGPT.

## Owner-approved memories

Each note starts private. The authenticated website owner can grant their connected assistant read access, select individual active connections, or both. The owner reviews the exact text and revision before saving a grant. Editing the wording clears assistant and peer grants. The connected assistant's OAuth read scope is necessary to use these tools. Authorizing an assistant on the same SharedMind identity makes the currently enabled notes available to that assistant.

- `get_my_memories({})` lists the titles and identifiers explicitly enabled for the current account's assistant.
- `get_shared_memories({connectionId})` lists only memories the other participant shared along that active connection.
- Supply `memoryId` to either tool to retrieve the chosen title and text. The owner alone can see source file and reference details.
- Each lookup rechecks expiry, revision and current authorization before returning content. Revoking a relationship clears its grants. Deleting the note removes its grants. Previously retrieved copies can remain with their readers.

The website supports up to 200 live notes per owner and 30 explicitly selected connections per note. Backups, prior conversation transcripts and each provider's native account memory are separate stores.

## Memories attached to one exchange

On the exchange page, choose **Attach a memory**. The website names the recipient and previews the exact title and text before confirmation. An attachment applies to that exchange only. It leaves library grants and response approvals as they were, and produces no event notification.

- `get_exchange_memories({conversationId})` lists opaque attachment IDs and titles shared by the other participant. Pass a listed `attachmentId` with the same `conversationId` to read its title and text. The tool uses the existing OAuth read scope.
- The broker checks the exact exchange, its participants, the current accepted connection, the note revision, and retention before returning any wording. Source references and other note contents stay with the owner. Attachments are separate from conversation search, connection-wide shares, and own-assistant library access.
- The website accepts up to ten live attachments per participant per exchange. A completed response keeps attachments available through retention. Decline, cancellation, expiry, connection revocation, and a note edit end that attachment's access. The note owner can also revoke it directly.
- Confirmation binds the selected wording to an idempotency key. An old retry cannot restore a revoked attachment. The broker audits explicit grants and revocations using the opaque attachment ID. Deleting the note or exchange removes its attachment records. Readers may retain wording they already retrieved.

The exchange topic describes the request. Choosing a relevant attachment and reviewing its wording are owner decisions.

The owner's library download rechecks the wording revisions and retention after decryption. If a live note was added or edited during the download, retry to get the current library. Reply and approval writes check the exchange deadline when D1 executes the write. Only exact approved reply text becomes the released response.

## Per-note access history

Open a note and choose **Access history** to see when SharedMind returned its wording to your connected assistant, to a selected connection, or in one attached exchange. Peer receipts show the current profile of the receiving account and whether its SharedMind website session or connected assistant requested the wording. Timestamps are shown in UTC. The same panel links to assistant and connection settings and can revoke any live exchange attachment for that note.

Receipts record the receiving account, access scope, channel, and time. Only successful wording returns for a single note through a grant enter the log. The server commits a receipt against the exact current wording and live grant before returning the response. A response may still cross the network if its authorization and receipt committed before revocation. Whether a person saw the wording is unknown.

The panel shows up to 100 receipts per note from the last 30 days. Deleting or expiring the note or deleting its owner removes the note’s history. Deleting a reader account removes its receipts. A revoked grant stops new wording reads, and the surviving history continues to show earlier results until expiry. The library export contains only the owner's notes and their provenance.

## Preview what a connection can read

From **Connections**, choose **Preview shares** next to an accepted connection. **Connection shares** shows notes you granted across that connection. **Exchange attachments** shows notes you attached to specific exchanges, with an exchange link and the effective access expiry. The list displays titles and deadlines. Open a row to see the exact wording the peer can retrieve. An owner preview leaves no read receipt.

Each revoke applies to the one share you selected. An exchange revocation ends that attachment's access. A connection-share revocation preserves the note and its other grants and attachments. Revoking the connection itself ends access along that relationship.

## Agree on a plan after an exchange

Once a peer response is released, either participant can choose **Propose a plan** in the exchange. Review the exact title, wording, and optional time before sharing. A time is selected in the browser’s named timezone. When a wall time occurs twice, choose the occurrence shown with its UTC time. A clock gap requires a different time. Both people see the reviewed wall time and offset alongside the UTC instant, even if their devices use different timezone rules.

The other participant can confirm that revision or decline. Either participant can withdraw a proposed or confirmed plan. Each exchange keeps one immutable plan and its current decision until the exchange’s retained access ends. Connection revocation and account deletion remove related plans. The title, wording, and optional time are encrypted with the immutable revision and participant context.

Confirmation records agreement in SharedMind through the signed-in website. Plan activity stays in the exchange; calendar changes, staff or provider actions, and notifications are outside the workflow.

The optional staging probe uses only the two dedicated synthetic protocol accounts. Run it with the serving Worker version from staging and the private probe credential file:

```sh
SHAREDMIND_PLAN_PROBE=discover \
SHAREDMIND_EXPECTED_WORKER_VERSION=WORKER_VERSION_UUID \
SHAREDMIND_PROBE_CREDENTIALS_FILE=/private/path/to/staging-secrets.json \
PLAYWRIGHT_BASE_URL=https://sharedmind-staging.alliecatowo.workers.dev \
pnpm --filter @sharedmind/web test:browser tests/exchange-plans.staging.spec.ts --project=desktop
```

Discovery leaves existing exchanges untouched. After the plan routes deploy, repeat with `SHAREDMIND_PLAN_PROBE=prove` and `SHAREDMIND_PLAN_EXCHANGE_ID=VERIFIED_SYNTHETIC_EXCHANGE_UUID` to exercise a dated proposal and confirmation in two real browser sessions. Both accounts must see an empty plan before any plan action. The proof finishes by withdrawing its synthetic plan. That plan remains as the exchange’s terminal record until expiry.
