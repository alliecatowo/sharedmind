import { Hono } from "hono";
import { timingSafeEqual } from "node:crypto";
import { getSession, issueDirectoryReviewSession, issueSession } from "./auth";
import { directoryOAuthReturn, directoryReviewEnabled, directoryReviewSubject,
  provisionDirectoryReviewFixture } from "./directory-review";
import type { Env } from "./env";

// Staging keeps its own reviewer and probe principals. Production uses the gated fixture.
export const reviewerRoutes = new Hono<{
  Bindings: Env;
  Variables: { userId: string };
}>();
reviewerRoutes.use("*", async (c, next) => {
  if (c.env.ENVIRONMENT !== "staging" && !directoryReviewEnabled(c.env)) return c.notFound();
  c.header("Cache-Control", "no-store");
  c.header("X-Robots-Tag", "noindex, nofollow");
  await next();
});
const escape = (value: string) => value.replace(/[<>&"']/g, char => "&#" + char.charCodeAt(0) + ";");

reviewerRoutes.get("/", (c) => {
  if (c.env.ENVIRONMENT === "production") {
    const next = directoryOAuthReturn(c.req.query("next"), c.env.ORIGIN);
    const alternate = next ? "/login/?next=" + encodeURIComponent(next) : "/login/";
    return c.html(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>SharedMind directory demo</title><main><h1>SharedMind directory demo</h1><p>Use the reviewer login supplied in the review portal.</p><form method="post"><p><label>Reviewer login <input name="username" required autocomplete="username"></label></p><p><label>Password <input type="password" name="credential" required autocomplete="current-password"></label></p><input type="hidden" name="next" value="${escape(next ?? "")}"><button>Sign in</button></form><p><a href="${escape(alternate)}">Sign in with a passkey</a></p></main>`);
  }
  return c.html(
    '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>SharedMind reviewer access</title><main><h1>SharedMind staging</h1><p>Use the reviewer password supplied through the review portal.</p><form method="post"><label>Reviewer password <input type="password" name="credential" required autocomplete="current-password"></label> <button>Sign in</button></form></main>',
  );
});
reviewerRoutes.post("/", async (c) => {
  if (c.req.header("Origin") !== c.env.ORIGIN)
    return c.text("Invalid origin.", 403);
  const form = await c.req.formData();
  const value = form.get("credential");
  if (c.env.ENVIRONMENT === "production") {
    const username = form.get("username");
    const userId = typeof username === "string" && typeof value === "string"
      ? directoryReviewSubject(c.env, username, value) : null;
    if (!userId) return c.text("Invalid reviewer login.", 401);
    const current = await getSession(c);
    if (current && current.id !== userId) {
      return c.text("Sign out or use a separate browser profile before switching accounts.", 409);
    }
    await provisionDirectoryReviewFixture(c.env);
    await issueDirectoryReviewSession(c, userId);
    return c.redirect(directoryOAuthReturn(form.get("next"), c.env.ORIGIN) ?? "/dashboard/", 303);
  }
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
      await issueSession(c, id, "staging-review");
      return c.redirect("/dashboard/", 303);
    }
  }
  return c.text("Invalid reviewer password.", 401);
});
