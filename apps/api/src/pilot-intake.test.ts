import { beforeEach, afterEach, expect, test } from "vitest";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { sqliteBinding } from "./sqlite-test-binding";
import { recordPilotInquiry } from "./pilot-intake";
import { decrypt } from "./broker/crypto";

let db: DatabaseSync;
let env: Parameters<typeof recordPilotInquiry>[0];
const question = () => ({
  kind: "studio-pilot", email: "studio@example.invalid", workflow: "studio-contractor",
  contactConsent: true, idempotencyKey: randomUUID(),
});
beforeEach(() => {
  db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE auth_user(id TEXT PRIMARY KEY)");
  db.exec(readFileSync(new URL("../migrations/0004_support.sql", import.meta.url), "utf8"));
  env = { DB: sqliteBinding(db), CONTENT_KEY: randomBytes(32).toString("base64") };
});
afterEach(() => db.close());

test("concurrent retries store one encrypted, account-independent inquiry and keep the original consent", async () => {
  const body = question();
  const [one, two] = await Promise.all([recordPilotInquiry(env, body), recordPilotInquiry(env, body)]);
  expect(one.reference).toEqual(two.reference);
  expect(Number(one.created) + Number(two.created)).toEqual(1);
  expect(one.reference).toMatch(/^pilot-[\w-]{43}$/);
  await expect(recordPilotInquiry(env, { ...body, email: "changed@example.invalid" }))
    .rejects.toMatchObject({ status: 409 });
  const rows = db.prepare("SELECT * FROM support_ticket").all();
  expect(rows).toHaveLength(1);
  expect(rows[0].user_id).toBe(null);
  const serialized = JSON.stringify(rows[0]);
  for (const privateValue of [body.email, body.workflow, body.idempotencyKey]) {
    expect(serialized).not.toContain(privateValue);
  }
  const payload = String(rows[0].payload);
  expect(JSON.parse(await decrypt(env.CONTENT_KEY, "support:" + one.reference, payload)))
    .toEqual({ email: body.email, workflow: body.workflow, contactConsent: true, consentVersion: 1 });
});

test("contact consent, an email, a known workflow and an opaque request key are required", async () => {
  for (const change of [{ email: "missing-at" }, { email: "" }, { workflow: "client project details" },
    { contactConsent: false }, { contactConsent: undefined }, { idempotencyKey: "reused" },
    { clientNotes: "unneeded" }]) {
    await expect(recordPilotInquiry(env, { ...question(), ...change })).rejects.toThrow();
  }
  expect(db.prepare("SELECT COUNT(*) AS n FROM support_ticket").get()?.n).toBe(0);
});
