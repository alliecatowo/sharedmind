import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { DatabaseSync } from "node:sqlite";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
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
      scope: scopes,
      props: { userId, generation },
      metadata: { generation },
      request: {
        clientId: owner.clientId,
        redirectUri,
        resource,
        responseType: "code",
        scope: scopes,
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
    const handle = (await consent.text()).match(/name="handle" value="([^"]+)"/)?.[1];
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
