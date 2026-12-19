import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { DatabaseSync } from "node:sqlite";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CallToolResult, Tool } from "@modelcontextprotocol/sdk/types.js";
import type { ClientInfo } from "@cloudflare/workers-oauth-provider";
import type { Env } from "./env";
import { sqliteBinding } from "./sqlite-test-binding";
import { hashOAuthToken } from "./token-ledger";

// The provider's authorization-server logic runs on Node's Web Platform APIs.
// Its unused WorkerEntrypoint superclass is the only runtime-specific import.
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "cloudflare:workers")
      return {
        url: "data:text/javascript,export class WorkerEntrypoint {}",
        shortCircuit: true,
      };
    return next(specifier, context);
  },
});
const {
  authorization,
  authorize,
  bindingExists,
  grantIsLive,
  scopes,
  serveTokenEndpoint,
  validateMcpToken,
} = await import("./oauth");
const { resourceServer } = await import("./mcp");
const { consistentGrantStore } = await import("./oauth-grant-store");
hooks.deregister();

const origin = "http://localhost:8787";
const resource = origin + "/mcp";
const redirectUri = "http://localhost:7777/callback";
const verifier = "test-PKCE-code-verifier-string-at-least-43-characters";
const challenge = createHash("sha256").update(verifier).digest("base64url");
const expiration = () => Math.floor(Date.now() / 1000) + 86_400;

type PreparedAuthorization = {
  code: string;
  client: ClientInfo;
  userId: string;
};
type TokenResponse = {
  access_token: string;
  refresh_token: string;
  expires_in: number;
};

class OAuthKv {
  readonly entries = new Map<string, { value: string; metadata?: unknown }>();
  readonly hidden = new Set<string>();
  retainDeletedValues = false;
  retainFirstGrant = false;
  beforePut?: (key: string) => Promise<void>;

  async get(key: string, options?: { type?: string }) {
    const entry = this.entries.get(key);
    if (!entry || this.hidden.has(key)) return null;
    return options?.type === "json" ? JSON.parse(entry.value) : entry.value;
  }

  async put(key: string, value: string, options?: { metadata?: unknown }) {
    await this.beforePut?.(key);
    if (
      this.retainFirstGrant &&
      key.startsWith("grant:") &&
      this.entries.has(key)
    )
      return;
    this.entries.set(key, { value, metadata: options?.metadata });
  }

  async delete(key: string) {
    if (!this.retainDeletedValues) this.entries.delete(key);
  }

  async list({ prefix = "" } = {}) {
    return {
      keys: [...this.entries]
        .filter(([key]) => key.startsWith(prefix) && !this.hidden.has(key))
        .map(([name, entry]) => ({ name, metadata: entry.metadata })),
      list_complete: true,
    };
  }
}

let db: DatabaseSync;
let kv: OAuthKv;
let env: Env;
let ctx: ExecutionContext;
let cleanup: Promise<unknown>[];

beforeEach(() => {
  db = new DatabaseSync(":memory:");
  for (const migration of [
    "0001_auth.sql",
    "0006_oauth_token_ledger.sql",
    "0007_oauth_grant_state.sql",
  ]) {
    db.exec(
      readFileSync(
        new URL(`../migrations/${migration}`, import.meta.url),
        "utf8",
      ),
    );
  }
  kv = new OAuthKv();
  env = {
    ORIGIN: origin,
    ENVIRONMENT: "development",
    OAUTH_KV: kv,
    CONTENT_KEY: btoa("G".repeat(32)),
    DB: sqliteBinding(db),
  } as unknown as Env;
  cleanup = [];
  ctx = {
    waitUntil: (promise: Promise<unknown>) => {
      cleanup.push(promise);
    },
  } as ExecutionContext;
});

afterEach(async () => {
  await Promise.allSettled(cleanup);
  db.close();
});

async function client(authMethod: "none" | "client_secret_basic" = "none") {
  return authorization(env)
    .getOAuthApi(env)
    .createClient({
      clientName: "Test client",
      redirectUris: [redirectUri],
      tokenEndpointAuthMethod: authMethod,
      grantTypes: ["authorization_code", "refresh_token"],
      responseTypes: ["code"],
    });
}

async function approve(
  userId: string,
  owner: ClientInfo,
  generation = userId + "-generation",
  bindings = env,
  grantedScopes: string[] = scopes,
): Promise<PreparedAuthorization> {
  db.prepare(
    "INSERT OR IGNORE INTO auth_user (id, username) VALUES (?, ?)",
  ).run(userId, userId);
  db.prepare(
    "INSERT OR REPLACE INTO oauth_binding (user_id, generation, expires_at) VALUES (?, ?, ?)",
  ).run(userId, generation, expiration());
  const { redirectTo } = await authorization(env)
    .getOAuthApi(bindings)
    .completeAuthorization({
      userId,
      scope: grantedScopes,
      props: { userId, generation },
      metadata: { generation },
      request: {
        clientId: owner.clientId,
        redirectUri,
        resource,
        responseType: "code",
        scope: grantedScopes,
        state: "",
        codeChallenge: challenge,
        codeChallengeMethod: "S256",
      },
    });
  return {
    code: new URL(redirectTo).searchParams.get("code")!,
    client: owner,
    userId,
  };
}

function post(fields: Record<string, string>, basic?: string) {
  const headers = new Headers(basic ? { Authorization: "Basic " + basic } : {});
  return new Request(origin + "/oauth/token", {
    method: "POST",
    headers,
    body: new URLSearchParams(fields),
  });
}

async function exchange(approved: PreparedAuthorization, legacy = false) {
  const req = post({
    grant_type: "authorization_code",
    client_id: approved.client.clientId,
    code: approved.code,
    redirect_uri: redirectUri,
    code_verifier: verifier,
    resource,
  });
  const result = await (legacy
    ? authorization(env).fetch(req, env, ctx)
    : serveTokenEndpoint(req, env, ctx));
  expect(result.status).toBe(200);
  return result.json<TokenResponse>();
}

function revoke(
  clientId: string,
  token: string,
  hint?: "access_token" | "refresh_token",
) {
  return serveTokenEndpoint(
    post({
      client_id: clientId,
      token,
      ...(hint && { token_type_hint: hint }),
    }),
    env,
    ctx,
  );
}

function rotate(clientId: string, token: string) {
  return serveTokenEndpoint(
    post({
      grant_type: "refresh_token",
      client_id: clientId,
      refresh_token: token,
      resource,
    }),
    env,
    ctx,
  );
}

