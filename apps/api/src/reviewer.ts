import { Hono } from "hono";
import { timingSafeEqual } from "node:crypto";
import { issueSession } from "./auth";
import type { Env } from "./env";

// Synthetic identities are provisioned exclusively in the staging database.
export const reviewerRoutes = new Hono<{
  Bindings: Env;
  Variables: { userId: string };
}>();
reviewerRoutes.use("*", async (c, next) => {
  if (c.env.ENVIRONMENT !== "staging") return c.notFound();
  await next();
});
reviewerRoutes.get("/", (c) =>
  c.html(
    '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>SharedMind reviewer access</title><main><h1>SharedMind staging</h1><p>Use the reviewer password supplied through the review portal.</p><form method="post"><label>Reviewer password <input type="password" name="credential" required autocomplete="current-password"></label> <button>Sign in</button></form></main>',
  ),
);
reviewerRoutes.post("/", async (c) => {
  if (c.req.header("Origin") !== c.env.ORIGIN)
    return c.text("Invalid origin.", 403);
  const value = (await c.req.formData()).get("credential");
  if (typeof value !== "string" || value.length > 128)
    return c.text("Invalid reviewer password.", 401);
  const hash = async (s: string) =>
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)),
    );
  const actual = await hash(value);
  for (const [id, secret] of [
    ["reviewer-alpha", c.env.REVIEW_CREDENTIAL_A],
    ["reviewer-beta", c.env.REVIEW_CREDENTIAL_B],
    ["probe-alpha", c.env.PROBE_CREDENTIAL_A],
    ["probe-beta", c.env.PROBE_CREDENTIAL_B],
  ] as const) {
    if (secret && timingSafeEqual(actual, await hash(secret))) {
      if (
        !(await c.env.DB.prepare("SELECT 1 FROM auth_user WHERE id=?")
          .bind(id)
          .first())
      )
        return c.text("Reviewer account unavailable.", 503);
      await issueSession(c, id);
      return c.redirect("/dashboard/", 303);
    }
  }
  return c.text("Invalid reviewer password.", 401);
});
