import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { Hono } from "hono";
import { exportJWK, generateKeyPair, SignJWT, type JWTPayload } from "jose";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { authRoutes } from "./auth";
import { createWebsiteSignInRoutes } from "./chatgpt-sign-in";
import type { Env } from "./env";
import { sqliteBinding } from "./sqlite-test-binding";

const issuer = "https://auth.openai.com";
const origin = "https://local.sharedmind.test";
const prefix = "/api/auth/chatgpt";
const callbackUri = origin + prefix + "/callback";
const audience = "synthetic-fixture-client";
const metadata = { issuer, authorization_endpoint: issuer + "/auth-test", token_endpoint: issuer + "/token-test", jwks_uri: issuer + "/key-test" };
const key = await generateKeyPair("RS256");
const wrongKey = await generateKeyPair("RS256");
const jwk = { ...await exportJWK(key.publicKey), alg: "RS256", kid: "synthetic-key", use: "sig" };
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const cookie = (response: Response, name: string) => response.headers.getSetCookie().find(item => item.startsWith(name + "="))?.split(";")[0];
const localCookieName = "__Host-sharedmind";
const flowCookieName = "__Host-sharedmind-chatgpt";
const app = new Hono<{ Bindings: Env; Variables: { userId: string } }>();
app.route("/api/auth", authRoutes(async () => {}, async () => {}));
app.route(prefix, createWebsiteSignInRoutes());
app.route("/api/auth/github", createWebsiteSignInRoutes("github"));
let db: DatabaseSync;
let env: Env;
let expectedNonce: string;
let payload: JWTPayload;
let tokenSigner: CryptoKey;
let tokenRequests: { form: URLSearchParams; authorization: string | null }[];
let onToken: (() => void) | undefined;

function request(path: string, options?: { body?: unknown; cookie?: string; method?: string }) {
  const url = path.startsWith("https://") ? path : origin + path;
  return app.request(url, {
    method: options?.method ?? (options?.body !== undefined ? "POST" : "GET"),
    headers: new Headers({ ...(options?.cookie ? { Cookie: options.cookie } : {}),
      ...(options?.body !== undefined ? { "Content-Type": "application/json", Origin: origin } : {}) }),
    body: options?.body === undefined ? undefined : JSON.stringify(options.body),
  }, env);
}

async function start(body: object, session?: string) {
  const response = await request(prefix + "/start", { body, cookie: session });
  expect(response.status).toBe(200);
  const browser = cookie(response, flowCookieName)!;
  const params = new URL((await response.json() as { authorizationUrl: string }).authorizationUrl);
  expectedNonce = params.searchParams.get("nonce")!;
  expect(params.pathname).toBe("/auth-test");
  expect(params.searchParams.get("redirect_uri")).toBe(callbackUri);
  expect(params.searchParams.get("code_challenge_method")).toBe("S256");
  expect(params.searchParams.get("scope")).toBe(env.OPENAI_SIWC_IDENTITY_SCOPES ?? "openid");
  expect(response.headers.get("set-cookie")).toMatch(/HttpOnly; Secure; SameSite=Lax/);
  const cookies = session ? `${browser}; ${session}` : browser;
  const callback = (query?: string, cookieOverride = cookies, method?: string) => request(
    callbackUri + "?state=" + params.searchParams.get("state") + "&code=synthetic-code" + (query ?? ""),
    { cookie: cookieOverride, method },
  );
  return { browser, callback, params };
}

function passkeyUser(id: string, username: string) {
  const raw = randomBytes(32).toString("base64url");
  db.prepare("INSERT INTO auth_user (id,username) VALUES (?,?)").run(id, username);
  db.prepare("INSERT INTO auth_passkey (id,user_id,public_key,counter) VALUES (?,?,?,0)").run("key-" + id, id, "fixture-public-key");
  db.prepare("INSERT INTO auth_session (id,user_id,token_hash,expires_at) VALUES (?,?,?,unixepoch()+3000)").run("sess-" + id, id, hash(raw));
  return `${localCookieName}=${raw}`;
}