function gate() {
  let release: () => void = () => undefined;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

describe("OAuth token and grant revocation", () => {
  it.each([true, false])("checks the approving browser session at grant commit (live=%s)", async (live) => {
    const owner = await client();
    await approve("alice", owner);
    const browserSecret = "b".repeat(43);
    const session = crypto.randomUUID();
    db.prepare("INSERT INTO auth_session (id,user_id,token_hash,expires_at) VALUES (?,'alice',?,unixepoch()+600)")
      .run(session, await hashOAuthToken(browserSecret));
    const sessionCookie = "__Host-sharedmind=" + browserSecret;
    const app = new Hono<{ Bindings: Env; Variables: { userId: string } }>();
    app.on(["GET", "POST"], "/authorize", authorize);
    const params = new URLSearchParams({
      client_id: owner.clientId, redirect_uri: redirectUri, resource,
      response_type: "code", scope: scopes.join(" "), state: "synthetic-consent",
      code_challenge: challenge, code_challenge_method: "S256",
    });
    const consent = await app.request(origin + "/authorize?" + params, {
      headers: { Cookie: sessionCookie },
    }, env);
    expect(consent.status).toBe(200);
    const consentText = await consent.text();
    expect(consentText).toContain("private project review points");
    expect(consentText).toContain("up to 30 days");
    expect(consentText).not.toContain("Keep your Work task connected while you are away");
    const handle = consentText.match(/name="handle" value="([^"]+)"/)?.[1];
    expect(handle).toBeTruthy();
    const cookie = [sessionCookie, ...consent.headers.getSetCookie().map(value => value.split(";")[0])].join("; ");
    if (!live) {
      kv.beforePut = async (key) => {
        if (key.startsWith("grant:")) db.prepare("DELETE FROM auth_session WHERE id=?").run(session);
      };
    }
    const decision = await app.request(origin + "/authorize", {
      method: "POST", headers: { Cookie: cookie, Origin: origin },
      body: new URLSearchParams({ handle: handle!, subject: "alice", decision: "approve" }),
    }, env);
    if (live) {
      expect(decision.status).toBe(303);
      const redirect = new URL(decision.headers.get("Location")!);
      expect(redirect.origin).toBe(new URL(redirectUri).origin);
      expect(redirect.searchParams.has("code")).toBe(true);
      expect(await bindingExists(env, "alice", "alice-generation")).toBe(false);
    } else {
      expect(decision.status).toBe(401);
      expect(decision.headers.has("Location")).toBe(false);
      expect(await bindingExists(env, "alice", "alice-generation")).toBe(true);
      expect(db.prepare("SELECT ciphertext FROM oauth_grant_state WHERE user_id='alice'").get())
        .toMatchObject({ ciphertext: null });
    }
  });

  it("uses current grant state even when KV retains its authorization-code snapshot", async () => {
    kv.retainFirstGrant = true;
    const owner = await client();
    const approved = await approve(
      "alice",
      owner,
      "alice-generation",
      consistentGrantStore(env),
    );
    const [userId, grantId] = approved.code.split(":");
    const key = `grant:${userId}:${grantId}`;
    kv.hidden.add(key);
    const issued = await exchange(approved);
    kv.hidden.clear();

    const stale = await kv.get(key, { type: "json" });
    expect(stale.authCodeWrappedKey).toBeTruthy();
    expect(stale.refreshTokenId).toBeUndefined();
    const providerWithoutD1 = await authorization(env).fetch(
      post({
        grant_type: "refresh_token",
        client_id: owner.clientId,
        refresh_token: issued.refresh_token,
        resource,
      }),
      env,
      ctx,
    );
    expect(await providerWithoutD1.json()).toMatchObject({
      error: "invalid_grant",
      error_description: "Invalid refresh token",
    });

    kv.hidden.add(key);
    const refreshed = await rotate(owner.clientId, issued.refresh_token);
    expect(refreshed.status).toBe(200);
    const pair = await refreshed.json<TokenResponse>();
    expect((await rotate(owner.clientId, pair.refresh_token)).status).toBe(200);
    expect(await grantIsLive(env, "alice", "alice-generation")).toBe(true);
    const row = db
      .prepare("SELECT ciphertext FROM oauth_grant_state WHERE id=?")
      .get(key);
    expect(row?.ciphertext).toEqual(expect.stringMatching(/^v1\./));
    expect(row?.ciphertext).not.toContain("refreshTokenId");
  });

  it("refuses an OAuth grant write based on an already replaced state", async () => {
    const owner = await client();
    const approved = await approve(
      "alice",
      owner,
      "alice-generation",
      consistentGrantStore(env),
    );
    const [userId, grantId] = approved.code.split(":");
    const key = `grant:${userId}:${grantId}`;
    const left = consistentGrantStore(env).OAUTH_KV;
    const right = consistentGrantStore(env).OAUTH_KV;
    const before = await left.get(key);
    expect(await right.get(key)).toBe(before);
    expect(before).toBeTruthy();
    await left.put(key, before!);
    await expect(right.put(key, before!)).rejects.toMatchObject({
      code: "temporarily_unavailable",
    });
  });

  it("records only hashed tokens and revokes one access token after authenticated client validation", async () => {
    const owner = await client();
    const otherClient = await client();
    const issued = await exchange(await approve("alice", owner));
    const renewed = await (
      await rotate(owner.clientId, issued.refresh_token)
    ).json<TokenResponse>();
    expect(renewed.access_token).toBeTruthy();

    const rows = db.prepare("SELECT * FROM oauth_token_ledger").all();
    expect(rows).toHaveLength(4);
    expect(
      rows.every(
        (row) =>
          row.user_id === "alice" &&
          row.client_id === owner.clientId &&
          row.generation === "alice-generation",
      ),
    ).toBe(true);
    expect(JSON.stringify(rows)).not.toContain(issued.access_token);
    expect(JSON.stringify(rows)).not.toContain(issued.refresh_token);

    kv.retainDeletedValues = true;
    expect(
      (await revoke(otherClient.clientId, issued.access_token)).status,
    ).toBe(200);
    expect(
      await validateMcpToken(env, resource, issued.access_token),
    ).toBeTruthy();

    // Wrong token type hints are advisory. The provider identifies the token.
    expect(
      (await revoke(owner.clientId, issued.access_token, "refresh_token"))
        .status,
    ).toBe(200);
    expect(
      await authorization(env).validateToken(
        resource,
        issued.access_token,
        env,
      ),
    ).toBeTruthy();
    expect(
      await validateMcpToken(env, resource, issued.access_token),
    ).toBeNull();
    expect(
      await validateMcpToken(env, resource, renewed.access_token),
    ).toBeTruthy();
    expect(await grantIsLive(env, "alice", "alice-generation")).toBe(true);
    expect((await rotate(owner.clientId, renewed.refresh_token)).status).toBe(
      200,
    );
  });

  it("fences refresh revocation when a KV read misses the grant and leaves the other account live", async () => {
    const owner = await client();
    const alpha = await exchange(await approve("alice", owner));
    const beta = await exchange(await approve("bob", owner));
    const [user, grant] = alpha.refresh_token.split(":");
    kv.hidden.add(`grant:${user}:${grant}`);
    kv.retainDeletedValues = true;
    expect((await revoke(owner.clientId, alpha.refresh_token)).status).toBe(
      200,
    );
    kv.hidden.clear();

    expect(
      await authorization(env).validateToken(resource, alpha.access_token, env),
    ).toBeTruthy();
    expect(
      await validateMcpToken(env, resource, alpha.access_token),
    ).toBeNull();
    expect((await rotate(owner.clientId, alpha.refresh_token)).status).toBe(
      400,
    );
    expect(await grantIsLive(env, "alice", "alice-generation")).toBe(false);
    expect(await grantIsLive(env, "bob", "bob-generation")).toBe(true);
    expect(
      await validateMcpToken(env, resource, beta.access_token),
    ).toBeTruthy();
  });

  it("migrates unobserved legacy access and refresh revocations with provider-verified ownership", async () => {
    const owner = await client();
    const issued = await exchange(await approve("alice", owner), true);
    expect(
      db.prepare("SELECT count(*) AS count FROM oauth_token_ledger").get()
        ?.count,
    ).toBe(0);

    kv.retainDeletedValues = true;
    expect((await revoke(owner.clientId, issued.access_token)).status).toBe(
      200,
    );
    expect(
      await validateMcpToken(env, resource, issued.access_token),
    ).toBeNull();
    expect(await bindingExists(env, "alice", "alice-generation")).toBe(true);

    expect((await revoke(owner.clientId, issued.refresh_token)).status).toBe(
      200,
    );
    expect(await bindingExists(env, "alice", "alice-generation")).toBe(false);
    expect(await grantIsLive(env, "alice", "alice-generation")).toBe(false);
  });

  it("does not revoke a replacement generation when an old refresh token is presented", async () => {
    const owner = await client();
    const original = await exchange(await approve("alice", owner));
    kv.retainDeletedValues = true;
    const replacement = await exchange(
      await approve("alice", owner, "replacement-generation"),
    );
    expect((await revoke(owner.clientId, original.refresh_token)).status).toBe(
      200,
    );
    expect(await bindingExists(env, "alice", "replacement-generation")).toBe(
      true,
    );
    expect(
      await validateMcpToken(env, resource, replacement.access_token),
    ).toBeTruthy();
    expect(
      await validateMcpToken(env, resource, original.access_token),
    ).toBeNull();
  });

  it("prevents a concurrent refresh from returning an access token after its generation is revoked", async () => {
    const owner = await client();
    const issued = await exchange(await approve("alice", owner));
    const observed = gate();
    const release = gate();
    kv.beforePut = async (key) => {
      if (!key.startsWith("token:")) return;
      observed.release();
      await release.promise;
    };
    const refreshing = rotate(owner.clientId, issued.refresh_token);
    await observed.promise;

    kv.retainDeletedValues = true;
    try {
      expect((await revoke(owner.clientId, issued.refresh_token)).status).toBe(
        200,
      );
    } finally {
      release.release();
    }
    const result = await refreshing;
    expect(result.status).toBe(400);
    expect(await result.json()).toMatchObject({ error: "invalid_grant" });
    expect(
      await validateMcpToken(env, resource, issued.access_token),
    ).toBeNull();
  });

  it("authenticates confidential clients and returns 200 for unknown tokens", async () => {
    const owner = await client("client_secret_basic");
    const approved = await approve("alice", owner);
    const request = post(
      {
        grant_type: "authorization_code",
        code: approved.code,
        redirect_uri: redirectUri,
        code_verifier: verifier,
        resource,
      },
      btoa(`${owner.clientId}:${owner.clientSecret}`),
    );
    const response = await serveTokenEndpoint(request, env, ctx);
    expect(response.status).toBe(200);
    const issued = await response.json<TokenResponse>();

    const rejected = await serveTokenEndpoint(
      post({ token: issued.refresh_token }, btoa(`${owner.clientId}:wrong`)),
      env,
      ctx,
    );
    expect(rejected.status).toBe(401);
    expect(await bindingExists(env, "alice", "alice-generation")).toBe(true);

    const credentials = btoa(`${owner.clientId}:${owner.clientSecret}`);
    const unknown = await serveTokenEndpoint(
      post({ token: "unknown" }, credentials),
      env,
      ctx,
    );
    expect(unknown.status).toBe(200);
    const successful = await serveTokenEndpoint(
      post({ token: issued.refresh_token }, credentials),
      env,
      ctx,
    );
    expect(successful.status).toBe(200);
    expect(await bindingExists(env, "alice", "alice-generation")).toBe(false);
  });

  it("retains KV state if the D1 fence fails before revocation and safely retries", async () => {
    const owner = await client();
    const issued = await exchange(await approve("alice", owner), true);
    const original = env.DB;
    env.DB = new Proxy(original, {
      get(target, property) {
        if (property === "batch")
          return async () => {
            throw new Error("temporary D1 outage");
          };
        return Reflect.get(target, property, target);
      },
    });
    try {
      const failed = await revoke(owner.clientId, issued.refresh_token);
      expect(failed.status).toBe(503);
      expect(await failed.json()).toMatchObject({
        error: "temporarily_unavailable",
      });
      const [user, grant] = issued.refresh_token.split(":");
      expect(kv.entries.has(`grant:${user}:${grant}`)).toBe(true);
      expect(
        kv.entries.has(
          `token:${user}:${grant}:${await hashOAuthToken(issued.access_token)}`,
        ),
      ).toBe(true);
    } finally {
      env.DB = original;
    }
    expect((await revoke(owner.clientId, issued.refresh_token)).status).toBe(
      200,
    );
    expect(
      await validateMcpToken(env, resource, issued.access_token),
    ).toBeNull();
  });
});

