import { recordPilotInquiry } from "./pilot-intake";
import { projectMcp } from './project-readers';
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import type { Env } from "./env";
import { getSession, authRoutes } from "./auth";
import { createWebsiteSignInRoutes } from "./chatgpt-sign-in";
import {
  authorize,
  authorization,
  revokeGrants,
  serveTokenEndpoint,
  tokenEndpointPath,
} from "./oauth";
import { resourceServer } from "./mcp";
import { expireTokenLedger } from "./token-ledger";
import { expireGrantState } from "./oauth-grant-store";
import { reviewerRoutes } from "./reviewer";
import {
  createBrokerRoutes,
  deleteBrokerAccount,
  maintainBroker,
} from "./broker";
import { expireMemories } from "./broker/memories";
import { createLocalReplyRoutes } from "./broker/local-reply";
import { expireLocalReplyGrants } from "./broker/local-reply-grants";
import { expireMemoryReadReceipts } from "./broker/memory-access";
import { expireOutgoingDrafts } from "./broker/outgoing-messages";
import { encrypt } from "./broker/crypto";
import {
  consumeEventQueue,
  recoverEvents,
  disconnectEvents,
  getEventDiagnostics,
} from "./events/delivery";
export { SearchEmbeddingContainer } from "./broker/embedding-container";
export { WebhookTransportContainer } from "./events/container";

