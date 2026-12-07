import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { pilotWorkflows } from "../../../shared/studio-pilot";
import { decrypt, encrypt, fingerprint } from "./broker/crypto";
import type { Env } from "./env";

const pilotInquiry = z.strictObject({
  kind: z.literal("studio-pilot"),
  email: z.string().trim().pipe(z.email().max(254)),
  workflow: z.enum(pilotWorkflows),
  contactConsent: z.literal(true),
  idempotencyKey: z.uuid(),
});

export async function recordPilotInquiry(env: Pick<Env, "DB" | "CONTENT_KEY">, body: unknown) {
  const { email, workflow, contactConsent, idempotencyKey } = pilotInquiry.parse(body);
  const reference = "pilot-" + await fingerprint(env.CONTENT_KEY, ["studio-pilot", idempotencyKey]);
  const recordId = "support:" + reference;
  const data = JSON.stringify({ email, workflow, contactConsent, consentVersion: 1 });
  const ciphertext = await encrypt(env.CONTENT_KEY, recordId, data);
  const [insert, existing] = await env.DB.batch<{ payload: string }>([
    env.DB.prepare("INSERT INTO support_ticket(id,payload) VALUES(?,?) ON CONFLICT(id) DO NOTHING")
      .bind(reference, ciphertext),
    env.DB.prepare("SELECT payload FROM support_ticket WHERE id=?").bind(reference),
  ]);
  const created = Boolean(insert.meta.changes);
  if (!created && await decrypt(env.CONTENT_KEY, recordId, existing.results[0].payload) !== data) {
    throw new HTTPException(409, { message: "This inquiry has already been used for different details. Reload to start a new request." });
  }
  return { reference, created };
}
