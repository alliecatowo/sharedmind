import {
  AuthorizationError,
  OAuthAuthorizationServer,
  OAuthError,
  type ValidatedAccessToken,
} from "@cloudflare/workers-oauth-provider";
import type { Context } from "hono";
import type { Env } from "./env";
import { getSession } from "./auth";
import { directoryOAuthCallback, directoryOAuthReturn, directoryReviewEnabled, directoryReviewEpoch,
  directoryReviewGenerationAllowed, isDirectoryReviewer } from "./directory-review";
import { consistentGrantStore, findGrantState } from "./oauth-grant-store";
import {
  allowAccessToken,
  fenceToken,
  hashOAuthToken,
  knownToken,
  rememberTokenExchange,
  type TokenOwner,
  type TokenRecord,
} from "./token-ledger";

export const scopes = [
  "sharedmind:read",
  "sharedmind:write",
  "sharedmind:events",
];
export type Principal = { userId: string; generation: string };
export type AuthenticatedPrincipal = Principal & { tokenHash: string };
export const tokenEndpointPath = "/oauth/token";
const ttl = 30 * 86400;
const chatCallback = "https://chatgpt.com/connector_platform_oauth_redirect";
export function authorization(
  env: Pick<Env, "ORIGIN" | "ENVIRONMENT">,
  onExchange?: (owner: TokenOwner) => void,
) {
  const redirectAllowed = (uri: unknown) =>
    uri === chatCallback ||
    (env.ENVIRONMENT === "production" && uri === directoryOAuthCallback) ||
    (env.ENVIRONMENT === "development" &&
      uri === "http://localhost:7777/callback");
  return new OAuthAuthorizationServer<Env>({
    issuer: env.ORIGIN,
    resources: [env.ORIGIN + "/mcp"],
    scopesSupported: [...scopes, "offline_access"],
    tokenEndpoint: tokenEndpointPath,
    clientRegistrationEndpoint: "/oauth/register",
    accessTokenTTL: 900,
    refreshTokenTTL: ttl,
    clientIdMetadataDocumentEnabled: false,
    onError: () => undefined,
    clientRegistrationCallback: ({ clientMetadata }) => {
      const uris = clientMetadata.redirect_uris;
      if (
        !Array.isArray(uris) ||
        !uris.length ||
        uris.some((uri) => !redirectAllowed(uri))
      )
        return {
          description: "Use the exact registered ChatGPT redirect URI.",
        };
    },
    tokenExchangeCallback: async ({
      props,
      env: bindings,
      userId,
      clientId,
      grantId,
      subjectClientId,
    }) => {
      const p = props as Principal;
      if (
        p?.userId !== userId ||
        clientId !== subjectClientId ||
        typeof p.generation !== "string" ||
        !(await bindingExists(bindings, userId, p.generation))
      ) {
        throw new OAuthError("invalid_grant", {
          description: "Reconnect the SharedMind account.",
        });
      }
      onExchange?.({
        userId,
        generation: p.generation,
        providerGrantId: grantId,
        clientId,
      });
    },
  });
}
export async function bindingExists(
  env: Pick<Env, "DB" | "ENVIRONMENT" | "ORIGIN" | "CONTENT_KEY" | "AUTH_LIMITER"
    | "DIRECTORY_REVIEW_ENABLED" | "DIRECTORY_REVIEW_PASSWORD_A" | "DIRECTORY_REVIEW_PASSWORD_B">,
  userId: string,
  generation: string,
) {
  if (!await directoryReviewGenerationAllowed(env, userId, generation)) return false;
  return Boolean(
    await env.DB.prepare(
      "SELECT 1 FROM oauth_binding WHERE user_id=? AND generation=? AND expires_at>unixepoch()",
    )
      .bind(userId, generation)
      .first(),
  );
}
export async function grantIsLive(
  env: Pick<Env, "DB" | "ORIGIN" | "ENVIRONMENT" | "OAUTH_KV" | "CONTENT_KEY" | "AUTH_LIMITER"
    | "DIRECTORY_REVIEW_ENABLED" | "DIRECTORY_REVIEW_PASSWORD_A" | "DIRECTORY_REVIEW_PASSWORD_B">,
  userId: string,
  generation: string,
) {
  if (!(await bindingExists(env, userId, generation))) return false;
  const state = await findGrantState(env.DB, userId, generation);
  if (state)
    return Boolean(state.active) && bindingExists(env, userId, generation);
  const helpers = authorization(env).getOAuthApi(
    consistentGrantStore(env as Env),
  );
  let cursor: string | undefined;
  do {
    const page = await helpers.listUserGrants(userId, { limit: 100, cursor });
    if (page.items.some((item) => item.metadata?.generation === generation))
      return bindingExists(env, userId, generation);
    cursor = page.cursor;
  } while (cursor);
  return false;
}