const app = new Hono<{ Bindings: Env; Variables: { userId: string; sessionId?: string } }>();
app.onError((err, c) => {
  if (err instanceof HTTPException)
    return c.json({ error: err.message }, err.status);
  if (err instanceof z.ZodError || err instanceof SyntaxError)
    return c.json({ error: "Check the submitted fields and try again." }, 400);
  // Never log request bodies, credentials, raw SQL errors or signed callback URLs.
  console.error("sharedmind.request_failed", { method: c.req.method });
  return c.json({ error: "SharedMind could not complete this request." }, 500);
});
app.use("*", async (c, next) => {
  if (new URL(c.req.url).origin !== c.env.ORIGIN)
    return c.text("Unrecognized host.", 421);
  await next();
  if (c.env.CF_VERSION_METADATA?.id)
    c.header("X-SharedMind-Version", c.env.CF_VERSION_METADATA.id);
  c.header("X-Content-Type-Options", "nosniff");
  const consentPage = c.req.path === "/authorize";
  const loginForm =
    consentPage ||
    c.req.path === "/local-reply" ||
    c.req.path === "/reviewer" ||
    c.req.path === "/reviewer/";
  c.header("Referrer-Policy", loginForm ? "same-origin" : "no-referrer");
  c.header("X-Frame-Options", "DENY");
  c.header("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  if (c.env.ENVIRONMENT !== "development")
    c.header("Strict-Transport-Security", "max-age=31536000");
  if (c.env.ENVIRONMENT !== "production")
    c.header("X-Robots-Tag", "noindex, nofollow");
  if (!c.req.path.startsWith("/_next/")) c.header("Cache-Control", "no-store");
  if (c.res.headers.get("content-type")?.includes("text/html")) {
    const nonce = crypto.randomUUID().replaceAll("-", "");
    c.res = new HTMLRewriter()
      .on("script", {
        element(el) {
          el.setAttribute("nonce", nonce);
        },
      })
      .transform(c.res);
    c.header(
      "Content-Security-Policy",
      `default-src 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; form-action 'self'${consentPage ? " https://chatgpt.com" : ""}; script-src 'self' 'nonce-${nonce}' https://challenges.cloudflare.com; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self' https://challenges.cloudflare.com; frame-src https://challenges.cloudflare.com`,
    );
  }
});
app.use(
  "*",
  bodyLimit({
    maxSize: 65536,
    onError: (c) => c.json({ error: "Request is too large." }, 413),
  }),
);
app.use("*", async (c, next) => {
  const path = c.req.path;
  if (
    c.req.method === "POST" &&
    (path.startsWith("/api/auth") ||
      path.startsWith("/local-reply") ||
      [
        "/api/support",
        "/oauth/register",
        "/reviewer/",
        "/reviewer",
        tokenEndpointPath,
        "/authorize",
      ].includes(path)) &&
    c.env.AUTH_LIMITER
  ) {
    const ip = c.req.header("CF-Connecting-IP") ?? "local";
    if (!(await c.env.AUTH_LIMITER.limit({ key: path + "|" + ip })).success)
      return c.json(
        { error: "Too many requests. Try again in a minute." },
        429,
      );
  }
  if (path.startsWith("/api/") && !["GET", "HEAD"].includes(c.req.method)) {
    if (c.req.header("Origin") !== c.env.ORIGIN)
      return c.json({ error: "Open SharedMind to perform this action." }, 403);
    if (
      c.req.method !== "DELETE" &&
      !c.req
        .header("Content-Type")
        ?.toLowerCase()
        .startsWith("application/json")
    )
      return c.json({ error: "JSON content required." }, 415);
  }
  await next();
});
app.get("/health", (c) =>
  c.json({
    service: "SharedMind",
    environment: c.env.ENVIRONMENT,
    status: "ok",
  }),
);
app.get("/.well-known/openai-apps-challenge", (c) =>
  c.env.OPENAI_DOMAIN_CHALLENGE
    ? c.text(c.env.OPENAI_DOMAIN_CHALLENGE)
    : c.notFound(),
);
app.on(["GET", "POST"], "/authorize", authorize);
app.all(tokenEndpointPath, (c) =>
  serveTokenEndpoint(c.req.raw, c.env, c.executionCtx as ExecutionContext),
);
app.all("/oauth/*", (c) =>
  authorization(c.env).fetch(
    c.req.raw,
    c.env,
    c.executionCtx as ExecutionContext,
  ),
);
app.get("/.well-known/oauth-authorization-server", (c) =>
  authorization(c.env).fetch(
    c.req.raw,
    c.env,
    c.executionCtx as ExecutionContext,
  ),
);
app.get("/.well-known/oauth-protected-resource", (c) =>
  c.redirect("/.well-known/oauth-protected-resource/mcp", 307),
);
app.get("/.well-known/oauth-protected-resource/mcp", (c) =>
  resourceServer(c.env).fetch(
    c.req.raw,
    c.env,
    c.executionCtx as ExecutionContext,
  ),
);
app.all("/project-mcp", c => projectMcp(c.req.raw, c.env));
app.all("/mcp", (c) => {
  const origin = c.req.header("Origin");
  if (origin && origin !== c.env.ORIGIN && origin !== "https://chatgpt.com")
    return c.json({ error: "Unsupported origin." }, 403);
  return resourceServer(c.env).fetch(
    c.req.raw,
    c.env,
    c.executionCtx as ExecutionContext,
  );
});
async function disconnect(env: Env, userId: string) {
  const previous = await env.DB.prepare(
    "DELETE FROM oauth_binding WHERE user_id=? RETURNING generation",
  )
    .bind(userId)
    .first<{ generation: string }>();
  await disconnectEvents(env, userId);
  if (previous) await revokeGrants(env, userId, previous.generation);
}
app.route("/reviewer", reviewerRoutes);
app.route("/local-reply", createLocalReplyRoutes());
app.get("/reviewer/", (c) => c.redirect("/reviewer"));
app.route("/api/auth", authRoutes(disconnect, deleteBrokerAccount));
app.route("/api/auth/chatgpt", createWebsiteSignInRoutes());
app.route("/api/auth/github", createWebsiteSignInRoutes("github"));
app.post("/api/support", async (c) => {
  const body = await c.req.json();
  if (body?.kind === "studio-pilot") {
    const result = await recordPilotInquiry(c.env, body);
    return c.json({ reference: result.reference }, result.created ? 201 : 200);
  }
  const input = z
    .object({
      email: z.union([z.email().max(254), z.literal("")]).nullish(),
      message: z.string().trim().min(5).max(3000),
    })
    .parse(body);
  const id = crypto.randomUUID();
  const user = await getSession(c);
  await c.env.DB.prepare(
    "INSERT INTO support_ticket(id,payload,user_id) VALUES(?,?,?)",
  )
    .bind(
      id,
      await encrypt(c.env.CONTENT_KEY, "support:" + id, JSON.stringify(input)),
      user?.id ?? null,
    )
    .run();
  return c.json({ reference: id }, 201);
});
app.use("/api/*", async (c, next) => {
  const session = await getSession(c);
  if (!session) return c.json({ error: "Sign in to SharedMind." }, 401);
  c.set("userId", session.id);
  c.set("sessionId", session.sessionId);
  await next();
});
app.get("/api/event-diagnostics", async (c) =>
  c.env.ENVIRONMENT === "staging"
    ? c.json(await getEventDiagnostics(c.env, c.get("userId")))
    : c.notFound(),
);
app.route("/api", createBrokerRoutes());
app.all("/api/*", (c) => c.json({ error: "Unknown API route." }, 404));
app.all("*", (c) => c.env.ASSETS.fetch(c.req.raw));
export default {
  fetch: app.fetch,
  queue: async (batch: MessageBatch<{ eventId: string }>, env: Env) =>
    consumeEventQueue(batch, env),
  async scheduled(_event: ScheduledController, env: Env) {
    await recoverEvents(env);
    await expireLocalReplyGrants(env);
    await maintainBroker(env);
    await expireOutgoingDrafts(env);
    await expireMemories(env);
    await expireMemoryReadReceipts(env);
    await expireTokenLedger(env.DB);
    await expireGrantState(env.DB);
    await env.DB.batch([
      env.DB.prepare(
        "DELETE FROM auth_challenge WHERE expires_at<=unixepoch()",
      ),
      env.DB.prepare("DELETE FROM project_readers WHERE expires_at<=unixepoch() OR revoked_at IS NOT NULL"),
      env.DB.prepare("DELETE FROM auth_chatgpt_flow WHERE expires_at<=unixepoch()"),
      env.DB.prepare("DELETE FROM auth_session WHERE expires_at<=unixepoch()"),
      env.DB.prepare(
        "DELETE FROM support_ticket WHERE created_at<unixepoch()-2592000",
      ),
    ]);
  },
};