describe("directory reviewer authentication boundary", () => {
  const productionOrigin = "https://sharedmind.example";
  const portal = "https://chatgpt.com/connector/oauth/g3XLpkix3iZM";
  const universal = "https://chatgpt.com/connector_platform_oauth_redirect";
  const passwordA = "A".repeat(43);
  const passwordB = "B".repeat(43);
  const alpha = "directory-review-synthetic-alpha";
  const beta = "directory-review-synthetic-beta";
  const alice = "directory-review-alder";
  let server: Hono<{ Bindings: Env; Variables: { userId: string } }>;

  beforeEach(async () => {
    for (const migration of ["0002_broker.sql", "0031_personal_invitation_review.sql", "0003_events.sql", "0010_local_reply.sql",
      "0013_chatgpt_sign_in.sql", "0014_outgoing_messages.sql", "0016_unattended_channels.sql", "0018_message_topics.sql", "0017_directory_review.sql", "0028_passkey_enrollment.sql"]) {
      db.exec(readFileSync(new URL(`../migrations/${migration}`, import.meta.url), "utf8"));
    }
    Object.assign(env, {
      ORIGIN: productionOrigin, ENVIRONMENT: "production", DIRECTORY_REVIEW_ENABLED: "1",
      DIRECTORY_REVIEW_PASSWORD_A: passwordA, DIRECTORY_REVIEW_PASSWORD_B: passwordB,
      AUTH_LIMITER: { limit: async () => ({ success: true }) },
    });
    const { authRoutes } = await import("./auth");
    const { reviewerRoutes } = await import("./reviewer");
    server = new Hono<{ Bindings: Env; Variables: { userId: string } }>();
    server.route("/reviewer", reviewerRoutes);
    server.route("/api/auth", authRoutes(async () => {}, async () => {}));
    server.on(["GET", "POST"], "/authorize", authorize);
  });

  function register(uri: string, environment = env.ENVIRONMENT) {
    const bindings = { ...env, ENVIRONMENT: environment };
    return authorization(bindings).fetch(new Request(productionOrigin + "/oauth/register", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ client_name: "Directory fixture", redirect_uris: [uri],
        token_endpoint_auth_method: "none", grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"] }),
    }), bindings, ctx);
  }

  function login(username = alice, password = passwordA, options: { next?: string; cookie?: string; origin?: string } = {}) {
    return server.request(productionOrigin + "/reviewer", {
      method: "POST", headers: { Origin: options.origin ?? productionOrigin, Cookie: options.cookie ?? "" },
      body: new URLSearchParams({ username, credential: password, next: options.next ?? "" }),
    }, env);
  }

  async function user(cookie: string) {
    return (await server.request(productionOrigin + "/api/auth/session", { headers: { Cookie: cookie } }, env))
      .json<{ user: { id: string; username: string } | null }>();
  }

  function count(table: string) {
    return db.prepare("SELECT COUNT(*) AS count FROM " + table).get()?.count;
  }

  it("accepts only the exact production portal redirect while keeping the existing universal callback", async () => {
    expect((await register(portal)).status).toBe(201);
    expect((await register(portal, "staging")).status).toBe(400);
    expect((await register(portal, "development")).status).toBe(400);
    expect((await register(universal)).status).toBe(201);
    expect((await register(universal, "staging")).status).toBe(201);
    for (const wrong of [portal + "/", portal + "?query=1", portal + "#hash", portal.toLowerCase(),
      portal.replace("chatgpt.com", "chatgpt.com.example.invalid"), portal.replace("https:", "http:")]) {
      expect((await register(wrong)).status).toBe(400);
    }
  });

  it("only provisions upon correct opted-in credentials and keeps existing staging login separate", async () => {
    delete env.DIRECTORY_REVIEW_ENABLED;
    expect((await login()).status).toBe(404);
    env.DIRECTORY_REVIEW_ENABLED = "1";
    expect((await login(alice, passwordB)).status).toBe(401);
    expect((await login(alice, passwordA, { origin: "https://unrelated.example" })).status).toBe(403);
    expect(count("auth_user")).toBe(0);
    const a = await login(alice, passwordA, { next: "//unrelated.example/" });
    expect(a.status).toBe(303);
    expect(a.headers.get("Location")).toBe("/dashboard/");
    const cookie = a.headers.get("Set-Cookie")!;
    expect(cookie).toMatch(/^__Host-sharedmind-directory-review=/);
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("Secure");
    expect(await user(cookie.split(";")[0])).toMatchObject({ user: { id: alpha } });
    expect(await user(cookie.split(";")[0].replace("-directory-review", ""))).toEqual({ user: null });
    expect(count("directory_review_accounts")).toBe(2);
    expect(count("connections")).toBe(1);
    expect(count("conversations")).toBe(3);
    expect(count("messages")).toBe(4);
    expect(count("approvals")).toBe(1);
    expect(count("outbox_events")).toBe(0);
    const { getConversation, getMessage, listApprovals, listConversations, listInbox } = await import("./broker/messaging");
    const incomingFood = (await listInbox(env, alpha)).find(item => item.conversation.topic === "food");
    expect(incomingFood).toMatchObject({
      kind: "request", conversation: { direction: "incoming", state: "awaiting_response", peer: { handle: "directory-birch" } },
    });
    expect(await getMessage(env, alpha, incomingFood!.messageId)).toMatchObject({
      message: { senderUserId: beta, text: "For a fictional picnic, which fruit travels well in a lunchbox?" },
      unattended: null,
    });
    const latestQuestion = (await listConversations(env, alpha)).find(item => item.direction === "outgoing");
    expect(latestQuestion).toMatchObject({ state: "responded" });
    const sent = db.prepare("SELECT id FROM conversations WHERE state='responded'").get()?.id as string;
    const pending = db.prepare("SELECT id FROM conversations WHERE state='awaiting_approval'").get()?.id as string;
    expect(latestQuestion?.id).toBe(sent);
    expect((await getConversation(env, alpha, sent)).messages[1].text).toBe("The label is Moss Atlas.");
    expect((await getConversation(env, alpha, pending)).messages.map(message => message.kind)).toEqual(["request"]);
    expect(await listApprovals(env, alpha)).toEqual([]);
    expect((await listApprovals(env, beta))[0].proposedText).toBe("A paper triangle.");
    expect(db.prepare("SELECT group_concat(ciphertext) AS combined FROM messages").get()?.combined).not.toContain("Moss Atlas");
    const wrongBrowser = await login("directory-review-birch", passwordB, { cookie: cookie.split(";")[0] });
    expect(wrongBrowser.status).toBe(409);
    expect(wrongBrowser.headers.has("Set-Cookie")).toBe(false);
    const again = await login("directory-review-birch", passwordB);
    expect(await user(again.headers.get("Set-Cookie")!.split(";")[0])).toMatchObject({ user: { id: beta } });
    expect(count("conversations")).toBe(3);
    env.ENVIRONMENT = "staging";
    env.REVIEW_CREDENTIAL_A = "previous staging fixture separate secret";
    db.prepare("INSERT INTO auth_user(id,username) VALUES ('reviewer-alpha','staging-demo')").run();
    const stage = await login("", env.REVIEW_CREDENTIAL_A);
    expect(stage.status).toBe(303);
    expect(stage.headers.get("Set-Cookie")).toMatch(/^__Host-sharedmind=/);
  });

  it("retains reviewer work and supports a fresh inbox case after the prepared sample expires", async () => {
    const { getProfile } = await import("./broker/account");
    const { getConversation, listApprovals, listInbox, sendRequest } = await import("./broker/messaging");
    const { executeBrokerTool } = await import("./broker");
    Object.assign(env, { QUEUE: { send: async () => {} } });
    expect((await login()).status).toBe(303);
    const first = (await listInbox(env, alpha)).find(item => item.conversation.topic === "food")!;
    const draftArgs = {
      conversationId: first.conversation.id, answer: "An apple travels well in a lunchbox.", idempotencyKey: "directory-food-case",
    };
    const proposal = await executeBrokerTool(env, alpha, "propose_response", draftArgs);
    expect(proposal.structuredContent).toMatchObject({ receipt: { state: "awaiting_approval", messageId: null } });
    expect((await listApprovals(env, alpha))[0].proposedText).toBe(draftArgs.answer);
    expect((await getConversation(env, beta, first.conversation.id)).messages).toHaveLength(1);
    expect((await login()).status).toBe(303);
    expect((await listApprovals(env, alpha))[0].proposedText).toBe(draftArgs.answer);

    db.prepare("UPDATE conversations SET expires_at=unixepoch()-1 WHERE id=?").run(first.conversation.id);
    expect((await listInbox(env, alpha)).find(item => item.conversation.topic === "food")).toBeUndefined();
    expect((await login()).status).toBe(303);
    expect((await listInbox(env, alpha)).find(item => item.conversation.topic === "food")).toBeUndefined();

    const fresh = await sendRequest(env, beta, {
      agentId: (await getProfile(env, alpha))!.agentId, topic: "food",
      question: "What fruit could we pack for the fictional picnic?", idempotencyKey: "directory-food-retest",
    });
    expect((await listInbox(env, alpha)).find(item => item.conversation.topic === "food")?.messageId).toBe(fresh.messageId);
    expect((await login()).status).toBe(303);
    expect(count("conversations")).toBe(4);
    expect((await listInbox(env, alpha)).find(item => item.conversation.topic === "food")?.messageId).toBe(fresh.messageId);
  });

  it("reserves the synthetic sign-in names and handles before provisioning", async () => {
    const { setProfile } = await import("./broker/account");
    db.prepare("INSERT INTO auth_user(id,username) VALUES ('normal-person','normal-person')").run();
    await expect(setProfile(env, "normal-person", { handle: "directory-alder", displayName: "Regular fixture" }))
      .rejects.toMatchObject({ code: "handle_unavailable" });
    env.ENVIRONMENT = "staging";
    const signup = await server.request(productionOrigin + "/api/auth/register/options", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: alice.toUpperCase() }),
    }, env);
    expect(signup.status).toBe(409);
    expect(count("directory_review_accounts")).toBe(0);
  });

  it("refuses to adopt a colliding identity or to replace a normal active browser session", async () => {
    db.prepare("INSERT INTO auth_user(id,username) VALUES (?, 'reserved-collision')").run(alpha);
    expect((await login()).status).toBe(500);
    expect(count("directory_review_accounts")).toBe(0);
    expect(count("auth_user")).toBe(1);
    db.prepare("DELETE FROM auth_user WHERE id=?").run(alpha);
    db.prepare("INSERT INTO auth_user(id,username) VALUES ('regular-person','regular-person')").run();
    const sessionSecret = "n".repeat(43);
    db.prepare("INSERT INTO auth_session(id,user_id,token_hash,expires_at) VALUES (?, 'regular-person', ?, unixepoch()+600)")
      .run(crypto.randomUUID(), await hashOAuthToken(sessionSecret));
    const cookie = "__Host-sharedmind=" + sessionSecret;
    const denied = await login(alice, passwordA, { cookie });
    expect(denied.status).toBe(409);
    expect(denied.headers.has("Set-Cookie")).toBe(false);
    expect(await user(cookie)).toMatchObject({ user: { id: "regular-person" } });
    expect(count("directory_review_accounts")).toBe(0);
  });

  it("blocks normal/reviewer contacts both ways, including database inserts and contact user changes", async () => {
    const { acceptInvitation, createInvitation, getConnection, setProfile } = await import("./broker/account");
    expect((await login()).status).toBe(303);
    for (const person of ["normal-alice", "normal-bob"]) {
      db.prepare("INSERT INTO auth_user(id,username) VALUES (?,?)").run(person, person);
      await setProfile(env, person, { handle: person, displayName: person });
    }
    const regularInvite = await createInvitation(env, "normal-alice");
    const reviewInvite = await createInvitation(env, alpha);
    await expect(acceptInvitation(env, alpha, regularInvite.code)).rejects.toMatchObject({ code: "invitation_unavailable" });
    await expect(acceptInvitation(env, "normal-bob", reviewInvite.code)).rejects.toMatchObject({ code: "invitation_unavailable" });
    const normalConnection = await acceptInvitation(env, "normal-bob", regularInvite.code);
    const demoConnection = await acceptInvitation(env, beta, reviewInvite.code);
    expect(normalConnection.state).toBe("active");
    expect(demoConnection.state).toBe("active");
    await expect(getConnection(env, alpha, normalConnection.id)).rejects.toMatchObject({ status: 404 });
    expect(() => db.prepare("UPDATE connections SET user_a_id=? WHERE id=?").run(alpha, normalConnection.id)).toThrow("participants are immutable");
    expect(() => db.prepare("UPDATE connections SET user_a_id=?,user_b_id=? WHERE id=?")
      .run("normal-alice", "normal-bob", demoConnection.id)).toThrow("participants are immutable");
    expect(() => db.prepare("INSERT INTO connections VALUES (?,?,?,'active',unixepoch(),NULL)")
      .run(crypto.randomUUID(), alpha, "normal-bob")).toThrow("account cohort mismatch");
    expect(() => db.prepare("UPDATE invitations SET accepted_by_user_id=? WHERE id=?")
      .run("normal-bob", reviewInvite.id)).toThrow("account cohort mismatch");
    expect(() => db.prepare("INSERT INTO invitations (id,issuer_user_id,code_hash,accepted_by_user_id,created_at,expires_at) VALUES (?,?,?,?,unixepoch(),unixepoch()+600)")
      .run(crypto.randomUUID(), alpha, "test-cross-cohort", "normal-alice")).toThrow("account cohort mismatch");
    expect(() => db.prepare("INSERT INTO auth_passkey VALUES (?,?,?,0)").run("test-passkey", alpha, "synthetic")).toThrow("reviewer sign-in is separate");
    expect(() => db.prepare("INSERT INTO auth_chatgpt_identity VALUES (?,?,?,?)")
      .run("test-issuer", "client", "subject", alpha)).toThrow("reviewer sign-in is separate");
  });

  it("completes the production portal OAuth flow and fences cookies, access tokens and refresh after rotation", async () => {
    const clientDetail = await (await register(portal)).json<{ client_id: string }>();
    const aud = productionOrigin + "/mcp";
    const params = new URLSearchParams({
      client_id: clientDetail.client_id, redirect_uri: portal, resource: aud,
      response_type: "code", scope: scopes.join(" ") + " offline_access", state: "synthetic-directory-oauth",
      code_challenge: challenge, code_challenge_method: "S256",
    });
    const path = "/authorize?" + params;
    const first = await server.request(productionOrigin + path, {}, env);
    expect(first.status).toBe(200);
    const screen = await first.text();
    const continuation = encodeURIComponent(path);
    expect(screen).toContain("<h1>Connect to SharedMind</h1>");
    expect(screen).toContain(`href="/login/?next=${continuation}">Sign in with a passkey`);
    expect(screen).toContain(`href="/register/?next=${continuation}">Create an account`);
    expect(screen).toContain(`<details><summary>Directory reviewer sign-in</summary><p><a href="/reviewer?next=${continuation}"`);
    expect(screen).not.toContain('type="password"');
    const direct = await server.request(productionOrigin + "/reviewer?next=" + continuation, {}, env);
    expect(await direct.text()).toContain('type="password"');

    const regularSecret = "r".repeat(43);
    db.prepare("INSERT INTO auth_user(id,username) VALUES ('regular-connector','regular-connector')").run();
    db.prepare("INSERT INTO auth_session(id,user_id,token_hash,expires_at) VALUES (?, 'regular-connector', ?,unixepoch()+600)")
      .run(crypto.randomUUID(), await hashOAuthToken(regularSecret));
    const signedIn = await server.request(productionOrigin + path,
      { headers: { Cookie: "__Host-sharedmind=" + regularSecret } }, env);
    expect(signedIn.status).toBe(200);
    expect(await signedIn.text()).toContain("You’re signed in as <b>regular-connector</b>");

    const loggedIn = await login(alice, passwordA, { next: path });
    expect(loggedIn.headers.get("Location")).toBe(path);
    const cookie = loggedIn.headers.get("Set-Cookie")!.split(";")[0];
    const consent = await server.request(productionOrigin + path, { headers: { Cookie: cookie } }, env);
    const consentHtml = await consent.text();
    expect(consent.status).toBe(200);
    expect(consentHtml).toContain(alice);
    const handle = /name="handle" value="([^"]+)"/.exec(consentHtml)![1];
    const consentCookies = [cookie, ...consent.headers.getSetCookie().map(value => value.split(";")[0])].join("; ");
    const approved = await server.request(productionOrigin + "/authorize", {
      method: "POST", headers: { Origin: productionOrigin, Cookie: consentCookies },
      body: new URLSearchParams({ decision: "approve", subject: alpha, handle }),
    }, env);
    expect(approved.status).toBe(303);
    const redirect = new URL(approved.headers.get("Location")!);
    expect(redirect.href.split("?")[0]).toBe(portal);
    expect(redirect.searchParams.get("iss")).toBe(productionOrigin);
    expect(redirect.searchParams.get("state")).toBe(params.get("state"));
    const tokenRequest = (fields: Record<string, string>) =>
      serveTokenEndpoint(new Request(productionOrigin + "/oauth/token", {
        method: "POST", body: new URLSearchParams({ client_id: clientDetail.client_id, resource: aud, ...fields }),
      }), env, ctx);
    const exchanged = await tokenRequest({ grant_type: "authorization_code", code: redirect.searchParams.get("code")!,
      redirect_uri: portal, code_verifier: verifier });
    expect(exchanged.status).toBe(200);
    const { access_token: access, refresh_token: refresh } = await exchanged.json<TokenResponse>();
    const active = await validateMcpToken(env, aud, access);
    expect(active?.props.userId).toBe(alpha);
    expect(await grantIsLive(env, alpha, active!.props.generation)).toBe(true);
    env.DIRECTORY_REVIEW_ENABLED = "0";
    expect(await user(cookie)).toEqual({ user: null });
    expect(await validateMcpToken(env, aud, access)).toBeNull();
    expect(await grantIsLive(env, alpha, active!.props.generation)).toBe(false);
    env.DIRECTORY_REVIEW_ENABLED = "1";
    env.DIRECTORY_REVIEW_PASSWORD_A = "C".repeat(43);
    expect(await user(cookie)).toEqual({ user: null });
    expect(await validateMcpToken(env, aud, access)).toBeNull();
    expect((await tokenRequest({ grant_type: "refresh_token", refresh_token: refresh })).status).toBe(400);
    expect((await login()).status).toBe(401);
    expect((await login(alice, env.DIRECTORY_REVIEW_PASSWORD_A)).status).toBe(303);
  });
});

