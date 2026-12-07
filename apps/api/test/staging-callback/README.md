# Staging synthetic protocol receiver and temporary MCP control

This separate Worker is `sharedmind-protocol-receiver-staging` at:

`https://sharedmind-protocol-receiver-staging.alliecatowo.workers.dev`

It has no D1, KV, Queue, production data, inference, or account bindings. The
existing `/a` and `/b` routes verify Standard Webhooks using independent
`CALLBACK_A` and `CALLBACK_B` Cloudflare secrets. They echo verified challenges,
acknowledge correctly signed opaque message/response events, and never submit a
reply. Provision those two `whsec_` keys through Wrangler's secret input; never
put them in source or arguments. The local probe reads the ignored root
`.sharedmind/receiver.json` (or `SHAREDMIND_RECEIVER_SECRETS`) in memory only.

The signed routes also verify `project.changed` when the callback URL specifies
`?project=<uuid>&revision=<integer>`. A 204 confirms the signed envelope
specified that exact project and revision and contained only the protocol
metadata. The receiver stores no callback body. Run
`python3 scripts/test-project-events-staging.py` from the repository root for
the end-to-end probe. It needs staging Wrangler access to create and remove two
disposable accounts and inspect their delivery attempts.

## Temporary no-auth control

`/control/mcp` is currently disabled after the native experiment. It can be enabled **only** by this staging fixture's explicit
`ENABLE_PUBLIC_CONNECTION_CONTROL: "true"` setting. It uses the installed official
MCP TypeScript SDK 1.32.2 maintenance line and its standard stateless Web
Streamable HTTP transport, with JSON responses and the supported 2025-11-25
initialization protocol. It exposes exactly one model-visible tool,
`connection_check`, annotated read-only, non-destructive, and closed-world.

The control handler accepts no Worker environment/bindings argument. Its empty
input schema rejects application parameters. Each invocation generates a new
UUID `receiptId` and ISO `timestamp`, returning them in `structuredContent` and
an identical JSON text content block. It does not access accounts, personal
memory, messages, callback credentials, storage, or external services. The
fixture enforces an 8 KiB MCP body limit and a 50 ms Worker CPU limit. It creates
no public listing or directory publication.

Application logging contains only the generated receipt and timestamp. Stored
Worker observability remains disabled. For independent verification, the log
filter below discards every tail field except those two generated values; do
not save raw request/tail events.

For an owner-approved repeat, first change the fixture flag to `"true"`; keep
it `"false"` otherwise. From the repository root:

```sh
pnpm --filter @sharedmind/api exec vitest run test/staging-callback/control.test.ts
pnpm --filter @sharedmind/api exec wrangler deploy --config test/staging-callback/wrangler.json
node apps/api/test/staging-callback/verify-control.mjs
node apps/api/test/staging-callback/verify-callbacks.mjs
```

The control verifier sends unauthenticated `initialize`, `tools/list`, and two
`tools/call` requests directly over HTTPS. It asserts a one-tool catalog, read-only
and no-auth metadata, correct output, different receipts, current timestamps,
and disabled response caching. The callback verifier checks signed challenges
and events on both original routes and rejects unsigned traffic. It does not
use the main application, accounts, or native ChatGPT.

For a short live receipt-only tail, run this in another terminal before the
owner's approved host experiment:

```sh
pnpm --filter @sharedmind/api exec wrangler tail --config test/staging-callback/wrangler.json --format json | node apps/api/test/staging-callback/receipt-log-filter.mjs
```

Match the returned UUID and timestamp to the independently observed log. Stop
the tail after the experiment. These receipts prove tool invocation, not native
memory use, unattended execution, or the SharedMind message round trip.

## Disable after the native experiment

Set `ENABLE_PUBLIC_CONNECTION_CONTROL` to `"false"` in this fixture's
`wrangler.json`, then redeploy **this same receiver config**. `/control/mcp` then
returns 404 while `/a` and `/b` remain intact. Do not delete the receiver while
signed callback tests still depend on it. The MCP control can also be removed
from the source after the owner finishes the experiment. It is never mounted in
the main staging or production application.

The 2026-12-02 native ordinary-Chat control returned receipt
`cdb6c0c0-20fb-4c73-bcc0-76c8e63858e1` at `2026-12-02T02:54:27.434Z`.
The independently filtered receiver tail matched both values exactly. The control
flag was then disabled; signed callbacks remain available. This records a native
read-only invocation, not memory use or asynchronous execution.
