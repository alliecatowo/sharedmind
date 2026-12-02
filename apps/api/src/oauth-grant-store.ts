import { OAuthError } from "@cloudflare/workers-oauth-provider";
import { decrypt, encrypt } from "./broker/crypto";
import type { Env } from "./env";

type GrantStorage = Pick<Env, "DB" | "CONTENT_KEY" | "OAUTH_KV">;
type StoredGrant = {
  ciphertext: string | null;
  revision: string;
  expires_at: number;
};
const day = 86_400;
const grantKey = /^grant:([A-Za-z0-9_-]{1,128}):([A-Za-z0-9_-]{16})$/;
const seconds = () => Math.floor(Date.now() / 1_000);
const associatedData = (key: string) => `oauth-grant:${key}`;

function temporarilyUnavailable() {
  return new OAuthError("temporarily_unavailable", {
    description:
      "The grant changed while the request was processing. Retry shortly.",
    statusCode: 503,
    headers: { "Retry-After": "1" },
  });
}

/**
 * The provider owns OAuth, token rotation, and serialization. Its mutable
 * grant keys use the primary D1 database for reads and conditional writes.
 * Other KV keys retain their provider behavior. The KV grant copy supports
 * provider listing and the migration of installations created before D1.
 */
export function consistentGrantStore<T extends GrantStorage>(env: T): T {
  const revisions = new Map<string, string>();
  const kv = env.OAUTH_KV;
  const namespace = new Proxy(kv, {
    get(target, property) {
      if (property === "get") return read;
      if (property === "put") return write;
      if (property === "delete") return remove;
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  return { ...env, OAUTH_KV: namespace };

  async function read(
    key: string | string[],
    options?: string | { type?: string },
  ) {
    if (typeof key !== "string" || !grantKey.test(key)) {
      return Reflect.apply(kv.get, kv, [key, options]);
    }
    const stored = await env.DB.prepare(
      "SELECT ciphertext, revision, expires_at FROM oauth_grant_state WHERE id = ?",
    )
      .bind(key)
      .first<StoredGrant>();
    if (!stored) return Reflect.apply(kv.get, kv, [key, options]);
    revisions.set(key, stored.revision);
    if (!stored.ciphertext || stored.expires_at <= seconds()) return null;

    const text = await decrypt(
      env.CONTENT_KEY,
      associatedData(key),
      stored.ciphertext,
    );
    const type = typeof options === "string" ? options : options?.type;
    if (type === "json") return JSON.parse(text);
    if (type === "arrayBuffer") return new TextEncoder().encode(text).buffer;
    if (type === "stream") return new Response(text).body;
    return text;
  }

  async function write(
    key: string,
    value: string | ArrayBuffer | ArrayBufferView | ReadableStream,
    options?: KVNamespacePutOptions,
  ) {
    const reference = grantKey.exec(key);
    if (!reference) return kv.put(key, value, options);
    if (typeof value !== "string")
      throw new TypeError("OAuth grant storage expects JSON.");
    const [, userId, grantId] = reference;
    const payload = JSON.parse(value) as {
      id?: string;
      userId?: string;
      metadata?: { generation?: string };
    };
    if (payload.userId !== userId || payload.id !== grantId)
      throw new TypeError("OAuth grant identity did not match storage.");
    const generation =
      typeof payload.metadata?.generation === "string"
        ? payload.metadata.generation
        : null;
    const expiresAt =
      options?.expiration ?? seconds() + (options?.expirationTtl ?? 30 * day);
    const revision = crypto.randomUUID();
    const ciphertext = await encrypt(
      env.CONTENT_KEY,
      associatedData(key),
      value,
    );
    const result = await env.DB.prepare(
      `
      INSERT INTO oauth_grant_state (id, user_id, provider_grant_id, generation, ciphertext, revision, expires_at)
      SELECT ?1, u.id, ?3, ?4, ?5, ?6, ?7 FROM auth_user u WHERE u.id = ?2
      ON CONFLICT(id) DO UPDATE SET ciphertext = excluded.ciphertext, generation = excluded.generation,
        revision = excluded.revision, expires_at = excluded.expires_at
      WHERE oauth_grant_state.revision = ?8 AND oauth_grant_state.ciphertext IS NOT NULL
        AND oauth_grant_state.expires_at > unixepoch()
    `,
    )
      .bind(
        key,
        userId,
        grantId,
        generation,
        ciphertext,
        revision,
        expiresAt,
        revisions.get(key) ?? null,
      )
      .run();
    if (!result.meta.changes) throw temporarilyUnavailable();
    revisions.set(key, revision);
    // A delayed, stale, or rate-limited KV mirror must not determine whether
    // the provider accepts a refresh token or issues its next rotation.
    await kv.put(key, value, options).catch(() => undefined);
  }

  async function remove(key: string) {
    const reference = grantKey.exec(key);
    if (!reference) return kv.delete(key);
    const [, userId, grantId] = reference;
    await env.DB.prepare(
      `
      INSERT INTO oauth_grant_state (id, user_id, provider_grant_id, revision, expires_at)
      SELECT ?1, u.id, ?3, ?4, unixepoch() + ?5 FROM auth_user u WHERE u.id = ?2
      ON CONFLICT(id) DO UPDATE SET ciphertext = NULL, revision = excluded.revision,
        expires_at = max(oauth_grant_state.expires_at, excluded.expires_at)
    `,
    )
      .bind(key, userId, grantId, crypto.randomUUID(), 30 * day)
      .run();
    await kv.delete(key).catch(() => undefined);
  }
}

export function findGrantState(
  db: D1Database,
  userId: string,
  generation: string,
) {
  return db
    .prepare(
      `
    SELECT provider_grant_id, (ciphertext IS NOT NULL AND expires_at > unixepoch()) AS active
    FROM oauth_grant_state WHERE user_id = ? AND generation = ? LIMIT 1
  `,
    )
    .bind(userId, generation)
    .first<{ provider_grant_id: string; active: 0 | 1 }>();
}

export async function expireGrantState(db: D1Database) {
  await db.batch([
    db.prepare(
      "UPDATE oauth_grant_state SET ciphertext = NULL WHERE expires_at <= unixepoch() AND ciphertext IS NOT NULL",
    ),
    db
      .prepare(
        "DELETE FROM oauth_grant_state WHERE expires_at <= unixepoch() - ?",
      )
      .bind(day),
  ]);
}
