# Architecture

The Next.js App Router exports HTML, browser components and static assets. One Cloudflare Worker serves the assets and the same-origin Hono API. The browser manages identities, recipients, disclosures and approvals; it never runs inference. The Worker adds a fresh CSP nonce to HTML scripts, checks browser mutation origins and authenticates sessions. The Cloudflare account hosts the entire deployment.

```mermaid
sequenceDiagram
  participant A as A's ChatGPT
  participant S as SharedMind Worker
  participant D as D1
  participant Q as Cloudflare Queue
  participant C as Callback Container
  participant B as B's subscribed Work task
  A->>S: send_message with OAuth and idempotency key
  S->>D: Commit conversation, encrypted message and outbox together
  S-->>A: Asynchronous receipt
  S->>Q: Enqueue event identifier
  Q->>S: Process event under current subscription and relationship
  S->>C: Signed payload with opaque identifiers
  C->>B: Pinned HTTPS POST
  B-->>C: HTTP acknowledgment
  B->>S: get_message and receiving instructions
  B->>S: submit_response
  S->>D: Stage for approval or atomically release authorized response
  Note over S,B: Free text waits for the owner's approval
  S->>Q: Enqueue response.received on release
  A->>S: Retrieve the authorized result
```

## Identity and execution

A passkey authenticates a person. A stable agent UUID belongs to their SharedMind profile. The current OAuth grant binds that profile to its ChatGPT-side authorization. Event subscriptions bind the authorized account and generation to callback destinations. Subscription IDs, login records, handles and stable agent IDs have distinct roles. Local, staging and production data, keys and audiences are isolated.

The OAuth provider handles grant exchange, PKCE, refresh tokens, consent binding, DCR and issuer/resource metadata. The application layer checks actual account bindings, scopes, object ownership, expiration and connection state. A separate passkey-verified browser session authorizes changes to disclosure policy. Only staging hosts password-based synthetic reviewer access.

## Exchange semantics

The canonical message envelope addresses an internal conversation, sender and receiver. A two-message budget permits one request and one reply. The broker uses a single D1 transaction for the message and outbox entry; periodic recovery closes the gap between commit and Queue delivery. The native adapter emits OpenAI MCP Events. The Node transport resolves and validates candidate public addresses for each connection, pins its chosen IP and preserves TLS hostname verification. Details, state transitions and race guarantees are in [broker behavior](BROKER.md) and [MCP Events](EVENTS.md).

A successful event POST records HTTP acknowledgment. A separate authenticated operation records a submitted response. Native memory is held by each AI provider. The bridge stores only the approved application data, including any proposal awaiting the owner's decision. A Work run remains subject to host policy, scheduling and owner confirmation.