function loadBrokerMigrations() {
  const migrations = new URL("../migrations/", import.meta.url);
  const existing = ["0001_auth.sql", "0006_oauth_token_ledger.sql", "0007_oauth_grant_state.sql"];
  for (const file of readdirSync(migrations).filter(f => f.endsWith(".sql") && !existing.includes(f)).sort()) {
    db.exec(readFileSync(new URL(file, migrations), "utf8"));
  }
}

describe("OAuth-backed MCP connection permissions", () => {
  it("serves a permission card and applies its reviewed decision for the exact token", async () => {
    loadBrokerMigrations();
    const app = await client();
    const token = (await exchange(await approve("alice", app))).access_token;
    const connectionId = crypto.randomUUID();
    for (const user of ["alice","juniper"]) {
      db.prepare("INSERT OR IGNORE INTO auth_user (id,username) VALUES (?,?)").run(user,user);
      db.prepare("INSERT INTO agents (user_id,id,handle,display_name,created_at) VALUES (?,?,?,?,unixepoch())").run(user,crypto.randomUUID(),user,user);
    }
    db.prepare("INSERT INTO connections(id,user_a_id,user_b_id,state,created_at) VALUES (?,'alice','juniper','active',unixepoch())").run(connectionId);
    function rpc(method: string, params: object, bearer = token) {
      return resourceServer(env).fetch(new Request(resource, {
        method: "POST", headers: { Authorization:"Bearer " + bearer,"Content-Type":"application/json",Accept:"application/json, text/event-stream" },
        body: JSON.stringify({ jsonrpc:"2.0",id:1,method,params }),
      }), env, ctx);
    }
    const open = { name:"review_connection_permissions", arguments:{ connectionId, change:{ kind:"general", mode:"approval" } } };
    expect((await rpc("tools/call",open,"invalid-token")).status).toBe(401);
    const { result: catalog } = await (await rpc("tools/list",{})).json<{ result: {tools: unknown[]} }>();
    expect(catalog.tools).toContainEqual(expect.objectContaining({
      name:"apply_connection_permission", securitySchemes:[{type:"oauth2",scopes:["sharedmind:write"]}],
      _meta:expect.objectContaining({ui:expect.objectContaining({visibility:["app"]})}),
    }));
    const {result: prepared} = await (await rpc("tools/call",open)).json<{
      result:{content:unknown; structuredContent:unknown; _meta:{"sharedmind/permissions":{proof:string;proposed:string}}}
    }>();
    const {proof,proposed} = prepared._meta["sharedmind/permissions"];
    expect(proposed).toContain("Review each reply");
    expect(JSON.stringify([prepared.content,prepared.structuredContent])).not.toContain(proof);
    expect(db.prepare("SELECT other FROM connection_policies WHERE connection_id=?").get(connectionId)).toBeUndefined();
    // A fresh save offers a private card only to the initiating host. Reading by ID still requires a grant.
    const saveNote = {name:"save_memory",arguments:{title:"Project rehearsal",text:"I play the viola.",idempotencyKey:"card-transport-key"}};
    const {result: saved} = await (await rpc("tools/call",saveNote)).json<{
      result:{content:unknown; structuredContent:{id:string;deduplicated:boolean}; _meta:{"sharedmind/memory-access":{
        text:string;readers:Array<{recipient:{id:string}|null;proof:string}>
      }}}
    }>();
    expect(saved.structuredContent.deduplicated).toBe(false);
    const access = saved._meta["sharedmind/memory-access"];
    expect(access.text).toBe(saveNote.arguments.text);
    const allow = access.readers.find(row => row.recipient === null)!.proof;
    expect(JSON.stringify([saved.content,saved.structuredContent])).not.toMatch(/viola|proof|juniper/);
    const inspect = {name:"review_memory_access",arguments:{memoryId:saved.structuredContent.id}};
    expect(await (await rpc("tools/call",inspect)).json()).toMatchObject({result:{isError:true}});
    expect(await (await rpc("tools/call",{name:"apply_memory_access",arguments:{proof:allow}})).json()).toMatchObject({result:{structuredContent:{status:"applied"}}});
    expect(await (await rpc("tools/call",inspect)).json()).toMatchObject({result:{structuredContent:{status:"ready"}}});
    const {result: retry} = await (await rpc("tools/call",saveNote)).json<{result:{_meta?:unknown;structuredContent:{deduplicated:boolean}}}>();
    expect(retry.structuredContent.deduplicated).toBe(true);
    expect(retry._meta).toBeUndefined();
    const apply = { name:"apply_connection_permission",arguments:{proof} };
    const reader = await exchange(await approve("alice",await client(),"alice-generation",env,["sharedmind:read"]));
    expect(await (await rpc("tools/call",open,reader.access_token)).json()).toMatchObject({result:{_meta:{"sharedmind/permissions":{editable:false,proof:null}}}});
    expect(await (await rpc("tools/call",apply,reader.access_token)).json()).toMatchObject({result:{isError:true,_meta:{"mcp/www_authenticate":[expect.stringContaining("sharedmind:write")]}}});
    expect(await (await rpc("tools/call",apply)).json()).toMatchObject({result:{structuredContent:{status:"applied",connectionId}}});
    expect(db.prepare("SELECT other FROM connection_policies WHERE connection_id=? AND owner_user_id='alice'").get(connectionId)).toMatchObject({other:"approval"});
    expect(await (await rpc("tools/call",apply)).json()).toMatchObject({result:{isError:true}});
    expect(db.prepare("SELECT COUNT(*) AS n FROM broker_audit WHERE action='policy.updated'").get()?.n).toBe(1);
    // Alice chooses owner-only replies; the real MCP path can still deliver her own exact words.
    const { sendRequest,getConversation } = await import("./broker/messaging");
    const { getProfile,updatePolicy,getConnection } = await import("./broker/account");
    const current = await getConnection(env,"alice",connectionId);
    await updatePolicy(env,"alice",connectionId,{...current.policy,other:"deny"});
    env.QUEUE = { send:async()=>{} } as unknown as Env["QUEUE"];
    const incoming = await sendRequest(env,"juniper",{agentId:(await getProfile(env,"alice"))!.agentId,topic:"other",
      question:"Can you bring the notebook?",idempotencyKey:"personal-reply-test"});
    async function replyAction(name: string,args: object) {
      const response=await rpc("tools/call",{name,arguments:args});
      const {result}=await response.json<{result:{isError?:boolean;structuredContent:{status:string};_meta?:{"sharedmind/personal-reply":{proof:string;text:string;reasons:string[]}}}}>();
      return result;
    }
    const preset = await sendRequest(env,"juniper",{agentId:(await getProfile(env,"alice"))!.agentId,topic:"food",
      idempotencyKey:"personal-reply-legacy-preset"});
    expect((await replyAction("write_personal_reply",{conversationId:preset.conversationId})).structuredContent.status).toBe("ready");
    const editor = await replyAction("write_personal_reply",{conversationId:incoming.conversationId});
    expect(editor.structuredContent.status).toBe("ready");
    const editorProof = editor._meta!["sharedmind/personal-reply"].proof;
    const text = "Yes, I can bring my notebook.";
    expect((await replyAction("send_personal_reply",{action:"send",proof:editorProof,text})).isError).toBe(true);
    const preview = await replyAction("send_personal_reply",{action:"review",proof:editorProof,text});
    expect(preview.structuredContent).toEqual({status:"review"});
    const reviewed = preview._meta!["sharedmind/personal-reply"];
    expect(reviewed.text).toBe(text);
    expect((await getConversation(env,"juniper",incoming.conversationId)).messages).toHaveLength(1);
    expect((await replyAction("send_personal_reply",{action:"send",proof:reviewed.proof,text:"Different wording"})).isError).toBe(true);
    expect((await replyAction("send_personal_reply",{action:"send",proof:reviewed.proof,text})).structuredContent).toEqual({status:"sent"});
    expect((await getConversation(env,"juniper",incoming.conversationId)).messages.map(m=>m.text)).toEqual(["Can you bring the notebook?",text]);
    expect((await getConnection(env,"alice",connectionId)).policy.other).toBe("deny");
    expect((await revoke(app.clientId,token,"access_token")).ok).toBe(true);
    expect((await rpc("tools/call",open)).status).toBe(401);
  });
});

