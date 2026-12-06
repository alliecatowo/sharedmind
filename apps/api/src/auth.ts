import { Hono } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";
import {
  generateRegistrationOptions,
  verifyRegistrationResponse,
  generateAuthenticationOptions,
  verifyAuthenticationResponse,
} from "@simplewebauthn/server";
import { z } from "zod";
import type { Env } from "./env";
import { directoryReviewEpoch, isDirectoryReviewName, isDirectoryReviewer } from "./directory-review";

type C = Context<{ Bindings: Env; Variables: { userId: string } }>;
const sessionCookie = "__Host-sharedmind";
const directoryCookie = "__Host-sharedmind-directory-review";
const directorySessionSeconds = 8 * 3600;
const challengeCookie = "__Host-mind-challenge";
const cookies = {
  path: "/",
  httpOnly: true,
  secure: true,
  sameSite: "Lax" as const,
};
const fail = (message: string) => new HTTPException(400, { message });
const now = () => Math.floor(Date.now() / 1000);
const token = () =>
  Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");
async function digest(value: string) {
  return Buffer.from(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)),
  ).toString("hex");
}
export interface Session {
  id: string;
  username: string;
  sessionId: string;
  created: number;
}
const liveSession = `SELECT u.id,u.username,s.id AS sessionId,s.created_at AS created
  FROM auth_session s JOIN auth_user u ON u.id=s.user_id
  WHERE s.token_hash=? AND s.expires_at>unixepoch()`;

export async function getSession(c: C): Promise<Session | null> {
  const secret = getCookie(c, sessionCookie);
  if (secret?.length === 43) {
    const normal = await c.env.DB.prepare(liveSession).bind(await digest(secret)).first<Session>();
    if (normal && !isDirectoryReviewer(normal.id)) return normal;
  }
  const directorySecret = getCookie(c, directoryCookie);
  if (!directorySecret || directorySecret.length !== 43) return null;
  const epoch = await directoryReviewEpoch(c.env);
  if (!epoch) return null;
  const reviewer = await c.env.DB.prepare(`${liveSession}
    AND EXISTS (SELECT 1 FROM directory_review_accounts r WHERE r.user_id=u.id)`)
    .bind(await digest(epoch + "." + directorySecret)).first<Session>();
  return reviewer && isDirectoryReviewer(reviewer.id) ? reviewer : null;
}

export async function issueDirectoryReviewSession(c: C, userId: string) {
  const epoch = await directoryReviewEpoch(c.env);
  if (!epoch || !isDirectoryReviewer(userId)) {
    throw new HTTPException(401, { message: "Reviewer sign-in is unavailable." });
  }
  const current = await getSession(c);
  if (current && current.id !== userId) {
    throw new HTTPException(409, { message: "Sign out or use a separate browser profile before switching accounts." });
  }
  const secret = token();
  const saved = await c.env.DB.prepare(`INSERT INTO auth_session (id,user_id,token_hash,expires_at)
    SELECT ?1,user_id,?3,unixepoch()+?4 FROM directory_review_accounts WHERE user_id=?2`)
    .bind(crypto.randomUUID(), userId, await digest(epoch + "." + secret), directorySessionSeconds).run();
  if (!saved.meta.changes) {
    throw new HTTPException(401, { message: "Reviewer sign-in is unavailable." });
  }
  setCookie(c, directoryCookie, secret, { ...cookies, maxAge: directorySessionSeconds });
}

async function requireSession(c: C) {
  const session = await getSession(c);
  if (!session)
    throw new HTTPException(401, {
      message: "Sign in to SharedMind to continue.",
    });
  return session;
}
export type ChatGptSessionIdentity = { issuer: string; clientId: string; subjectHash: string };