// The only format assumption is the namespace layout of the pinned Cloudflare
// provider. A reference is a lookup hint, never a source of token ownership.
function providerReference(token: string) {
  const match =
    /^([A-Za-z0-9_-]{1,128}):([A-Za-z0-9_-]{16}):[A-Za-z0-9_-]{32}$/.exec(
      token,
    );
  return match ? { userId: match[1], providerGrantId: match[2] } : null;
}

function accessRecord(
  token: string,
  hash: string,
  result: ValidatedAccessToken<Principal>,
): TokenRecord | null {
  const reference = providerReference(token);
  if (
    !reference ||
    reference.userId !== result.userId ||
    result.props?.userId !== result.userId ||
    typeof result.props.generation !== "string"
  )
    return null;
  return {
    ...reference,
    generation: result.props.generation,
    clientId: result.clientId,
    expiresAt: result.expiresAt,
    kind: "access",
    hash,
  };
}

export async function validateMcpToken(
  env: Env,
  resource: string,
  token: string,
) {
  const result = await authorization(env).validateToken<Principal>(
    resource,
    token,
    env,
  );
  if (!result) return null;
  const record = accessRecord(token, await hashOAuthToken(token), result);
  return record && await directoryReviewGenerationAllowed(env, record.userId, record.generation)
    && (await allowAccessToken(env.DB, record))
    ? { ...result, props: { ...result.props, tokenHash: record.hash } }
    : null;
}

function tokenEndpointError(
  code: "temporarily_unavailable" | "invalid_grant",
  headers?: Headers,
) {
  const resultHeaders = new Headers(headers);
  resultHeaders.delete("Content-Length");
  resultHeaders.set("Content-Type", "application/json");
  resultHeaders.set("Cache-Control", "no-store");
  resultHeaders.set("Pragma", "no-cache");
  if (code === "temporarily_unavailable") resultHeaders.set("Retry-After", "1");
  return new Response(JSON.stringify({ error: code }), {
    status: code === "invalid_grant" ? 400 : 503,
    headers: resultHeaders,
  });
}

// Used only after a successful provider response, which authenticates the
// client even when a revocation has an unknown token. Supported client auth is
// none, client_secret_post, and client_secret_basic.
function revocationClientId(req: Request, form: FormData) {
  const basic = /^Basic[ \t]+(\S+)$/i.exec(
    req.headers.get("Authorization")?.trim() ?? "",
  );
  if (basic) {
    const credentials = atob(basic[1]);
    const separator = credentials.indexOf(":");
    return decodeURIComponent(
      credentials.slice(0, separator).replace(/\+/g, " "),
    );
  }
  const clientId = form.get("client_id");
  return typeof clientId === "string" && clientId ? clientId : null;
}

type ProviderGrant = {
  id: string;
  clientId: string;
  userId: string;
  expiresAt?: number;
  metadata?: { generation?: string };
};