async function currentUser(session?: string) {
  const response = await request("/api/auth/session", { cookie: session });
  return (await response.json() as { user: { id: string; username: string } | null }).user;
}

beforeEach(() => {
  db = new DatabaseSync(":memory:");
  for (const migration of ["0001_auth.sql", "0002_broker.sql", "0013_chatgpt_sign_in.sql", "0028_passkey_enrollment.sql"]) {
    db.exec(readFileSync(new URL(`../migrations/${migration}`, import.meta.url), "utf8"));
  }
  env = { ORIGIN: origin, ENVIRONMENT: "development", DB: sqliteBinding(db), OPENAI_SIWC_ENABLED: "true",
    OPENAI_SIWC_CLIENT_ID: audience, OPENAI_SIWC_TOKEN_AUTH: "none" } as Env;
  expectedNonce = "";
  payload = { sub: "fixture-provider-id", aud: [audience], iss: issuer, sid: "synthetic-session",
    name: "Fictional Owner", email: "owner@example.invalid", email_verified: true };
  tokenSigner = key.privateKey;
  tokenRequests = [];
  onToken = undefined;
  vi.stubGlobal("fetch", vi.fn(async (target: string | URL, options: RequestInit) => {
    switch (String(target)) {
      case issuer + "/.well-known/openid-configuration": return Response.json(metadata);
      case metadata.jwks_uri: return Response.json({ keys: [jwk] });
      case metadata.token_endpoint: {
        tokenRequests.push({ form: new URLSearchParams(options.body as URLSearchParams), authorization: new Headers(options.headers).get("Authorization") });
        onToken?.();
        const idToken = await new SignJWT({ nonce: expectedNonce, ...payload })
          .setProtectedHeader({ alg: "RS256", kid: jwk.kid }).setIssuedAt()
          .setExpirationTime(payload.exp ?? "10m").sign(tokenSigner);
        return Response.json({ id_token: idToken, access_token: "fixture-unused-token", refresh_token: "fixture-unused-refresh" });
      }
      default: throw new Error("Unexpected network call in synthetic test");
    }
  }));
});

afterEach(() => {
  vi.unstubAllGlobals();
  db.close();
});