describe("OAuth-backed MCP project handoff", () => {
  async function rpc<T>(token: string, method: string, params: object) {
    const response = await resourceServer(env).fetch(new Request(resource, {
      method: "POST", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    }), env, ctx);
    expect(response.status).toBe(200);
    const body = await response.json<{ result: T }>();
    expect(body).toHaveProperty("result");
    return body.result;
  }
  const call = (token: string, name: string, args: object) => rpc<CallToolResult>(token, "tools/call", { name, arguments: args });

  it("opens a scoped project across clients and publishes only a current, privately reviewed contribution", async () => {
    loadBrokerMigrations();
    const { setProfile } = await import("./broker/account");
    const { projectHandoffOutput, createProjectOutput } = await import("./broker/projects");
    const firstClient = await client();
    const owner = (await exchange(await approve("owner", firstClient))).access_token;
    const ownerReader = (await exchange(await approve("owner", await client(), "owner-generation", env, ["sharedmind:read"]))).access_token;
    const editor = (await exchange(await approve("editor", firstClient))).access_token;
    const alternate = (await exchange(await approve("editor", await client()))).access_token;
    for (const user of ["owner", "editor"]) await setProfile(env, user, { handle: user, displayName: user });
    const connectionId = crypto.randomUUID();
    db.prepare("INSERT INTO connections(id,user_a_id,user_b_id,state,created_at) VALUES (?,'editor','owner','active',unixepoch())").run(connectionId);

    const { tools } = await rpc<{ tools: Tool[] }>(owner, "tools/list", {});
    for (const name of ["create_project", "list_projects", "get_project_context", "get_project_reader_status", "get_project_follow_status", "get_project_catchup", "mark_project_reviewed", "review_project_update", "review_project_edit", "publish_reviewed_project_update", "open_project_workspace"]) {
      const tool = tools.find(t => t.name === name)!;
      expect(tool._meta?.securitySchemes).toEqual([{ type: "oauth2", scopes: [
        ["create_project", "publish_reviewed_project_update", "mark_project_reviewed"].includes(name) ? "sharedmind:write" : "sharedmind:read",
      ] }]);
    }
    expect(tools.find(t => t.name === "publish_reviewed_project_update")?._meta).toMatchObject({
      ui: { visibility: ["app"] }, "openai/visibility": "private",
    });

    expect(tools.find(tool => tool.name === "create_project")?._meta).toMatchObject({
      ui: { visibility: ["app", "model"] }, "openai/widgetAccessible": true,
      securitySchemes: [{ type: "oauth2", scopes: ["sharedmind:write"] }],
    });
    const workspace = tools.find(t => t.name === "open_project_workspace")!;
    const uri = "ui://sharedmind/project-workspace-v6.html";
    expect(workspace.inputSchema.required ?? []).toEqual([]);
    expect(workspace._meta).toMatchObject({
      ui: { resourceUri: uri, visibility: ["model", "app"] },
      "openai/ui": { entrypoints: [{ type: "global" }, { type: "thread" }] },
    });
    const { resources } = await rpc<{ resources: { uri: string }[] }>(ownerReader, "resources/list", {});
    const publishedUris = resources.map(resource => resource.uri);
    expect(publishedUris).toContain(uri);
    expect(publishedUris).toContain("ui://sharedmind/project-update-v2.html");
    for (const oldUri of ["ui://sharedmind/project-workspace-v1.html", "ui://sharedmind/project-workspace-v2.html", "ui://sharedmind/project-workspace-v3.html", "ui://sharedmind/project-workspace-v4.html", "ui://sharedmind/project-workspace-v5.html", "ui://sharedmind/project-update-v1.html"]) {
      expect(publishedUris).not.toContain(oldUri);
      const cached = await rpc<{ contents: { uri: string; mimeType: string }[] }>(ownerReader, "resources/read", { uri: oldUri });
      expect(cached.contents[0]).toMatchObject({ uri: oldUri, mimeType: "text/html;profile=mcp-app" });
    }
    const { contents } = await rpc<{ contents: { text: string; mimeType: string; _meta: object }[] }>(ownerReader, "resources/read", { uri });
    expect(contents[0]).toMatchObject({ mimeType: "text/html;profile=mcp-app",
      _meta: { "openai/ui": { availableDisplayModes: ["inline", "fullscreen"] }, ui: { csp: { connectDomains: [], resourceDomains: [] } } },
    });
    expect(contents[0]!.text).toContain('id="projectsList"');
    expect(await call(editor, workspace.name, {})).toMatchObject({ structuredContent: { view: "directory", projects: [], nextProjectAfter: null } });

    const create = { title: "Library hours", idempotencyKey: "create-library-hours" };
    expect(await call(ownerReader, "create_project", create)).toMatchObject({ isError: true });
    const created = await call(owner, "create_project", create);
    const { project } = createProjectOutput.parse({ project: created.structuredContent?.project });
    const projectId = project.id;
    expect(created.structuredContent?.url).toEqual(origin + "/projects/?id=" + projectId);
    const initialReview = await call(ownerReader, "get_project_catchup", { projectId });
    expect(initialReview.structuredContent).toMatchObject({
      reviewedThrough: null, throughRevision: project.revision, changes: [], activityUrl: origin + "/projects/?id=" + projectId + "#activity",
    });
    expect((await call(ownerReader, "mark_project_reviewed", {
      projectId, throughRevision: project.revision, reviewToken: initialReview.structuredContent!.reviewToken,
    }))._meta).toHaveProperty("mcp/www_authenticate");
    const ownReview = await call(owner, "get_project_catchup", { projectId });
    expect((await call(owner, "mark_project_reviewed", {
      projectId, throughRevision: project.revision, reviewToken: ownReview.structuredContent!.reviewToken,
    })).structuredContent).toEqual({ projectId, reviewedThrough: project.revision });
    expect((await call(ownerReader, "get_work_brief", {})).structuredContent).toMatchObject({
      projects: { items: [{ projectId, reviewedThrough: project.revision, entryChangesSinceReview: 0 }] },
    });
    const invite = { projectId, role: "viewer", days: 7, idempotencyKey: "library-hours-invite" };
    expect((await call(ownerReader, "prepare_project_invite_link", invite)).isError).toBe(true);
    expect((await call(editor, "prepare_project_invite_link", invite)).isError).toBe(true);
    const selection = await call(owner, "prepare_project_invite_link", invite);
    expect(selection.structuredContent).toEqual({ status: "ready", projectId, role: "viewer", days: 7 });
    const invitationProof = (selection._meta!["sharedmind/project-invite-review"] as { proof: string }).proof;
    expect(JSON.stringify([selection.content,selection.structuredContent])).not.toContain(invitationProof);
    const issue = { ...invite, proof: invitationProof };
    expect((await call(ownerReader, "create_project_invite_link", issue))._meta).toHaveProperty("mcp/www_authenticate");
    expect((await call(editor, "create_project_invite_link", issue)).isError).toBe(true);
    const issued = await call(owner, "create_project_invite_link", issue);
    expect(issued.structuredContent).toEqual({ status: "issued", projectId, role: "viewer", expiresAt: expect.any(String) });
    expect(issued._meta!["sharedmind/project-invite"]).toMatchObject({ url: expect.stringContaining(origin + "/projects/#invite=smpi_") });
    expect(JSON.stringify([issued.content,issued.structuredContent])).not.toContain("smpi_");
    expect((await call(owner, "create_project_invite_link", issue)).isError).toBe(true);
    expect(await call(owner, "create_project", create)).toMatchObject({ structuredContent: { project: { id: projectId } } });
    expect(await call(editor, "get_project_context", { projectId })).toMatchObject({ isError: true });
    const mentionUri = "sharedmind://project/" + projectId;
    const mention = await call(ownerReader, "find_project_mentions", { query: "hour" });
    expect(mention.structuredContent?.items).toMatchObject([{ name: "Library hours", uri: mentionUri }]);
    expect((await call(editor, "find_project_mentions", { query: "" })).structuredContent?.items).toEqual([]);
    const linked = await rpc<{ contents: { text: string }[] }>(ownerReader, "resources/read", { uri: mentionUri });
    expect(JSON.parse(linked.contents[0]!.text)).toMatchObject({ projectId, title: "Library hours" });
    const discovery = await rpc<{ capabilities: { experimental: Record<string, unknown>; extensions: object } }>(owner, "initialize", {
      protocolVersion: "2025-11-25", clientInfo: { name: "mention-check", version: "1" }, capabilities: {},
    });
    expect(discovery.capabilities.experimental).toMatchObject({ "openai/mentions": { searchTool: "find_project_mentions" } });
    expect(discovery.capabilities.extensions).toMatchObject({ "openai/mentions": { searchTool: "find_project_mentions" } });
    expect(await call(ownerReader, workspace.name, {})).toMatchObject({
      structuredContent: { view: "directory", projects: [{ id: projectId, role: "owner" }], writeScope: false },
    });
    expect(await call(ownerReader, workspace.name, { afterProjectId: crypto.randomUUID() })).toMatchObject({ isError: true });
    expect(await call(editor, workspace.name, { projectId })).toMatchObject({ isError: true });
    expect(await call(ownerReader, "get_project_reader_status", { projectId })).toMatchObject({
      structuredContent: { projectId, visibility: "all", readers: [] },
    });
    expect(await call(editor, "get_project_reader_status", { projectId })).toMatchObject({ isError: true });
    expect(await call(ownerReader, "get_project_follow_status", { projectId })).toMatchObject({
      structuredContent: { projectId, active: false, latestDelivery: null },
    });
    expect(await call(editor, "get_project_follow_status", { projectId })).toMatchObject({ isError: true });
    const memberId = crypto.randomUUID();
    db.prepare("INSERT INTO project_members(id,project_id,user_id,connection_id,role,state) VALUES (?,?,'editor',?,'editor','invited')")
      .run(memberId, projectId, connectionId);
    expect(await call(editor, "list_projects", {})).toMatchObject({ structuredContent: { projects: [] } });
    expect(await call(editor, "get_project_context", { projectId })).toMatchObject({ isError: true });
    db.prepare("UPDATE project_members SET state='active' WHERE id=?").run(memberId);
    expect(await call(editor, "list_projects", {})).toMatchObject({ structuredContent: { projects: [{ id: projectId, role: "editor" }] } });
    expect(await call(editor, workspace.name, { projectId })).toMatchObject({
      structuredContent: { view: "project", url: created.structuredContent?.url, writeScope: true, project: { projectId, role: "editor", entries: [] } },
    });
    const args = { projectId, kind: "decision", text: "Keep Sunday hours.", idempotencyKey: "add-sunday-hours" };
    const fallback = await call(ownerReader, "review_project_update", args);
    expect(fallback.structuredContent).toEqual({ status: "website", projectUrl: created.structuredContent?.url });
    expect(fallback._meta).toBeUndefined();
    const prepared = await call(editor, "review_project_update", args);
    const privateReview = prepared._meta?.["sharedmind/project-update"] as { proof: string; text: string };
    expect(privateReview).toMatchObject({ proof: expect.any(String), projectTitle: project.title, text: args.text });
    expect(JSON.stringify([prepared.content, prepared.structuredContent])).not.toContain(privateReview.proof);
    expect(await call(ownerReader, "get_project_context", { projectId })).toMatchObject({ structuredContent: { entries: [] } });
    const publish = (token: string, text = args.text) => call(token, "publish_reviewed_project_update", { text, proof: privateReview.proof });
    expect(await publish(owner)).toMatchObject({ isError: true });
    expect(await publish(alternate)).toMatchObject({ isError: true });
    expect(await publish(ownerReader)).toMatchObject({ isError: true });
    expect(await publish(editor, "Changed Sunday hours.")).toMatchObject({ isError: true });
    db.prepare("UPDATE project_members SET role='viewer' WHERE id=?").run(memberId);
    expect(await call(editor, "review_project_update", args)).toMatchObject({ isError: true });
    expect(await publish(editor)).toMatchObject({ isError: true });
    db.prepare("UPDATE project_members SET role='editor' WHERE id=?").run(memberId);
    const reviewed = await call(editor, "review_project_update", args);
    const proof = (reviewed._meta?.["sharedmind/project-update"] as { proof: string }).proof;
    const confirm = () => call(editor, "publish_reviewed_project_update", { text: args.text, proof });
    const published = await confirm();
    expect(published.structuredContent).toMatchObject({ entryId: expect.any(String), version: 1 });
    expect((await confirm()).structuredContent).toEqual(published.structuredContent);
    const sourceUrl = origin + "/projects/?id=" + projectId + "#entry-" + published.structuredContent!.entryId;
    const inviteView = await call(ownerReader, workspace.name, { projectId, intent: "invite" });
    expect(inviteView.structuredContent).toMatchObject({ view: "invite", intent: "invite", writeScope: false,
      inviteProject: { id: projectId, title: create.title, role: "owner" }, url: origin + "/projects/?id=" + projectId });
    expect(JSON.stringify(inviteView)).not.toContain(args.text);
    expect(inviteView.structuredContent).not.toHaveProperty("project");
    const workspaceSession = inviteView._meta?.["sharedmind/workspace-session"];
    expect(workspaceSession).toEqual(expect.any(String));
    expect(JSON.stringify([inviteView.content, inviteView.structuredContent])).not.toContain(workspaceSession);
    expect((await call(ownerReader, workspace.name, { projectId }))._meta?.["sharedmind/workspace-session"]).toBe(workspaceSession);
    expect((await call(owner, workspace.name, { projectId }))._meta?.["sharedmind/workspace-session"]).not.toBe(workspaceSession);
    expect(await call(owner, workspace.name, { intent: "invite" })).toMatchObject({ isError: true });
    expect(await call(owner, workspace.name, { projectId, intent: "invite", cursor: { atRevision: 2, beforeRevision: 2 } }))
      .toMatchObject({ isError: true });
    const entryId = published.structuredContent!.entryId as string;
    const targeted = { projectId, entryId, intent: "invite" };
    const chooser = await call(owner, workspace.name, targeted);
    expect(chooser.structuredContent).toMatchObject({ view: "invite", inviteEntryId: entryId, url: sourceUrl });
    expect(chooser.content).toMatchObject([{ text: expect.stringContaining("choose Share, then Invite to project") }]);
    const textOnlyChooser = await call(ownerReader, workspace.name, targeted);
    expect(textOnlyChooser.content).toMatchObject([{ text: expect.stringContaining("choose Share, then Invite to project") }]);
    expect(textOnlyChooser.structuredContent).toMatchObject({ writeScope: false, url: sourceUrl });
    expect(chooser._meta?.["sharedmind/invite-destination"]).toEqual({ id: entryId, kind: "decision", excerpt: args.text });
    expect(JSON.stringify([chooser.structuredContent, chooser.content])).not.toContain(args.text);
    expect(await call(editor, workspace.name, targeted)).toMatchObject({ isError: true });
    expect(await call(owner, workspace.name, { projectId, entryId })).toMatchObject({ isError: true });
    const deliveryInvite = { ...invite, entryId, idempotencyKey: "library-hours-source" };
    const ready = await call(owner, "prepare_project_invite_link", deliveryInvite);
    const entryProof = (ready._meta?.["sharedmind/project-invite-review"] as { proof: string }).proof;
    const issueTargeted = { ...deliveryInvite, proof: entryProof };
    expect(await call(owner, "create_project_invite_link", { ...issueTargeted, entryId: undefined })).toMatchObject({ isError: true });
    expect(await call(owner, "create_project_invite_link", { ...issueTargeted, entryId: crypto.randomUUID() })).toMatchObject({ isError: true });
    const issuedTargeted = await call(owner, "create_project_invite_link", issueTargeted);
    expect(issuedTargeted.structuredContent).toMatchObject({ entryId, projectId, role: "viewer", status: "issued" });
    expect(JSON.stringify([issuedTargeted.structuredContent, issuedTargeted.content])).not.toContain("smpi_");
    const opened = await call(ownerReader, workspace.name, { projectId });
    expect(opened).toMatchObject({ structuredContent: { view: "project", writeScope: false, project: {
      title: create.title, entries: [{ text: args.text, kind: "decision", author: { handle: "editor" }, url: sourceUrl }],
    } } });
    expect(opened.content[0]).toMatchObject({ type: "text", text: expect.stringContaining(args.text) });
    expect(opened.content[0]).toMatchObject({ type: "text", text: expect.stringContaining(sourceUrl) });
    const reopened = await call(ownerReader, "get_project_context", { projectId });
    const { url, ...data } = reopened.structuredContent!;
    expect(url).toEqual(created.structuredContent?.url);
    const handoff = projectHandoffOutput.parse(data);
    expect(handoff).toMatchObject({ role: "owner", omittedCount: 0, entries: [{
      id: published.structuredContent?.entryId, text: args.text, author: { handle: "editor" }, url: sourceUrl,
      updatedBy: { handle: "editor" }, authoringChannel: "assistant", updatedVia: "assistant",
    }] });
    const { addProjectEntry } = await import("./broker/projects");
    db.prepare("INSERT INTO auth_session(id,user_id,token_hash,expires_at) VALUES ('project-session','owner','session-hash',unixepoch()+600)").run();
    const website = { channel: "website" as const, sessionId: "project-session" };
    const twin = await call(owner, "create_project", { ...create, idempotencyKey: "other-library-hours" });
    const twinId = createProjectOutput.parse({ project: twin.structuredContent?.project }).project.id;
    const twinEntry = await addProjectEntry(env, "owner", twinId, { kind: "decision", text: args.text, idempotencyKey: "twin-decision" }, website);
    const twinUrl = origin + "/projects/?id=" + twinId + "#entry-" + twinEntry.entryId;
    const twinPage = { projectId: twinId, title: create.title, entries: [{ text: args.text, url: twinUrl }] };
    expect(await call(ownerReader, workspace.name, { projectId: twinId })).toMatchObject({ structuredContent: { project: twinPage } });
    expect(await call(ownerReader, "get_project_context", { projectId: twinId })).toMatchObject({ structuredContent: twinPage });
    const mentioned = await rpc<{ contents: { text: string }[] }>(ownerReader, "resources/read", { uri: mentionUri });
    expect(JSON.parse(mentioned.contents[0]!.text)).toMatchObject({ projectId, title: create.title, entries: [{ text: args.text, url: sourceUrl }] });
    expect(await call(editor, workspace.name, { projectId: twinId })).toMatchObject({ isError: true });
    for (let index = 0; index < 12; index++) {
      await addProjectEntry(env, "owner", projectId, { kind: "note", text: "Page " + index, idempotencyKey: "page-note-" + index }, website);
    }
    const latest = (await call(ownerReader, "get_project_context", { projectId })).structuredContent!;
    expect(latest).toMatchObject({ omittedCount: 1, nextCursor: { atRevision: latest.revision } });
    const older = { projectId, cursor: latest.nextCursor };
    expect(await call(ownerReader, "get_project_context", older)).toMatchObject({ structuredContent: {
      entries: [{ text: args.text, url: sourceUrl }], nextCursor: null, omittedCount: 0,
    } });
    const olderWorkspace = await call(ownerReader, workspace.name, older);
    expect(olderWorkspace.structuredContent?.project).toMatchObject({ entries: [{ text: args.text, url: sourceUrl }], nextCursor: null });
    expect(olderWorkspace.content[0]).toMatchObject({ type: "text", text: expect.stringContaining(sourceUrl) });
    await addProjectEntry(env, "owner", projectId, { kind: "task", text: "Check hours", idempotencyKey: "revise-for-cursor" }, website);
    expect(await call(ownerReader, "get_project_context", older)).toMatchObject({ isError: true });
    expect(await call(ownerReader, workspace.name, older)).toMatchObject({ isError: true });
    db.prepare("UPDATE connections SET state='revoked' WHERE id=?").run(connectionId);
    expect(await call(editor, "get_project_context", { projectId })).toMatchObject({ isError: true });
    expect(await confirm()).toMatchObject({ isError: true });
    expect(await call(editor, workspace.name, { projectId })).toMatchObject({ isError: true });
    expect(await call(editor, workspace.name, {})).toMatchObject({ structuredContent: { projects: [] } });
    expect(await call(editor, "list_projects", {})).toMatchObject({ structuredContent: { projects: [] } });
  });

  it("reviews and revises only the selected entry under the original editor membership", async () => {
    loadBrokerMigrations();
    const { setProfile } = await import("./broker/account");
    const { addProjectEntry, createProject, removeProjectEntry, inviteProjectMember, listProjects,
      respondToProjectInvitation, removeProjectMember, setProjectMemberRole } = await import("./broker/projects");
    const app = await client();
    const owner = (await exchange(await approve("owner", app))).access_token;
    const readOnly = (await exchange(await approve("owner", await client(), "owner-generation", env, ["sharedmind:read"]))).access_token;
    const editor = (await exchange(await approve("editor", app))).access_token;
    const otherEditorClient = (await exchange(await approve("editor", await client()))).access_token;
    for (const user of ["owner", "editor"]) {
      await setProfile(env, user, { handle: user, displayName: user });
      db.prepare("INSERT INTO auth_session(id,user_id,token_hash,expires_at) VALUES (?,?,?,unixepoch()+600)").run(user,user,user);
    }
    const web = (user: string) => ({ channel: "website" as const, sessionId: user });
    const connectionId = crypto.randomUUID();
    db.prepare("INSERT INTO connections(id,user_a_id,user_b_id,state,created_at) VALUES (?,'editor','owner','active',unixepoch())").run(connectionId);
    const projectInput = { title: "Field journal", idempotencyKey: "field-journal-project" };
    const { project } = await createProject(env, "owner", projectInput, web("owner"));
    const { project: twin } = await createProject(env, "owner", { ...projectInput, idempotencyKey: "same-title-project" }, web("owner"));
    const original = { kind: "decision" as const, text: "Bring a red notebook.", idempotencyKey: "notebook-decision" };
    const first = await addProjectEntry(env, "owner", project.id, original, web("owner"));
    const other = await addProjectEntry(env, "owner", twin.id, original, web("owner"));
    async function join(key: string) {
      await inviteProjectMember(env, "owner", project.id, { connectionId, role: "editor", idempotencyKey: key }, web("owner"));
      const { invitations } = await listProjects(env, "editor", web("editor"));
      const id = invitations[0]!.id;
      await respondToProjectInvitation(env, "editor", project.id, id, "accept", web("editor"));
      return id;
    }
    const membership = await join("first-invitation");
    const args = { projectId: project.id, entryId: first.entryId, expectedVersion: 1,
      text: "Bring a blue notebook.\nKeep the receipt.", idempotencyKey: "edit-retry-key" };
    const open = (token: string, changes: Partial<typeof args> = {}) => call(token, "review_project_edit", { ...args, ...changes });
    const publish = (token: string, proof: string, text = args.text) => call(token, "publish_reviewed_project_update", { text, proof });
    const key = "sharedmind/project-update";
    const source = origin + "/projects/?id=" + project.id + "#entry-" + first.entryId;
    const fallback = await open(readOnly);
    expect(fallback.structuredContent).toEqual({ status: "website", projectUrl: source });
    expect(fallback._meta).toBeUndefined();
    expect(await open(owner, { entryId: other.entryId })).toMatchObject({ isError: true });
    expect(await open(editor, { projectId: twin.id })).toMatchObject({ isError: true });
    expect(await open(editor, { text: original.text })).toMatchObject({ isError: true });
    expect(await open(editor, { expectedVersion: 2 })).toMatchObject({ isError: true });
    const ready = await open(editor);
    expect(ready.structuredContent).toEqual({ status: "ready", projectUrl: source });
    const card = ready._meta![key] as { proof: string };
    expect(card).toMatchObject({ operation: "edit", projectTitle: project.title, projectId: project.id, ownerHandle: "owner",
      expectedVersion: 1, entryId: first.entryId, kind: "decision", authorHandle: "owner", editorHandle: "owner",
      previousText: original.text, text: args.text, proof: expect.any(String) });
    const visible = JSON.stringify([ready.structuredContent, ready.content]);
    for (const privateValue of [original.text, args.text.split("\n")[0]!, card.proof]) expect(visible).not.toContain(privateValue);
    expect(await publish(owner, card.proof)).toMatchObject({ isError: true });
    expect(await publish(otherEditorClient, card.proof)).toMatchObject({ isError: true });
    expect(await publish(readOnly, card.proof)).toMatchObject({ isError: true });
    expect(await publish(editor, card.proof, "Other words")).toMatchObject({ isError: true });
    await setProjectMemberRole(env, "owner", project.id, membership, "viewer", web("owner"));
    expect(await open(editor)).toMatchObject({ isError: true });
    expect(await publish(editor, card.proof)).toMatchObject({ isError: true });
    await setProjectMemberRole(env, "owner", project.id, membership, "editor", web("owner"));
    expect(await publish(editor, card.proof)).toMatchObject({ isError: true });
    const restored = ((await open(editor))._meta![key] as { proof: string }).proof;
    await removeProjectMember(env, "owner", project.id, membership, web("owner"));
    await join("second-invitation");
    expect(await publish(editor, restored)).toMatchObject({ isError: true });
    const proof = ((await open(editor))._meta![key] as { proof: string }).proof;
    const staleProof = ((await open(owner, { text: "Other change.", idempotencyKey: "owner-edit-choice" }))._meta![key] as { proof: string }).proof;
    const keyConflict = ((await open(editor, { text: "Different decision." }))._meta![key] as { proof: string }).proof;
    db.prepare("INSERT INTO auth_user(id,username) VALUES ('colleague','colleague')").run();
    await setProfile(env, "colleague", { handle: "colleague", displayName: "Colleague" });
    const colleagueId = crypto.randomUUID();
    db.prepare("INSERT INTO project_members(id,project_id,user_id,role,state) VALUES (?,?,'colleague','editor','active')").run(colleagueId, project.id);
    await setProjectMemberRole(env, "owner", project.id, colleagueId, "viewer", web("owner"));
    await addProjectEntry(env, "owner", project.id, { ...original, idempotencyKey: "unrelated-entry" }, web("owner"));
    const saved = await publish(editor, proof);
    expect(saved.structuredContent).toMatchObject({ entryId: first.entryId, version: 2, revision: expect.any(Number) });
    expect((await publish(editor, proof)).structuredContent).toEqual(saved.structuredContent);
    expect(await publish(owner, staleProof, "Other change.")).toMatchObject({ isError: true });
    expect(await publish(editor, keyConflict, "Different decision.")).toMatchObject({ isError: true });
    const context = await call(owner, "get_project_context", { projectId: project.id });
    expect(context.structuredContent?.entries).toEqual(expect.arrayContaining([expect.objectContaining({
      id: first.entryId, url: source, text: args.text, version: 2, author: expect.objectContaining({ handle: "owner" }),
      updatedBy: expect.objectContaining({ handle: "editor" }), authoringChannel: "website", updatedVia: "assistant",
    })]));
    expect(db.prepare("SELECT count(*) AS n FROM project_entry_activity WHERE entry_id=? AND action='edited'").get(first.entryId)?.n).toBe(1);
    const next = await open(owner, { expectedVersion: 2, text: "Closed decision.", idempotencyKey: "owner-next-edit" });
    expect(next._meta![key]).toMatchObject({ previousText: args.text, editorHandle: "editor", authorHandle: "owner" });
    await removeProjectEntry(env, "owner", project.id, first.entryId, { expectedVersion: 2, idempotencyKey: "withdraw-this-entry" }, web("owner"));
    const withdrawn = await publish(owner, (next._meta![key] as { proof: string }).proof, "Closed decision.");
    expect(withdrawn.isError).toBe(true);
    expect(withdrawn._meta).toBeUndefined();
    expect(db.prepare("SELECT id FROM project_entries WHERE id=?").get(first.entryId)).toBeUndefined();
  });
});

