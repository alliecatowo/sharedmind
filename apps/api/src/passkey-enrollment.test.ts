import { createHash, generateKeyPairSync, randomBytes, randomUUID, sign } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { isoCBOR } from "@simplewebauthn/server/helpers";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { authRoutes, issueDirectoryReviewSession } from "./auth";
import type { Env } from "./env";
import { sqliteBinding } from "./sqlite-test-binding";

const origin = "https://accounts.sharedmind.test";
const rpId = new URL(origin).hostname;
const owner = randomUUID();
const peer = randomUUID();
const reviewer = "directory-review-synthetic-alpha";
const app = new Hono<{ Bindings: Env; Variables: { userId: string } }>();
app.route("/api/auth", authRoutes(async () => {}, async () => {}));
app.get("/directory-fixture", async c => {
  await issueDirectoryReviewSession(c, reviewer);
  return c.body(null);
});
const migrations = new URL("../migrations/", import.meta.url);
const sha256 = (data: string | Buffer) => createHash("sha256").update(data).digest();
let db: DatabaseSync;
let env: Env;

beforeEach(() => {
  db = new DatabaseSync(":memory:");
  for (const file of readdirSync(migrations).filter(f => f.endsWith(".sql")).sort()) {
    db.exec(readFileSync(new URL(file, migrations), "utf8"));
  }
  const add = db.prepare("INSERT INTO auth_user(id,username) VALUES (?,?)");
  add.run(owner, "rowan");
  add.run(peer, "birch");
  env = { DB: sqliteBinding(db), ORIGIN: origin, ENVIRONMENT: "development" } as Env;
});
afterEach(() => db.close());

function session(userId: string, age = 0) {
  const secret = randomBytes(32).toString("base64url");
  const id = randomUUID();
  db.prepare(`INSERT INTO auth_session(id,user_id,token_hash,created_at,enrollment_verified_at,expires_at)
    VALUES (?,?,?,unixepoch()-?,unixepoch()-?,unixepoch()+86400)`).run(id, userId, sha256(secret).toString("hex"), age, age);
  return { id, cookie: "__Host-sharedmind=" + secret };
}