function deferRevocation(env: Env, grantKey: string) {
  const deletes = new Set<string>();
  let grant: ProviderGrant | null = null;
  const namespace = new Proxy(env.OAUTH_KV, {
    get(target, property) {
      if (property === "delete")
        return async (key: string) => {
          deletes.add(key);
        };
      if (property === "get")
        return async (...args: [string | string[], unknown?]) => {
          const value: unknown = await Reflect.apply(target.get, target, args);
          if (args[0] === grantKey && value && typeof value === "object")
            grant = value as ProviderGrant;
          return value;
        };
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  return { env: { ...env, OAUTH_KV: namespace }, deletes, grant: () => grant };
}

async function revokeTokenRequest(
  req: Request,
  env: Env,
  ctx: ExecutionContext,
  form: FormData,
  token: string,
) {
  const server = authorization(env);
  const reference = providerReference(token);
  if (!reference) return server.fetch(req, env, ctx);
  const hash = await hashOAuthToken(token);
  const grantKey = `grant:${reference.userId}:${reference.providerGrantId}`;
  const accessKey = `token:${reference.userId}:${reference.providerGrantId}:${hash}`;
  const deferred = deferRevocation(env, grantKey);
  try {
    const response = await server.fetch(req, deferred.env, ctx);
    if (!response.ok) return response;
    const client = revocationClientId(req, form);
    if (!client)
      return tokenEndpointError("temporarily_unavailable", response.headers);
    let record = await knownToken(env.DB, hash, client);
    if (!record && deferred.deletes.has(grantKey)) {
      // The provider checked the exact refresh token and client before queuing
      // this grant deletion. Use the metadata returned by that same KV read for
      // authorizations created before the ledger was installed.
      const grant = deferred.grant();
      const generation = grant?.metadata?.generation;
      if (
        grant?.id === reference.providerGrantId &&
        grant.userId === reference.userId &&
        grant.clientId === client &&
        typeof generation === "string"
      ) {
        record = {
          ...reference,
          hash,
          clientId: client,
          generation,
          kind: "refresh",
          expiresAt: grant.expiresAt ?? Number.MAX_SAFE_INTEGER,
        };
      }
    }
    if (
      !record &&
      deferred.deletes.has(accessKey) &&
      !deferred.deletes.has(grantKey)
    ) {
      const result = await server.validateToken<Principal>(
        env.ORIGIN + "/mcp",
        token,
        env,
      );
      if (result?.clientId === client)
        record = accessRecord(token, hash, result);
    }
    if (record) await fenceToken(env.DB, record);

    // The D1 fence precedes KV cleanup so a failed D1 write is safely
    // retryable. A stale KV read can miss a current token the ledger knows.
    const cleanup = [...deferred.deletes].map((key) =>
      env.OAUTH_KV.delete(key),
    );
    if (record?.kind === "refresh" && !deferred.deletes.has(grantKey)) {
      cleanup.push(
        server
          .getOAuthApi(env)
          .revokeGrant(record.providerGrantId, record.userId),
      );
    }
    if (record?.kind === "access" && !deferred.deletes.has(accessKey))
      cleanup.push(env.OAUTH_KV.delete(accessKey));
    if (cleanup.length) ctx.waitUntil(Promise.allSettled(cleanup));
    return response;
  } catch {
    return tokenEndpointError("temporarily_unavailable");
  }
}

export async function serveTokenEndpoint(
  req: Request,
  bindings: Env,
  ctx: ExecutionContext,
) {
  const env = consistentGrantStore(bindings);
  const mediaType = req.headers
    .get("Content-Type")
    ?.split(";")[0]
    .trim()
    .toLowerCase();
  if (
    req.method !== "POST" ||
    mediaType !== "application/x-www-form-urlencoded"
  )
    return authorization(env).fetch(req, env, ctx);
  const form = await req
    .clone()
    .formData()
    .catch(() => null);
  if (!form) return authorization(env).fetch(req, env, ctx);
  const revocation = form.get("token");
  if (!form.get("grant_type") && typeof revocation === "string" && revocation)
    return revokeTokenRequest(req, env, ctx, form, revocation);

  let owner: TokenOwner | undefined;
  try {
    const response = await authorization(env, (confirmed) => {
      owner = confirmed;
    }).fetch(req, env, ctx);
    if (!response.ok) return response;
    if (!owner)
      return tokenEndpointError("temporarily_unavailable", response.headers);
    const tokens = await response.clone().json<{
      access_token: string;
      refresh_token?: string;
      expires_in: number;
    }>();
    if (
      typeof tokens.access_token !== "string" ||
      !Number.isInteger(tokens.expires_in)
    )
      return tokenEndpointError("temporarily_unavailable", response.headers);
    const refresh = form.get("refresh_token");
    const committed = await rememberTokenExchange(env.DB, owner, {
      access: tokens.access_token,
      accessExpiresAt: Math.floor(Date.now() / 1_000) + tokens.expires_in,
      refresh: tokens.refresh_token ?? null,
      presentedRefresh:
        form.get("grant_type") === "refresh_token" &&
        typeof refresh === "string"
          ? refresh
          : null,
    });
    return committed
      ? response
      : tokenEndpointError("invalid_grant", response.headers);
  } catch {
    return tokenEndpointError("temporarily_unavailable");
  }
}
export async function revokeGrants(
  env: Env,
  userId: string,
  generation: string,
) {
  const oauth = authorization(env).getOAuthApi(consistentGrantStore(env));
  const state = await findGrantState(env.DB, userId, generation);
  if (state) {
    await oauth.revokeGrant(state.provider_grant_id, userId);
    return;
  }
  let cursor: string | undefined;
  do {
    const page = await oauth.listUserGrants(userId, { cursor, limit: 100 });
    for (const grant of page.items)
      if (grant.metadata?.generation === generation)
        await oauth.revokeGrant(grant.id, userId);
    cursor = page.cursor;
  } while (cursor);
}
const escapeHtml = (v: string) =>
  v.replace(/[<>&"']/g, (c) => "&#" + c.charCodeAt(0) + ";");
const scopeLabels: Record<string, string> = {
  "sharedmind:read":
    "Read your profile, connections, permitted conversations, assistant-enabled notes, shared projects and private project review points",
  "sharedmind:write":
    "Create invitations, exchange messages under your disclosure rules, and update notes, project contributions and your saved places",
  "sharedmind:events":
    "Receive signed notifications for incoming requests, replies and changes to projects you follow",
  offline_access: "Keep your Work task connected while you are away",
};
export async function authorize(
  c: Context<{ Bindings: Env; Variables: { userId: string } }>,
) {
  const req = c.req.raw;
  const oauth = authorization(c.env).getOAuthApi(consistentGrantStore(c.env));
  const session = await getSession(c);
  if (!session) {
    const redirect = new URL(req.url).searchParams.getAll("redirect_uri");
    const next = "/authorize" + new URL(req.url).search;
    const reviewerReturn = req.method === "GET" && directoryReviewEnabled(c.env)
      && redirect.length === 1 && redirect[0] === directoryOAuthCallback
      ? directoryOAuthReturn(next, c.env.ORIGIN) : null;
    if (reviewerReturn) {
      const continuation = escapeHtml(encodeURIComponent(reviewerReturn));
      c.header("Cache-Control", "no-store");
      c.header("X-Robots-Tag", "noindex, nofollow");
      return c.html(`<!doctype html><html lang="en"><meta charset="utf-8">
        <meta name="viewport" content="width=device-width,initial-scale=1"><title>Connect to SharedMind</title>
        <style>body{color:#192925;background:#f5f6f1;font:17px/1.6 system-ui,sans-serif;margin:auto;padding:7vh 24px;max-width:520px}h1{line-height:1.13}a{color:#143d31}a.primary{display:inline-block;color:white;background:#143d31;padding:8px 14px;border-radius:8px;text-decoration:none}summary{cursor:pointer}</style>
        <main><h1>Connect to SharedMind</h1><p>Sign in to choose the account you want to connect.</p>
        <p><a class="primary" href="/login/?next=${continuation}">Sign in with a passkey</a></p>
        <p><a href="/register/?next=${continuation}">Create an account</a></p>
        <details><summary>Directory reviewer sign-in</summary><p><a href="/reviewer?next=${continuation}">Open reviewer sign-in</a></p></details>
        </main>`);
    }
    return c.redirect("/login/?next=" + encodeURIComponent(next), 303);
  }
  try {
    if (req.method === "GET") {
      const request = await oauth.parseAuthRequest(req);
      if (
        !request.codeChallenge ||
        request.codeChallengeMethod !== "S256" ||
        request.scope.some((s) => !Object.hasOwn(scopeLabels, s))
      )
        return c.text("Use S256 PKCE and supported permission scopes.", 400);
      if (!request.scope.length) request.scope = [...scopes];
      const details = await oauth.describeConsent(request);
      const consent = await oauth.beginConsent(request);
      const h = escapeHtml;
      consent.headers.set("Content-Type", "text/html; charset=utf-8");
      consent.headers.set("Cache-Control", "no-store");
      const html = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Connect to SharedMind</title><style>body{color:#192925;background:#f5f6f1;font:17px/1.6 system-ui;margin:auto;padding:7vh 24px;max-width:520px}h1{line-height:1.13}button{padding:12px 20px;font:inherit;border:1px solid #54665e;border-radius:8px;background:white;margin:8px 8px 0 0;cursor:pointer}button:first-of-type{background:#143d31;color:white}li{margin:8px 0}</style><main><strong>SharedMind</strong><h1>Connect ${h(details.clientName)}?</h1><p>You’re signed in as <b>${h(session.username)}</b>. Continuing sends authorization to <b>${h(details.redirectHost)}</b>.</p><ul>${request.scope.map((s) => "<li>" + h(scopeLabels[s]) + "</li>").join("")}</ul><p>A client that supports renewal can keep these permissions for up to 30 days. You can disconnect it sooner in <a href="/settings/">Settings</a>.</p><form method="post"><input type="hidden" name="handle" value="${h(consent.handle)}"><input type="hidden" name="subject" value="${h(session.id)}"><button name="decision" value="approve">Allow connection</button><button name="decision" value="deny">Decline</button></form></main></html>`;
      return new Response(html, { headers: consent.headers });
    }
    if (req.headers.get("Origin") !== c.env.ORIGIN)
      return c.text("Open the consent screen again.", 403);
    const form = await req.formData();
    if (form.get("subject") !== session.id)
      return c.text("Your account changed. Restart authorization.", 400);
    const handle = String(form.get("handle") ?? "");
    if (form.get("decision") !== "approve") {
      const denied = await oauth.denyConsent(req, handle);
      return new Response(null, { status: 303, headers: denied.headers });
    }
    const approved = await oauth.approveConsent(req, handle);
    let generation: string = crypto.randomUUID();
    if (isDirectoryReviewer(session.id)) {
      const epoch = await directoryReviewEpoch(c.env);
      if (!epoch) return c.text("Reviewer sign-in is unavailable.", 401);
      generation = "directory-review." + epoch + "." + generation;
    }
    const { redirectTo } = await oauth.completeAuthorization({
      request: approved.request,
      userId: session.id,
      scope: approved.request.scope,
      metadata: { generation },
      props: { userId: session.id, generation },
    });
    const binding = await c.env.DB.prepare(`
      INSERT INTO oauth_binding(user_id,generation,expires_at)
      SELECT user_id,?,unixepoch()+? FROM auth_session
      WHERE id=? AND user_id=? AND expires_at>unixepoch()
      ON CONFLICT(user_id) DO UPDATE SET generation=excluded.generation,
        authorized_at=unixepoch(),expires_at=excluded.expires_at
    `)
      .bind(generation, ttl, session.sessionId, session.id)
      .run();
    if (!binding.meta.changes) {
      // Never return an authorization code after this browser session ended.
      await revokeGrants(c.env, session.id, generation).catch(() => undefined);
      return c.text("Sign in again before connecting SharedMind.", 401);
    }
    approved.headers.set("Location", redirectTo);
    return new Response(null, { status: 303, headers: approved.headers });
  } catch (e) {
    if (e instanceof AuthorizationError && e.redirectTo)
      return c.redirect(e.redirectTo, 302);
    if (
      e instanceof AuthorizationError ||
      e instanceof OAuthError ||
      e instanceof TypeError
    )
      return c.text(
        "Authorization request expired or invalid. Reconnect from ChatGPT.",
        400,
      );
    throw e;
  }
}