describe("optional ChatGPT website sign-in", () => {
  test("is off without an explicit flag or a complete OAuth client", async () => {
    for (const settings of [{ OPENAI_SIWC_ENABLED: undefined }, { OPENAI_SIWC_CLIENT_ID: undefined },
      { OPENAI_SIWC_TOKEN_AUTH: "client_secret_basic" }, { ORIGIN: "http://localhost" },
      { OPENAI_SIWC_IDENTITY_SCOPES: "openid offline_access" }]) {
      const before = env;
      env = { ...env, ...settings };
      expect(await (await request(prefix + "/status")).json()).toEqual({ available: false });
      expect((await request(prefix + "/start", { body: { mode: "login" } })).status).toBe(404);
      env = before;
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  test("registers a separate owner, signs in by the stable identity again, and deletes mapping with the local account", async () => {
    passkeyUser("old", "OldOwner");
    const next = "/invite/?code=fictional";
    const registration = await start({ mode: "register", username: "FreshOwner", next });
    const result = await registration.callback();
    const signedIn = cookie(result, localCookieName);
    expect(result.headers.get("location")).toBe("/onboarding/?next=" + encodeURIComponent(next));
    const owner = await currentUser(signedIn);
    expect(owner?.username).toBe("FreshOwner");
    expect(owner?.id).not.toBe("old");
    const exchanged = tokenRequests[0]!;
    expect(exchanged.form.get("redirect_uri")).toBe(callbackUri);
    expect(exchanged.form.get("code")).toBe("synthetic-code");
    expect(exchanged.form.get("code_verifier")).toHaveLength(43);
    expect(createHash("sha256").update(exchanged.form.get("code_verifier")!).digest("base64url")).toBe(registration.params.searchParams.get("code_challenge"));
    expect(exchanged.authorization).toBeNull();
    expect(db.prepare("SELECT subject_hash, user_id FROM auth_chatgpt_identity").get()).toEqual({ subject_hash: hash(String(payload.sub)), user_id: owner?.id });
    expect(db.prepare("SELECT issuer,client_id,subject_hash FROM auth_chatgpt_session").get())
      .toEqual({ issuer, client_id: audience, subject_hash: hash(String(payload.sub)) });
    expect((await registration.callback()).headers.get("location")).toContain("chatgpt=retry");
    expect(tokenRequests).toHaveLength(1);
    payload.email = "changed@example.invalid";
    payload.email_verified = false;
    const login = await start({ mode: "login", next: "//foreign.example/" });
    const returned = await login.callback();
    expect(returned.headers.get("location")).toBe("/onboarding/");
    expect(await currentUser(cookie(returned, localCookieName))).toEqual(owner);
    const deletion = await request("/api/auth/delete", { cookie: signedIn, body: { confirmation: "FreshOwner" } });
    expect(deletion.status).toBe(200);
    expect(db.prepare("SELECT * FROM auth_chatgpt_identity").all()).toEqual([]);
    expect(db.prepare("SELECT * FROM auth_chatgpt_session").all()).toEqual([]);
    expect(db.prepare("SELECT id FROM auth_user").all()).toEqual([{ id: "old" }]);
  });

  test("requires explicit signup and never matches an existing passkey account by username or verified email", async () => {
    passkeyUser("old", "Owner");
    const login = await start({ mode: "login" });
    expect((await login.callback()).headers.get("location")).toBe("/login/?chatgpt=no-account");
    const registration = await start({ mode: "register", username: "owner" });
    const result = await registration.callback();
    expect(result.headers.get("location")).toBe("/register/?chatgpt=username-unavailable");
    expect(cookie(result, localCookieName)).toBeUndefined();
    expect(db.prepare("SELECT id FROM auth_user").all()).toEqual([{ id: "old" }]);
    expect(db.prepare("SELECT * FROM auth_chatgpt_identity").all()).toEqual([]);
  });

  test("malformed and unrelated callbacks cannot consume the still-usable browser flow", async () => {
    const flow = await start({ mode: "register", username: "FreshOwner" });
    const wrongState = randomBytes(32).toString("base64url");
    const validState = flow.params.searchParams.get("state");
    const badCallbacks = await Promise.all([
      flow.callback(undefined, ""),
      flow.callback("&state=duplicate"),
      flow.callback("&code=duplicate"),
      flow.callback("&iss=https://foreign.example"),
      request(callbackUri + "?state=" + wrongState + "&code=synthetic-code", { cookie: flow.browser }),
      request(callbackUri + "?state=" + validState, { cookie: flow.browser }),
    ]);
    for (const response of badCallbacks) {
      expect(response.headers.get("location")).toBe("/login/?chatgpt=retry");
      expect(cookie(response, flowCookieName)).toBeUndefined();
    }
    expect((await flow.callback(undefined, flow.browser, "HEAD")).status).toBe(405);
    expect(tokenRequests).toHaveLength(0);
    const attempts = await Promise.all([flow.callback(), flow.callback()]);
    expect(attempts.map(response => response.headers.get("location")).sort()).toEqual(["/login/?chatgpt=retry", "/onboarding/"]);
    expect(tokenRequests).toHaveLength(1);
  });

  test("consumes a valid denial, rejects expired state, and never exposes upstream error text", async () => {
    const flow = await start({ mode: "login" });
    const denied = await request(callbackUri + "?state=" + flow.params.searchParams.get("state") + "&error=access_denied&error_description=raw-provider-details", { cookie: flow.browser });
    expect(denied.headers.get("location")).toBe("/login/?chatgpt=cancelled");
    expect((await flow.callback()).headers.get("location")).toBe("/login/?chatgpt=retry");
    const expired = await start({ mode: "register", username: "FreshOwner" });
    db.exec("UPDATE auth_chatgpt_flow SET expires_at=unixepoch()-1");
    expect((await expired.callback()).headers.get("location")).toContain("chatgpt=retry");
    expect(tokenRequests).toHaveLength(0);
  });

  test.each(["issuer", "audience", "expiration", "nonce", "signature"])("rejects a synthetic ID token with incorrect %s", async field => {
    const registration = await start({ mode: "register", username: "FreshOwner" });
    if (field === "issuer") payload.iss = "https://some-other-issuer.example";
    if (field === "audience") payload.aud = "another-client";
    if (field === "expiration") payload.exp = Math.floor(Date.now() / 1000) - 120;
    if (field === "nonce") payload.nonce = "other-flow";
    if (field === "signature") tokenSigner = wrongKey.privateKey;
    const result = await registration.callback();
    expect(result.headers.get("location")).toBe("/register/?chatgpt=retry");
    expect(cookie(result, localCookieName)).toBeUndefined();
    expect(db.prepare("SELECT * FROM auth_user").all()).toEqual([]);
  });

  test("supports the configured confidential token method without sending a secret in the browser URL", async () => {
    env.OPENAI_SIWC_TOKEN_AUTH = "client_secret_basic";
    env.OPENAI_SIWC_CLIENT_SECRET = "fixture+secret: with spaces";
    env.OPENAI_SIWC_IDENTITY_SCOPES = "openid profile email";
    const login = await start({ mode: "login" });
    expect(login.params.searchParams.has("client_secret")).toBe(false);
    await login.callback();
    expect(tokenRequests[0]?.authorization).toBe("Basic " + btoa(audience + ":fixture%2Bsecret%3A+with+spaces"));
    expect(tokenRequests[0]?.form.has("client_secret")).toBe(false);
  });

  test("links only with the exact fresh passkey session, blocks cross-owner linking, and unlinks only OpenAI-issued local sessions", async () => {
    const old = passkeyUser("old", "ExistingOwner");
    const another = passkeyUser("another", "OtherOwner");
    const pending = await start({ mode: "link" }, old);
    expect((await pending.callback(undefined, `${pending.browser}; ${another}`)).headers.get("location")).toBe("/settings/?chatgpt=retry");
    expect(tokenRequests).toHaveLength(0);
    const link = await start({ mode: "link" }, old);
    expect((await link.callback()).headers.get("location")).toBe("/settings/?chatgpt=linked");
    const conflict = await start({ mode: "link" }, another);
    expect((await conflict.callback()).headers.get("location")).toBe("/settings/?chatgpt=link-conflict");
    const signedIn = cookie(await (await start({ mode: "login" })).callback(), localCookieName);
    expect(await currentUser(signedIn)).toEqual({ id: "old", username: "ExistingOwner" });
    expect((await request(prefix + "/unlink", { cookie: signedIn, body: {} })).status).toBe(401);
    expect((await request(prefix + "/unlink", { cookie: old, body: {} })).status).toBe(200);
    expect(await currentUser(signedIn)).toBeNull();
    expect(await currentUser(old)).toEqual({ id: "old", username: "ExistingOwner" });
    expect(await currentUser(another)).toEqual({ id: "another", username: "OtherOwner" });
    expect(db.prepare("SELECT * FROM auth_chatgpt_identity").all()).toEqual([]);
  });

  test("rechecks passkey authorization when a session ends during the provider exchange", async () => {
    const old = passkeyUser("old", "ExistingOwner");
    const link = await start({ mode: "link" }, old);
    onToken = () => db.exec("DELETE FROM auth_session WHERE id='sess-old'");
    expect((await link.callback()).headers.get("location")).toBe("/settings/?chatgpt=link-conflict");
    expect(db.prepare("SELECT * FROM auth_chatgpt_identity").all()).toEqual([]);
  });
});

describe("GitHub website sign-in", () => {
  const route = "/api/auth/github";
  async function begin(body: object, session?: string) {
    const response = await request(route + "/start", { body, cookie: session });
    expect(response.status).toBe(200);
    const { authorizationUrl } = await response.json() as { authorizationUrl: string };
    const url = new URL(authorizationUrl);
    expect(url.origin + url.pathname).toBe("https://github.com/login/oauth/authorize");
    expect(url.searchParams.has("scope")).toBe(false);
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    const browser = cookie(response, "__Host-sharedmind-github")!;
    return {
      challenge: url.searchParams.get("code_challenge"),
      callback: (override?: string) => request(route + "/callback?code=test-code&state=" + url.searchParams.get("state"),
        { cookie: override ?? [browser, session].filter(Boolean).join("; ") }),
    };
  }

  test("registers and logs in by stable GitHub ID, binds PKCE to this browser, and scopes identity unlinking", async () => {
    expect(await (await request(route + "/status")).json()).toEqual({ available: false });
    env.GITHUB_SIGNIN_CLIENT_ID = "fixture-public-id";
    env.GITHUB_SIGNIN_CLIENT_SECRET = "fixture-secret";
    let loginName = "original-name";
    let challenge: string | null = null;
    vi.stubGlobal("fetch", vi.fn(async (target: string, options: RequestInit) => {
      if (target === "https://github.com/login/oauth/access_token") {
        const fields = new URLSearchParams(options.body as URLSearchParams);
        expect(fields.get("client_secret")).toBe("fixture-secret");
        expect(fields.get("redirect_uri")).toBe(origin + route + "/callback");
        expect(createHash("sha256").update(fields.get("code_verifier")!).digest("base64url")).toBe(challenge);
        return Response.json({ access_token: "temporary", token_type: "bearer" });
      }
      expect(target).toBe("https://api.github.com/user");
      expect(new Headers(options.headers).get("authorization")).toBe("Bearer temporary");
      return Response.json({ id: 1234, login: loginName, email: "example@example.invalid" });
    }));
    const register = await begin({ mode: "register", username: "Independent" });
    challenge = register.challenge;
    expect((await register.callback("wrong=cookie")).headers.get("location")).toContain("github=retry");
    const first = await register.callback();
    const owner = await currentUser(cookie(first, localCookieName));
    expect(owner?.username).toBe("Independent");
    expect((await register.callback()).headers.get("location")).toContain("github=retry");
    loginName = "renamed";
    const login = await begin({ mode: "login" });
    challenge = login.challenge;
    const githubSession = cookie(await login.callback(), localCookieName);
    expect(await currentUser(githubSession)).toEqual(owner);
    expect(await (await request("/api/auth/passkeys", { cookie: githubSession })).json()).toEqual({ count: 0, canEnroll: true });
    expect(db.prepare("SELECT issuer,subject_hash FROM auth_chatgpt_identity").get()).toEqual({ issuer: "https://github.com", subject_hash: hash("1234") });

    const session = passkeyUser("other", "OtherOwner");
    const link = await begin({ mode: "link" }, session);
    challenge = link.challenge;
    expect((await link.callback()).headers.get("location")).toContain("github=link-conflict");
    db.prepare("INSERT INTO auth_chatgpt_identity VALUES (?,?,?,?)").run(issuer, audience, hash("other"), "other");
    expect((await request(route + "/unlink", { cookie: session, body: {} })).status).toBe(200);
    expect(db.prepare("SELECT COUNT(*) AS n FROM auth_chatgpt_identity").get()).toEqual({ n: 2 });
  });
});
