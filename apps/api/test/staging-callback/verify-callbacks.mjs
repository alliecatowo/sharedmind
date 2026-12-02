/** Verify existing signed routes without touching accounts, broker, or tasks. */
import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";
import { Webhook } from "standardwebhooks";

const origin =
  "https://sharedmind-protocol-receiver-staging.alliecatowo.workers.dev";
const file =
  process.env.SHAREDMIND_RECEIVER_SECRETS ??
  new URL("../../../../.sharedmind/receiver.json", import.meta.url);
const secrets = JSON.parse(await readFile(file, "utf8"));
const results = [];
for (const route of ["a", "b"]) {
  const key = secrets[`CALLBACK_${route.toUpperCase()}`];
  assert.ok(typeof key === "string", "Configured callback key is required");
  async function deliver(event, id) {
    const body = JSON.stringify(event);
    const now = new Date();
    return fetch(`${origin}/${route}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "webhook-id": id,
        "webhook-timestamp": String(Math.floor(now.getTime() / 1000)),
        "webhook-signature": new Webhook(key).sign(id, now, body),
        "x-mcp-subscription-id": "synthetic-receiver-regression",
      },
      body,
    });
  }
  const challenge = crypto.randomUUID();
  const verified = await deliver(
    { type: "verification", challenge },
    `verification_${crypto.randomUUID()}`,
  );
  assert.equal(verified.status, 200);
  assert.equal((await verified.json()).challenge, challenge);
  const id = crypto.randomUUID();
  const acknowledged = await deliver(
    {
      eventId: id,
      name: "message.received",
      data: {
        conversation_id: "synthetic-conversation",
        message_id: "synthetic-message",
      },
    },
    id,
  );
  assert.equal(acknowledged.status, 204);
  const unsigned = await fetch(`${origin}/${route}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
  assert.equal(unsigned.status, 401);
  results.push({
    route,
    verification: verified.status,
    event: acknowledged.status,
    unsigned: unsigned.status,
  });
}
console.log(JSON.stringify({ origin, results }, null, 2));