export async function issueSession(c: C, userId: string, signIn: ChatGptSessionIdentity | "passkey" | "staging-review") {
  if (isDirectoryReviewer(userId)) throw new HTTPException(401, { message: "Use the reviewer sign-in page." });
  const secret = token();
  const id = crypto.randomUUID();
  const credentials = [id, userId, await digest(secret), now() + 14 * 86400] as const;
  if (typeof signIn === "object") {
    const proof = [signIn.issuer, signIn.clientId, signIn.subjectHash] as const;
    const [saved] = await c.env.DB.batch([
      c.env.DB.prepare(`INSERT INTO auth_session(id,user_id,token_hash,expires_at,enrollment_verified_at)
        SELECT ?1,?2,?3,?4,unixepoch() WHERE EXISTS (SELECT 1 FROM auth_chatgpt_identity
          WHERE user_id=?2 AND issuer=?5 AND client_id=?6 AND subject_hash=?7)`)
        .bind(...credentials, ...proof),
      c.env.DB.prepare(`INSERT INTO auth_chatgpt_session(session_id,issuer,client_id,subject_hash)
        SELECT ?,?,?,? WHERE changes()=1`).bind(id, ...proof),
    ]);
    if (!saved?.meta.changes) throw new HTTPException(401, { message: "This sign-in method was removed." });
  } else {
    await c.env.DB.prepare("INSERT INTO auth_session(id,user_id,token_hash,expires_at,enrollment_verified_at) VALUES(?,?,?,?,?)")
      .bind(...credentials, signIn === "passkey" ? now() : null).run();
  }
  setCookie(c, sessionCookie, secret, { ...cookies, maxAge: 14 * 86400 });
}
interface Challenge {
  challenge: string;
  user_id: string;
  username: string;
}
async function issueChallenge(
  c: C,
  kind: string,
  challenge: string,
  userId?: string,
  username?: string,
) {
  const secret = token();
  await c.env.DB.prepare(
    "INSERT INTO auth_challenge(id,kind,challenge,user_id,username,expires_at) VALUES(?,?,?,?,?,?)",
  )
    .bind(
      await digest(secret),
      kind,
      challenge,
      userId ?? null,
      username ?? null,
      now() + 300,
    )
    .run();
  setCookie(c, challengeCookie, secret, { ...cookies, maxAge: 300 });
}
async function consumeChallenge(c: C, kind: string) {
  const secret = getCookie(c, challengeCookie) ?? "";
  deleteCookie(c, challengeCookie, cookies);
  const result = await c.env.DB.prepare(
    "DELETE FROM auth_challenge WHERE id=? AND kind=? AND expires_at>unixepoch() RETURNING challenge,user_id,username",
  )
    .bind(await digest(secret), kind)
    .first<Challenge>();
  if (!result) throw fail("Passkey request expired. Start again.");
  return result;
}
function registrationOptions(c: C, userId: string, username: string, existing: { id: string }[] = []) {
  return generateRegistrationOptions({
    rpName: "SharedMind",
    rpID: new URL(c.env.ORIGIN).hostname,
    userID: new TextEncoder().encode(userId),
    userName: username,
    attestationType: "none",
    supportedAlgorithmIDs: [-7, -257],
    authenticatorSelection: { residentKey: "required", userVerification: "required" },
    excludeCredentials: existing,
  });
}

async function verifyPasskey(c: C, challenge: string, credential: Parameters<typeof verifyRegistrationResponse>[0]["response"]) {
  const verified = await verifyRegistrationResponse({
    response: credential,
    expectedChallenge: challenge,
    expectedOrigin: c.env.ORIGIN,
    expectedRPID: new URL(c.env.ORIGIN).hostname,
    requireUserVerification: true,
    supportedAlgorithmIDs: [-7, -257],
  }).catch(() => null);
  if (!verified?.verified) throw fail("The passkey registration could not be verified.");
  return verified.registrationInfo.credential;
}

const enrollmentSession = `id=?1 AND user_id=?2 AND expires_at>unixepoch()
  AND enrollment_verified_at BETWEEN unixepoch()-300 AND unixepoch()`;
const reauthenticate = () => new HTTPException(403, { message: "Sign in again to add a passkey." });

async function enrollmentOwner(c: C) {
  const session = await requireSession(c);
  if (isDirectoryReviewer(session.id) || ["reviewer-alpha", "reviewer-beta", "probe-alpha", "probe-beta"].includes(session.id)) {
    throw new HTTPException(403, { message: "Passkey enrollment is unavailable on demo accounts." });
  }
  return session;
}