describe("OAuth-backed work brief", () => {
  it("returns bounded actionable metadata, rechecks membership and connection access, and leaves the inbox unchanged", async () => {
    loadBrokerMigrations();
    const { setProfile } = await import("./broker/account");
    const { sendRequest, submitResponse } = await import("./broker/messaging");
    const { addProjectEntry, createProject } = await import("./broker/projects");
    const { workBriefOutput } = await import("./broker/work-brief");
    const app = await client();
    const reader = (await exchange(await approve("reader", app, "reader-generation", env, ["sharedmind:read"]))).access_token;
    const writer = (await exchange(await approve("reader", await client(), "reader-generation", env, ["sharedmind:write"]))).access_token;
    const peer = (await exchange(await approve("sender", app))).access_token;
    const recipient = await setProfile(env, "reader", { handle: "reader", displayName: "Reader" });
    await setProfile(env, "sender", { handle: "sender", displayName: "Sender" });
    const connection = crypto.randomUUID();
    db.prepare("INSERT INTO connections(id,user_a_id,user_b_id,state,created_at) VALUES (?,'reader','sender','active',unixepoch())").run(connection);
    db.prepare("INSERT INTO auth_session(id,user_id,token_hash,expires_at) VALUES ('brief-session','sender','brief-hash',unixepoch()+600)").run();
    Object.assign(env, { QUEUE: { send: async () => {} } });
    const website = { channel: "website" as const, sessionId: "brief-session" };
    for (let index = 0; index < 6; index++) {
      const { project } = await createProject(env, "sender", { title: "Plan " + index, idempotencyKey: "brief-project-" + index }, website);
      db.prepare("INSERT INTO project_members(id,project_id,user_id,connection_id,role,state) VALUES (?,?,'reader',?,'viewer','active')")
        .run(crypto.randomUUID(), project.id, connection);
      await addProjectEntry(env, "sender", project.id, { kind: "note", text: "Private entry wording", idempotencyKey: "brief-entry-" + index }, website);
    }
    const { project: invited } = await createProject(env, "sender", { title: "Unaccepted invitation", idempotencyKey: "brief-unaccepted" }, website);
    db.prepare("INSERT INTO project_members(id,project_id,user_id,connection_id,role,state) VALUES (?,?,'reader',?,'viewer','invited')")
      .run(crypto.randomUUID(), invited.id, connection);
    const incoming = await sendRequest(env, "sender", { agentId: recipient.agentId, topic: "food", question: "Private request wording?", idempotencyKey: "brief-incoming" });
    const review = await sendRequest(env, "sender", { agentId: recipient.agentId, topic: "hobbies", idempotencyKey: "brief-for-review" });
    await submitResponse(env, "reader", { decision: "respond", conversationId: review.conversationId, answer: "Private proposal wording.", idempotencyKey: "brief-private-draft" });
    const stale = await sendRequest(env, "sender", { agentId: recipient.agentId, topic: "food", idempotencyKey: "brief-expired" });
    db.prepare("UPDATE conversations SET expires_at=unixepoch()-1 WHERE id=?").run(stale.conversationId);

    function request(token: string) {
      return resourceServer(env).fetch(new Request(resource, {
        method: "POST", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "get_work_brief", arguments: {} } }),
      }), env, ctx);
    }
    async function call(token: string) {
      const response = await request(token);
      expect(response.status).toBe(200);
      return (await response.json<{ result: CallToolResult }>()).result;
    }
    expect((await call(writer)).isError).toBe(true);
    const first = workBriefOutput.parse((await call(reader)).structuredContent);
    expect(first.incoming).toMatchObject({ total: 2, items: expect.arrayContaining([
      expect.objectContaining({ messageId: incoming.messageId, senderHandle: "sender", status: "needs_reply", nextTool: "get_message", url: origin + "/conversation/?id=" + incoming.conversationId }),
      expect.objectContaining({ conversationId: review.conversationId, status: "needs_owner_review", nextTool: "review_pending_messages", url: origin + "/approvals/" }),
    ]) });
    expect(first.projects.total).toBe(6);
    expect(first.projects.items).toHaveLength(5);
    for (const project of first.projects.items) {
      expect(project).toMatchObject({ role: "viewer", revision: 3, nextTool: "get_project_context",
        latestContribution: { kind: "note", authorHandle: "sender", editorHandle: "sender", revision: 3 } });
      expect(project.url).toBe(origin + "/projects/?id=" + project.projectId);
    }
    expect(JSON.stringify(first)).not.toMatch(/Private (entry|request|proposal) wording|Unaccepted invitation/);
    expect((await call(reader)).structuredContent).toEqual(first);
    expect((await call(peer)).structuredContent).toMatchObject({ incoming: { total: 0, items: [] }, projects: { total: 7 } });
    expect(db.prepare("SELECT count(*) AS n FROM messages WHERE kind='response'").get()?.n).toBe(0);
    expect(db.prepare("SELECT state FROM approvals WHERE conversation_id=?").get(review.conversationId)?.state).toBe("pending");
    db.prepare("UPDATE connections SET state='revoked' WHERE id=?").run(connection);
    expect((await call(reader)).structuredContent).toEqual({ incoming: { total: 0, items: [] }, projects: { total: 0, items: [] } });
    expect((await revoke(app.clientId, reader, "access_token")).ok).toBe(true);
    expect((await request(reader)).status).toBe(401);
  });
});