function request(path: string, cookie = "", body?: object) {
  return app.request(origin + "/api/auth/" + path, {
    method: body ? "POST" : "GET",
    headers: { Cookie: cookie, Origin: origin, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  }, env);
}
async function ceremony(path: string, cookie: string) {
  const response = await request(path + "/options", cookie, {});
  expect(response.status).toBe(200);
  const options = await response.json() as {
    challenge: string; rp: { id: string }; user: { id: string; name: string };
    excludeCredentials: Array<{ id: string }>;
  };
  const challengeCookie = response.headers.getSetCookie()[0]?.split(";")[0];
  if (path === "login") expect(challengeCookie).toBeTruthy();
  return { ...options, challengeCookie };
}

// Exercise the real WebAuthn verifier with a generated ES256 credential. A none
// attestation carries the credential public key; login proves possession.
function device() {
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const jwk = publicKey.export({ format: "jwk" });
  const key = isoCBOR.encode(new Map<number, number | Uint8Array>([
    [1, 2], [3, -7], [-1, 1], [-2, Buffer.from(jwk.x!, "base64url")], [-3, Buffer.from(jwk.y!, "base64url")],
  ]));
  const rawId = randomBytes(32);
  const id = rawId.toString("base64url");
  const envelope = { id, rawId: id, type: "public-key", clientExtensionResults: {} };
  return {
    id,
    register(challenge: string, clientOrigin = origin, domain = rpId, flags = 0x45) {
      const clientDataJSON = Buffer.from(JSON.stringify({ type: "webauthn.create", challenge, origin: clientOrigin })).toString("base64url");
      const length = Buffer.alloc(2);
      length.writeUInt16BE(rawId.length);
      const authData = Buffer.concat([sha256(domain), Buffer.from([flags]), Buffer.alloc(4), Buffer.alloc(16), length, rawId, key]);
      const attestation = isoCBOR.encode(new Map<string, string | Uint8Array | Map<string, never>>([
        ["fmt", "none"], ["authData", authData], ["attStmt", new Map<string, never>()],
      ]));
      return { ...envelope, response: { clientDataJSON, attestationObject: Buffer.from(attestation).toString("base64url") } };
    },
    authenticate(challenge: string) {
      const json = Buffer.from(JSON.stringify({ type: "webauthn.get", challenge, origin }));
      const authenticatorData = Buffer.concat([sha256(rpId), Buffer.from([0x05, 0, 0, 0, 1])]);
      const signature = sign("sha256", Buffer.concat([authenticatorData, sha256(json)]), privateKey);
      return { ...envelope, response: { authenticatorData: authenticatorData.toString("base64url"),
        clientDataJSON: json.toString("base64url"), signature: signature.toString("base64url") } };
    },
  };
}

function keyOwners() {
  return db.prepare("SELECT id,user_id FROM auth_passkey ORDER BY id").all();
}

describe("existing-account passkey enrollment", () => {
  it("adds a first passkey to an existing provider account, authenticates it, and keeps both keys when adding another", async () => {
    const auth = session(owner);
    db.prepare("INSERT INTO auth_chatgpt_identity VALUES ('https://github.com','test-client','test-subject',?)").run(owner);
    db.prepare("INSERT INTO auth_chatgpt_session VALUES (?,'https://github.com','test-client','test-subject')").run(auth.id);
    expect(await (await request("passkeys", auth.cookie)).json()).toMatchObject({ count: 0, canEnroll: true });
    const first = await ceremony("passkeys", auth.cookie);
    expect(first.rp.id).toBe(rpId);
    expect(Buffer.from(first.user.id, "base64url").toString()).toBe(owner);
    expect(first.user.name).toBe("rowan");

    const primary = device();
    const save = () => request("passkeys/verify", auth.cookie, { credential: primary.register(first.challenge) });
    expect(await (await save()).json()).toEqual({ ok: true });
    expect(keyOwners()).toEqual([{ id: primary.id, user_id: owner }]);
    expect((await save()).ok).toBe(false);
    expect(db.prepare("SELECT count(*) AS n FROM auth_user").get()?.n).toBe(2);
    expect(db.prepare("SELECT count(*) AS n FROM auth_session").get()?.n).toBe(1);

    const login = await ceremony("login", "");
    const signedIn = await request("login/verify", login.challengeCookie, { credential: primary.authenticate(login.challenge) });
    expect(await signedIn.json()).toEqual({ user: { id: owner, username: "rowan" } });
    const newSession = signedIn.headers.getSetCookie().find(c => c.startsWith("__Host-sharedmind="))!.split(";")[0];
    const next = await ceremony("passkeys", newSession);
    expect(next.excludeCredentials).toContainEqual(expect.objectContaining({ id: primary.id }));
    const backup = device();
    expect((await request("passkeys/verify", newSession,
      { credential: backup.register(next.challenge) })).ok).toBe(true);
    expect(keyOwners()).toHaveLength(2);
    expect(keyOwners().every(k => k.user_id === owner)).toBe(true);
    expect(await (await request("passkeys", newSession)).json()).toMatchObject({ count: 2, canEnroll: true });
  });

  it.each(["another session", "another account", "a revoked session", "a newly stale session"])(
    "refuses submission from %s even with the issued challenge", async condition => {
      const issued = session(owner);
      const flow = await ceremony("passkeys", issued.cookie);
      let caller = issued;
      if (condition === "another session") caller = session(owner);
      if (condition === "another account") caller = session(peer);
      if (caller !== issued) await ceremony("passkeys", caller.cookie);
      if (condition === "a revoked session") db.prepare("DELETE FROM auth_session WHERE id=?").run(issued.id);
      if (condition === "a newly stale session") db.prepare("UPDATE auth_session SET enrollment_verified_at=unixepoch()-600 WHERE id=?").run(issued.id);
      const result = await request("passkeys/verify", caller.cookie, { credential: device().register(flow.challenge) });
      expect(result.ok).toBe(false);
      expect(keyOwners()).toEqual([]);
    },
  );

  it("requires a fresh non-reviewer session to start", async () => {
    const stale = session(owner, 600);
    expect((await request("passkeys/options", "", {})).status).toBe(401);
    expect(await (await request("passkeys", stale.cookie)).json()).toMatchObject({ canEnroll: false });
    expect((await request("passkeys/options", stale.cookie, {})).ok).toBe(false);
    const legacy = session(owner);
    db.prepare("UPDATE auth_session SET enrollment_verified_at=NULL WHERE id=?").run(legacy.id);
    expect((await request("passkeys/options", legacy.cookie, {})).ok).toBe(false);
    Object.assign(env, { ENVIRONMENT: "production", DIRECTORY_REVIEW_ENABLED: "1",
      DIRECTORY_REVIEW_PASSWORD_A: "a".repeat(43), DIRECTORY_REVIEW_PASSWORD_B: "b".repeat(43),
      CONTENT_KEY: randomBytes(32).toString("base64"), AUTH_LIMITER: { limit: async () => ({ success: true }) } });
    db.prepare("INSERT INTO auth_user(id,username) VALUES (?,'directory-review-alder')").run(reviewer);
    db.prepare("INSERT INTO directory_review_accounts(user_id) VALUES (?)").run(reviewer);
    const fixture = await app.request(origin + "/directory-fixture", undefined, env);
    const cookie = fixture.headers.getSetCookie()[0].split(";")[0];
    expect((await (await request("session", cookie)).json()) as object).toMatchObject({ user: { id: reviewer } });
    expect((await request("passkeys/options", cookie, {})).ok).toBe(false);
    expect(keyOwners()).toEqual([]);
  });

  it.each(["old origin", "wrong relying party", "missing user verification"])(
    "checks the attestation and rejects %s", async reason => {
      const auth = session(owner);
      const flow = await ceremony("passkeys", auth.cookie);
      const credential = device().register(flow.challenge, reason === "old origin" ? "https://old.sharedmind.test" : origin,
        reason === "wrong relying party" ? "old.sharedmind.test" : rpId, reason === "missing user verification" ? 0x41 : 0x45);
      expect((await request("passkeys/verify", auth.cookie, { credential })).ok).toBe(false);
      expect(keyOwners()).toEqual([]);
    },
  );

  it("keeps registration and existing-account ceremonies separate and prevents duplicate credential assignment", async () => {
    const auth = session(owner);
    const other = session(peer);
    const key = device();
    const first = await ceremony("passkeys", auth.cookie);
    expect((await request("register/verify", auth.cookie, { credential: key.register(first.challenge) })).ok).toBe(false);
    const next = await ceremony("passkeys", auth.cookie);
    expect((await request("passkeys/verify", auth.cookie, { credential: key.register(next.challenge) })).ok).toBe(true);
    const duplicate = await ceremony("passkeys", other.cookie);
    expect((await request("passkeys/verify", other.cookie,
      { credential: key.register(duplicate.challenge) })).ok).toBe(false);
    expect(keyOwners()).toEqual([{ id: key.id, user_id: owner }]);
  });
});
