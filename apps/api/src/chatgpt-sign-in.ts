import { Hono, type Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { createRemoteJWKSet, jwtVerify } from "jose";
import { z } from "zod";
import { getSession, issueSession, verifyRegistrationCheck, type ChatGptSessionIdentity } from "./auth";
import type { Env } from "./env";
import { isDirectoryReviewName } from "./directory-review";

const openAiIssuer = "https://auth.openai.com";
const githubIssuer = "https://github.com";
type ProviderName = "chatgpt" | "github";
const cookieOptions = { path: "/", httpOnly: true, secure: true, sameSite: "Lax" as const };
const lifetimeSeconds = 600;
const randomProof = () => Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");
const proofFormat = /^[A-Za-z0-9_-]{43}$/;
const sha256 = async (value: string) => Buffer.from(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
const hash = async (value: string) => (await sha256(value)).toString("hex");
const accountName = z.string().regex(/^[a-zA-Z0-9_-]{3,32}$/);
type C = Context<{ Bindings: Env; Variables: { userId: string } }>;

function config(env: Env, name: ProviderName) {
  const url = new URL(env.ORIGIN);
  if (url.protocol !== "https:" || url.origin !== env.ORIGIN) return null;
  const redirectUri = url.origin + "/api/auth/" + name + "/callback";
  if (name === "github") {
    if (!env.GITHUB_SIGNIN_CLIENT_ID || !env.GITHUB_SIGNIN_CLIENT_SECRET) return null;
    return { clientId: env.GITHUB_SIGNIN_CLIENT_ID, redirectUri, method: "client_secret_post", scopes: "", secret: env.GITHUB_SIGNIN_CLIENT_SECRET };
  }
  const clientId = env.OPENAI_SIWC_CLIENT_ID;
  const method = env.OPENAI_SIWC_TOKEN_AUTH;
  const secret = env.OPENAI_SIWC_CLIENT_SECRET;
  const scopes = env.OPENAI_SIWC_IDENTITY_SCOPES ?? "openid";
  if (env.OPENAI_SIWC_ENABLED !== "true" || !clientId || !/^[A-Za-z0-9._~-]{1,128}$/.test(clientId)) return null;
  if (method !== "none" && method !== "client_secret_basic" && method !== "client_secret_post") return null;
  if (method !== "none" && !secret?.trim()) return null;
  if (scopes !== "openid" && scopes !== "openid profile email") return null;
  return { clientId, redirectUri, method, scopes, secret: method !== "none" ? secret! : null };
}

const openAiEndpoint = z.string().url().refine(value => {
  const url = new URL(value);
  return url.origin === openAiIssuer && !url.username && !url.password && !url.hash && !url.search;
});
const discovery = z.object({
  issuer: z.literal(openAiIssuer), authorization_endpoint: openAiEndpoint,
  token_endpoint: openAiEndpoint, jwks_uri: openAiEndpoint,
});
type Provider = z.output<typeof discovery> & { keys: ReturnType<typeof createRemoteJWKSet> };
let providerCache: { value: Provider; expires: number } | undefined;
async function provider(): Promise<Provider> {
  if (providerCache && providerCache.expires > Date.now()) return providerCache.value;
  const response = await fetch(openAiIssuer + "/.well-known/openid-configuration", {
    redirect: "error", signal: AbortSignal.timeout(5000), headers: { Accept: "application/json" },
  });
  if (!response.ok) throw new Error("ChatGPT identity discovery failed");
  const data = discovery.parse(await response.json());
  const value = { ...data, keys: createRemoteJWKSet(new URL(data.jwks_uri), { timeoutDuration: 5000 }) };
  providerCache = { value, expires: Date.now() + 300_000 };
  return value;
}

const nextPath = z.string().max(4096).nullable().optional();
const startInput = z.discriminatedUnion("mode", [
  z.strictObject({ mode: z.literal("login"), next: nextPath }),
  z.strictObject({ mode: z.literal("register"), username: accountName, turnstileToken: z.string().max(2048).nullable().optional(), next: nextPath }),
  z.strictObject({ mode: z.literal("link") }),
]);
type Mode = z.output<typeof startInput>["mode"];
type Flow = {
  verifier: string;
  nonce: string;
  mode: Mode;
  username: string | null;
  next_path: string | null;
  session_id: string | null;
};
type Identity = ChatGptSessionIdentity;

function safePath(path: string | null | undefined) {
  if (!path || !path.startsWith("/") || path.startsWith("//") || /[\\\u0000-\u001f\u007f]/.test(path)) return null;
  return path;
}

function passkeySessionCondition(user: `?${number}`, session: `?${number}`) {
  return `s.user_id=${user} AND s.id=${session} AND s.expires_at>unixepoch() AND s.created_at>=unixepoch()-300
    AND NOT EXISTS(SELECT 1 FROM auth_chatgpt_session WHERE session_id=s.id)
    AND EXISTS(SELECT 1 FROM auth_passkey WHERE user_id=s.user_id)`;
}

async function activePasskeySession(c: C, session: NonNullable<Awaited<ReturnType<typeof getSession>>>) {
  return !!await c.env.DB.prepare(`SELECT 1 FROM auth_session s WHERE ${passkeySessionCondition("?1", "?2")}`)
    .bind(session.id, session.sessionId).first();
}

function identityAccount(env: Env, identity: Identity) {
  return env.DB.prepare("SELECT user_id FROM auth_chatgpt_identity WHERE issuer=? AND client_id=? AND subject_hash=?")
    .bind(identity.issuer, identity.clientId, identity.subjectHash).first<{ user_id: string }>();
}

async function exchange(name: ProviderName, code: string, flow: Flow, client: NonNullable<ReturnType<typeof config>>): Promise<Identity> {
  const openAi = name === "chatgpt" ? await provider() : null;
  const tokenEndpoint = openAi?.token_endpoint ?? githubIssuer + "/login/oauth/access_token";
  const headers = new Headers({ Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded" });
  const body = new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: client.redirectUri,
    client_id: client.clientId, code_verifier: flow.verifier });
  if (client.method === "client_secret_basic" && client.secret) {
    const formValue = (value: string) => new URLSearchParams({ value }).toString().slice(6);
    const basic = Buffer.from(`${formValue(client.clientId)}:${formValue(client.secret)}`).toString("base64");
    headers.set("Authorization", `Basic ${basic}`);
  }
  if (client.method === "client_secret_post" && client.secret) body.set("client_secret", client.secret);
  const response = await fetch(tokenEndpoint, {
    method: "POST", headers, redirect: "error", signal: AbortSignal.timeout(15_000), body,
  });
  if (!response.ok) throw new Error("Sign-in token exchange failed");
  if (!openAi) {
    const token = z.object({ access_token: z.string().min(1).max(8192), token_type: z.string().toLowerCase().pipe(z.literal("bearer")) }).parse(await response.json());
    const user = await fetch("https://api.github.com/user", { redirect: "error", signal: AbortSignal.timeout(5000), headers: { Accept: "application/vnd.github+json", Authorization: "Bearer " + token.access_token, "User-Agent": "SharedMind-SignIn" } });
    if (!user.ok) throw new Error("GitHub identity unavailable");
    const { id } = z.object({ id: z.number().int().positive().safe() }).parse(await user.json());
    return { issuer: githubIssuer, clientId: client.clientId, subjectHash: await hash(String(id)) };
  }
  const { id_token: token } = z.object({ id_token: z.string().min(1).max(32_768) }).parse(await response.json());
  const { payload } = await jwtVerify(token, openAi.keys, {
    issuer: openAiIssuer, audience: client.clientId, algorithms: ["RS256"], clockTolerance: 5,
    requiredClaims: ["sub", "exp", "iat", "nonce"], maxTokenAge: lifetimeSeconds,
  });
  const aud = typeof payload.aud === "string" ? [payload.aud] : payload.aud;
  if (payload.nonce !== flow.nonce || !payload.sub || payload.sub.length > 512 ||
    (aud?.length !== 1 && payload.azp !== client.clientId) ||
    (payload.azp !== undefined && payload.azp !== client.clientId)) {
    throw new Error("ChatGPT identity claims did not match");
  }
  return { issuer: openAiIssuer, clientId: client.clientId, subjectHash: await hash(payload.sub) };
}

async function createAccount(env: Env, username: string, identity: Identity) {
  if (isDirectoryReviewName(username)) return undefined;
  const userId = crypto.randomUUID();
  const [created] = await env.DB.batch([
    env.DB.prepare(`INSERT INTO auth_user(id,username) SELECT ?1,?2
      WHERE NOT EXISTS(SELECT 1 FROM auth_chatgpt_identity WHERE issuer=?3 AND client_id=?4 AND subject_hash=?5)
      ON CONFLICT(username) DO NOTHING`).bind(userId, username, identity.issuer, identity.clientId, identity.subjectHash),
    env.DB.prepare(`INSERT INTO auth_chatgpt_identity(issuer,client_id,subject_hash,user_id)
      SELECT ?,?,?,? WHERE changes()=1`).bind(identity.issuer, identity.clientId, identity.subjectHash, userId),
  ]);
  return created?.meta.changes ? userId : (await identityAccount(env, identity))?.user_id;
}

function failed(name: ProviderName, c: C, flow: Flow | null, reason: string) {
  const target = flow?.mode === "link" ? "/settings/" : flow?.mode === "register" ? "/register/" : "/login/";
  const params = new URLSearchParams({ [name]: reason });
  if (flow?.next_path) params.set("next", flow.next_path);
  return c.redirect(target + "?" + params, 303);
}

export function createWebsiteSignInRoutes(name: ProviderName = "chatgpt") {
  const issuer = name === "github" ? githubIssuer : openAiIssuer;
  const label = name === "github" ? "GitHub" : "ChatGPT";
  const browserCookie = "__Host-sharedmind-" + name;
  const app = new Hono<{ Bindings: Env; Variables: { userId: string } }>();
  app.get("/status", async c => {
    const client = config(c.env, name);
    if (!client) return c.json({ available: false });
    const session = await getSession(c);
    if (!session) return c.json({ available: true });
    const [identity, key] = await c.env.DB.batch([
      c.env.DB.prepare("SELECT 1 FROM auth_chatgpt_identity WHERE issuer=? AND client_id=? AND user_id=?")
        .bind(issuer, client.clientId, session.id),
      c.env.DB.prepare("SELECT 1 FROM auth_passkey WHERE user_id=? LIMIT 1").bind(session.id),
    ]);
    return c.json({ available: true, linked: !!identity?.results[0], hasPasskey: !!key?.results[0] });
  });

  app.post("/start", async c => {
    const client = config(c.env, name);
    if (!client) return c.json({ error: `${label} sign-in is unavailable.` }, 404);
    const input = startInput.parse(await c.req.json());
    const session = await getSession(c);
    if (input.mode === "link") {
      if (!session || !await activePasskeySession(c, session)) {
        return c.json({ error: `Sign in with your passkey again before linking ${label}.` }, 401);
      }
    } else if (session) {
      return c.json({ error: "Sign out before switching SharedMind accounts." }, 409);
    }
    if (input.mode === "register") await verifyRegistrationCheck(c, input.turnstileToken ?? undefined);

    let authorizationEndpoint: string;
    try {
      authorizationEndpoint = name === "github" ? githubIssuer + "/login/oauth/authorize" : (await provider()).authorization_endpoint;
    } catch {
      return c.json({ error: `${label} sign-in is temporarily unavailable. Try again shortly.` }, 503);
    }
    const [browser, state, verifier, nonce] = Array.from({ length: 4 }, randomProof) as [string, string, string, string];
    const previous = getCookie(c, browserCookie);
    if (previous && proofFormat.test(previous)) {
      await c.env.DB.prepare("DELETE FROM auth_chatgpt_flow WHERE browser_hash=?").bind(await hash(previous)).run();
    }
    await c.env.DB.prepare(`INSERT INTO auth_chatgpt_flow
      (browser_hash,state_hash,issuer,client_id,redirect_uri,verifier,nonce,mode,username,next_path,session_id,expires_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,unixepoch()+?)`)
      .bind(await hash(browser), await hash(state), issuer, client.clientId, client.redirectUri, verifier, nonce, input.mode,
        input.mode === "register" ? input.username : null, input.mode === "link" ? null : safePath(input.next),
        input.mode === "link" ? session?.sessionId ?? null : null, lifetimeSeconds).run();
    const authorization = new URL(authorizationEndpoint);
    authorization.search = new URLSearchParams({
      client_id: client.clientId, redirect_uri: client.redirectUri, response_type: "code",
      ...(name === "chatgpt" ? { scope: client.scopes, nonce } : {}), state, code_challenge: (await sha256(verifier)).toString("base64url"), code_challenge_method: "S256",
    }).toString();
    setCookie(c, browserCookie, browser, { ...cookieOptions, maxAge: lifetimeSeconds });
    return c.json({ authorizationUrl: authorization.href });
  });

  app.get("/callback", async c => {
    // Hono may use GET as a fallback for HEAD. A link preview must never consume a flow.
    if (c.req.method !== "GET") return c.body(null, 405, { Allow: "GET" });
    const client = config(c.env, name);
    if (!client) return c.notFound();
    const url = new URL(c.req.url);
    if (url.origin + url.pathname !== client.redirectUri) return c.notFound();
    const browser = getCookie(c, browserCookie);
    const state = url.searchParams.getAll("state");
    if (!browser || !proofFormat.test(browser) || state.length !== 1 || !proofFormat.test(state[0]!)) return failed(name, c, null, "retry");
    const responseIssuer = url.searchParams.getAll("iss");
    if (responseIssuer.length > 1 || (responseIssuer.length === 1 && responseIssuer[0] !== issuer)) return failed(name, c, null, "retry");
    const errors = url.searchParams.getAll("error");
    const codes = url.searchParams.getAll("code");
    const declined = errors.length === 1 && !!errors[0] && codes.length === 0;
    const code = codes.length === 1 ? codes[0] : undefined;
    if (!declined && (errors.length || !code || code.length > 4096)) return failed(name, c, null, "retry");
    const flow = await c.env.DB.prepare(`DELETE FROM auth_chatgpt_flow
      WHERE browser_hash=? AND state_hash=? AND issuer=? AND client_id=? AND redirect_uri=? AND expires_at>unixepoch()
      RETURNING verifier,nonce,mode,username,next_path,session_id`)
      .bind(await hash(browser), await hash(state[0]!), issuer, client.clientId, client.redirectUri).first<Flow>();
    if (!flow) return failed(name, c, null, "retry");
    deleteCookie(c, browserCookie, cookieOptions);
    if (declined || !code) return failed(name, c, flow, "cancelled");
    const session = await getSession(c);
    if (flow.mode === "link" ? !session || session.sessionId !== flow.session_id : !!session) return failed(name, c, flow, "retry");
    try {
      const identity = await exchange(name, code, flow, client);
      const proof = [identity.issuer, identity.clientId, identity.subjectHash] as const;
      if (flow.mode === "link" && session) {
        const linked = await c.env.DB.prepare(`INSERT INTO auth_chatgpt_identity (issuer,client_id,subject_hash,user_id)
          SELECT ?1,?2,?3,?4 FROM auth_session s WHERE ${passkeySessionCondition("?4", "?5")} ON CONFLICT DO NOTHING`)
          .bind(...proof, session.id, session.sessionId).run();
        if (!linked.meta.changes && (!await activePasskeySession(c, session) || (await identityAccount(c.env, identity))?.user_id !== session.id)) {
          return failed(name, c, flow, "link-conflict");
        }
        return c.redirect("/settings/?" + name + "=linked", 303);
      }
      let userId = (await identityAccount(c.env, identity))?.user_id;
      if (!userId && flow.mode === "register" && flow.username) {
        userId = await createAccount(c.env, flow.username, identity);
        if (!userId) return failed(name, c, flow, "username-unavailable");
      }
      if (!userId) return failed(name, c, flow, "no-account");
      const profile = await c.env.DB.prepare("SELECT 1 FROM agents WHERE user_id=?").bind(userId).first();
      await issueSession(c, userId, identity);
      const next = safePath(flow.next_path);
      return c.redirect(profile ? next ?? "/dashboard/" : "/onboarding/" + (next ? "?next=" + encodeURIComponent(next) : ""), 303);
    } catch {
      return failed(name, c, flow, "retry");
    }
  });

  app.post("/unlink", async c => {
    const client = config(c.env, name);
    if (!client) return c.json({ error: `${label} sign-in is unavailable.` }, 404);
    const session = await getSession(c);
    if (!session || !await activePasskeySession(c, session)) return c.json({ error: `Sign in with your passkey again before removing ${label}.` }, 401);
    const guard = `EXISTS (SELECT 1 FROM auth_session s WHERE ${passkeySessionCondition("?3", "?4")})`;
    const bindings = [issuer, client.clientId, session.id, session.sessionId] as const;
    await c.env.DB.batch([
      c.env.DB.prepare(`DELETE FROM auth_session WHERE user_id=?3 AND id IN (
        SELECT session_id FROM auth_chatgpt_session WHERE issuer=?1 AND client_id=?2
      ) AND ${guard}`).bind(...bindings),
      c.env.DB.prepare(`DELETE FROM auth_chatgpt_identity WHERE issuer=?1 AND client_id=?2 AND user_id=?3
        AND ${guard}`).bind(...bindings),
    ]);
    if (!await activePasskeySession(c, session)) return c.json({ error: `Sign in with your passkey again before removing ${label}.` }, 401);
    return c.json({ ok: true });
  });

  return app;
}