export async function verifyRegistrationCheck(c: C, response?: string) {
  if (!c.env.TURNSTILE_SECRET) {
    if (c.env.ENVIRONMENT === "production")
      throw new HTTPException(503, {
        message: "Registration is temporarily unavailable.",
      });
    return;
  }
  if (!response) throw fail("Complete the registration check.");
  const result = await fetch(
    "https://challenges.cloudflare.com/turnstile/v0/siteverify",
    {
      method: "POST",
      body: new URLSearchParams({ secret: c.env.TURNSTILE_SECRET, response }),
    },
  );
  const verdict = await result.json<{ success: boolean; hostname?: string }>();
  if (!verdict.success || verdict.hostname !== new URL(c.env.ORIGIN).hostname)
    throw fail("Registration check expired. Try again.");
}
export function authRoutes(
  disconnect: (env: Env, userId: string) => Promise<void>,
  remove: (env: Env, userId: string) => Promise<void>,
) {
  const app = new Hono<{ Bindings: Env; Variables: { userId: string } }>();
  app.get("/config", (c) =>
    c.json({ turnstileSiteKey: c.env.TURNSTILE_SITE_KEY ?? null }),
  );
  app.get("/session", async (c) => {
    const s = await getSession(c);
    return c.json({ user: s ? { id: s.id, username: s.username } : null });
  });
  app.post("/register/options", async (c) => {
    const { username, turnstileToken } = z
      .object({
        username: z.string().regex(/^[a-zA-Z0-9_-]{3,32}$/),
        turnstileToken: z.string().max(2048).nullish(),
      })
      .parse(await c.req.json());
    await verifyRegistrationCheck(c, turnstileToken ?? undefined);
    if (
      isDirectoryReviewName(username) ||
      await c.env.DB.prepare("SELECT id FROM auth_user WHERE username=?")
        .bind(username)
        .first()
    )
      throw new HTTPException(409, { message: "Choose another account name." });
    const id = crypto.randomUUID();
    const options = await registrationOptions(c, id, username);
    await issueChallenge(c, "register", options.challenge, id, username);
    return c.json(options);
  });
  app.post("/register/verify", async (c) => {
    const challenge = await consumeChallenge(c, "register");
    if (isDirectoryReviewName(challenge.username)) {
      throw new HTTPException(409, { message: "Choose another account name." });
    }
    const { credential } = await c.req.json();
    const key = await verifyPasskey(c, challenge.challenge, credential);
    try {
      await c.env.DB.batch([
        c.env.DB.prepare("INSERT INTO auth_user(id,username) VALUES(?,?)").bind(
          challenge.user_id,
          challenge.username,
        ),
        c.env.DB.prepare(
          "INSERT INTO auth_passkey(id,user_id,public_key,counter) VALUES(?,?,?,?)",
        ).bind(
          key.id,
          challenge.user_id,
          Buffer.from(key.publicKey).toString("base64"),
          key.counter,
        ),
      ]);
    } catch (e) {
      if (String(e).includes("UNIQUE"))
        throw new HTTPException(409, {
          message: "This account name or passkey is already registered.",
        });
      throw e;
    }
    await issueSession(c, challenge.user_id, "passkey");
    return c.json(
      { user: { id: challenge.user_id, username: challenge.username } },
      201,
    );
  });
  app.get("/passkeys", async c => {
    const owner = await enrollmentOwner(c);
    const status = await c.env.DB.prepare(`SELECT
      (SELECT count(*) FROM auth_passkey WHERE user_id=?2) AS count,
      EXISTS(SELECT 1 FROM auth_session WHERE ${enrollmentSession}) AS canEnroll`)
      .bind(owner.sessionId, owner.id).first<{ count: number; canEnroll: number }>();
    return c.json({ count: status!.count, canEnroll: Boolean(status!.canEnroll) });
  });
  app.post("/passkeys/options", async c => {
    const owner = await enrollmentOwner(c);
    const existing = await c.env.DB.prepare("SELECT id FROM auth_passkey WHERE user_id=?").bind(owner.id).all<{ id: string }>();
    const options = await registrationOptions(c, owner.id, owner.username, existing.results);
    const start = await c.env.DB.prepare(`UPDATE auth_session SET enrollment_challenge=?3 WHERE ${enrollmentSession}`)
      .bind(owner.sessionId, owner.id, options.challenge).run();
    if (!start.meta.changes) throw reauthenticate();
    return c.json(options);
  });
  app.post("/passkeys/verify", async c => {
    const owner = await enrollmentOwner(c);
    const live = await c.env.DB.prepare(`SELECT enrollment_challenge FROM auth_session WHERE ${enrollmentSession}`)
      .bind(owner.sessionId, owner.id).first<{ enrollment_challenge: string | null }>();
    if (!live) throw reauthenticate();
    if (!live.enrollment_challenge) throw fail("Start a new passkey request in this session.");
    const { credential } = await c.req.json();
    const key = await verifyPasskey(c, live.enrollment_challenge, credential);
    // The assertion may finish after sign-out, expiry, or a new ceremony. Consume
    // the exact challenge and insert its credential in one database transaction.
    const [consumed, inserted] = await c.env.DB.batch([
      c.env.DB.prepare(`UPDATE auth_session SET enrollment_challenge=NULL
        WHERE ${enrollmentSession} AND enrollment_challenge=?3`).bind(owner.sessionId, owner.id, live.enrollment_challenge),
      c.env.DB.prepare(`INSERT INTO auth_passkey(id,user_id,public_key,counter)
        SELECT ?,?,?,? WHERE changes()=1 ON CONFLICT(id) DO NOTHING`)
        .bind(key.id, owner.id, Buffer.from(key.publicKey).toString("base64"), key.counter),
    ]);
    if (!consumed?.meta.changes) throw fail("Passkey request expired. Start again.");
    if (!inserted?.meta.changes) throw new HTTPException(409, { message: "This passkey is already registered." });
    return c.json({ ok: true });
  });
  app.post("/login/options", async (c) => {
    const options = await generateAuthenticationOptions({
      rpID: new URL(c.env.ORIGIN).hostname,
      userVerification: "required",
    });
    await issueChallenge(c, "login", options.challenge);
    return c.json(options);
  });
  app.post("/login/verify", async (c) => {
    const challenge = await consumeChallenge(c, "login");
    const { credential } = await c.req.json();
    if (typeof credential?.id !== "string")
      throw fail("Select a registered passkey.");
    const key = await c.env.DB.prepare(
      "SELECT k.*,u.username FROM auth_passkey k JOIN auth_user u ON u.id=k.user_id WHERE k.id=?",
    )
      .bind(credential.id)
      .first<{
        id: string;
        user_id: string;
        username: string;
        public_key: string;
        counter: number;
      }>();
    const verified =
      key &&
      (await verifyAuthenticationResponse({
        response: credential,
        expectedChallenge: challenge.challenge,
        expectedOrigin: c.env.ORIGIN,
        expectedRPID: new URL(c.env.ORIGIN).hostname,
        credential: {
          id: key.id,
          counter: key.counter,
          publicKey: new Uint8Array(Buffer.from(key.public_key, "base64")),
        },
        requireUserVerification: true,
      }).catch(() => null));
    if (!key || !verified?.verified)
      throw new HTTPException(401, {
        message: "Sign-in could not be verified.",
      });
    const update = await c.env.DB.prepare(
      "UPDATE auth_passkey SET counter=? WHERE id=? AND counter=?",
    )
      .bind(verified.authenticationInfo.newCounter, key.id, key.counter)
      .run();
    if (!update.meta.changes) throw fail("Sign-in was superseded. Try again.");
    await issueSession(c, key.user_id, "passkey");
    return c.json({ user: { id: key.user_id, username: key.username } });
  });
  app.post("/logout", async (c) => {
    const s = await getSession(c);
    if (s)
      await c.env.DB.prepare("DELETE FROM auth_session WHERE id=?")
        .bind(s.sessionId)
        .run();
    deleteCookie(c, sessionCookie, cookies);
    deleteCookie(c, directoryCookie, cookies);
    return c.json({ ok: true });
  });
  app.get("/sessions", async (c) => {
    const s = await requireSession(c);
    const rows = await c.env.DB.prepare(
      "SELECT id,created_at,expires_at FROM auth_session WHERE user_id=? AND expires_at>unixepoch() ORDER BY created_at DESC",
    )
      .bind(s.id)
      .all<{ id: string; created_at: number; expires_at: number }>();
    return c.json({
      sessions: rows.results.map((r) => ({
        id: r.id,
        current: r.id === s.sessionId,
        createdAt: new Date(r.created_at * 1000).toISOString(),
        expiresAt: new Date(r.expires_at * 1000).toISOString(),
      })),
    });
  });
  app.post("/sessions/revoke", async (c) => {
    const s = await requireSession(c);
    const { id } = z.object({ id: z.uuid() }).parse(await c.req.json());
    await c.env.DB.prepare("DELETE FROM auth_session WHERE user_id=? AND id=?")
      .bind(s.id, id)
      .run();
    if (id === s.sessionId) {
      deleteCookie(c, sessionCookie, cookies);
      deleteCookie(c, directoryCookie, cookies);
    }
    return c.json({ ok: true });
  });
  app.post("/disconnect", async (c) => {
    await disconnect(c.env, (await requireSession(c)).id);
    return c.json({ ok: true });
  });
  app.post("/delete", async (c) => {
    const s = await requireSession(c);
    if (isDirectoryReviewer(s.id)) {
      throw new HTTPException(403, { message: "The prepared directory demo account cannot be deleted." });
    }
    const { confirmation } = await c.req.json();
    if (s.created < now() - 300)
      throw new HTTPException(403, {
        message: "Sign in again before deleting your account.",
      });
    if (confirmation !== s.username)
      throw fail("Enter your account name to confirm deletion.");
    await disconnect(c.env, s.id);
    await remove(c.env, s.id);
    await c.env.DB.prepare("DELETE FROM auth_user WHERE id=?").bind(s.id).run();
    deleteCookie(c, sessionCookie, cookies);
    return c.json({ ok: true });
  });
  return app;
}
