type Kind = "access" | "refresh";

export type TokenOwner = {
  userId: string;
  generation: string;
  providerGrantId: string;
  clientId: string;
};

export type TokenRecord = TokenOwner & {
  hash: string;
  kind: Kind;
  expiresAt: number;
};

const text = new TextEncoder();

type SqlParameter = "?" | `?${number}`;

export function currentAccessTokenCondition(userId: SqlParameter, generation: SqlParameter, hash: SqlParameter) {
  return `EXISTS (
    SELECT 1 FROM oauth_binding b JOIN oauth_token_ledger l
      ON l.user_id=b.user_id AND l.generation=b.generation
    WHERE b.user_id=${userId} AND b.generation=${generation} AND b.expires_at>unixepoch()
      AND l.token_hash=${hash} AND l.kind='access' AND l.revoked_at IS NULL AND l.expires_at>unixepoch()
      AND NOT EXISTS (
        SELECT 1 FROM oauth_grant_state g WHERE g.id='grant:'||l.user_id||':'||l.provider_grant_id
          AND (g.ciphertext IS NULL OR g.expires_at<=unixepoch())
      )
  )`;
}

export async function hashOAuthToken(token: string) {
  const digest = await crypto.subtle.digest("SHA-256", text.encode(token));
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

function insertToken(db: D1Database, token: TokenRecord, revoked = false) {
  return db
    .prepare(
      `
    INSERT INTO oauth_token_ledger (token_hash, user_id, generation, provider_grant_id, client_id, kind, expires_at, revoked_at)
    SELECT ?1, b.user_id, b.generation, ?4, ?5, ?6, min(?7, b.expires_at),
      CASE WHEN ?8 THEN unixepoch() END
    FROM oauth_binding b WHERE b.user_id = ?2 AND b.generation = ?3 AND b.expires_at > unixepoch()
    ON CONFLICT(token_hash) DO NOTHING
  `,
    )
    .bind(
      token.hash,
      token.userId,
      token.generation,
      token.providerGrantId,
      token.clientId,
      token.kind,
      token.expiresAt,
      revoked ? 1 : 0,
    );
}

function usableToken(db: D1Database, token: TokenRecord) {
  return db
    .prepare(
      `
    SELECT l.token_hash, l.revoked_at, l.kind, l.user_id, l.generation, l.client_id, l.provider_grant_id
    FROM oauth_binding b
    LEFT JOIN oauth_token_ledger l ON l.token_hash = ?1
    WHERE b.user_id = ?2 AND b.generation = ?3 AND b.expires_at > unixepoch()
  `,
    )
    .bind(token.hash, token.userId, token.generation);
}

type LedgerCheck = {
  token_hash: string | null;
  revoked_at: number | null;
  kind: Kind | null;
  user_id: string | null;
  generation: string | null;
  client_id: string | null;
  provider_grant_id: string | null;
};

function accessAllowed(row: LedgerCheck, token: TokenRecord) {
  return (
    row.token_hash !== null &&
    row.revoked_at === null &&
    row.kind === "access" &&
    row.generation === token.generation &&
    row.user_id === token.userId &&
    row.client_id === token.clientId &&
    row.provider_grant_id === token.providerGrantId
  );
}

export async function allowAccessToken(db: D1Database, token: TokenRecord) {
  const current = await usableToken(db, token).first<LedgerCheck>();
  if (!current) return false;
  if (current.token_hash !== null) return accessAllowed(current, token);
  // Adoption is only reached after the provider has authenticated the old token.
  const [, check] = await db.batch<LedgerCheck>([
    insertToken(db, token),
    usableToken(db, token),
  ]);
  return Boolean(check?.results[0] && accessAllowed(check.results[0], token));
}

export async function rememberTokenExchange(
  db: D1Database,
  owner: TokenOwner,
  issued: {
    access: string;
    accessExpiresAt: number;
    refresh: string | null;
    presentedRefresh: string | null;
  },
) {
  const [accessHash, refreshHash, presentedHash] = await Promise.all([
    hashOAuthToken(issued.access),
    issued.refresh ? hashOAuthToken(issued.refresh) : null,
    issued.presentedRefresh ? hashOAuthToken(issued.presentedRefresh) : null,
  ]);
  const access: TokenRecord = {
    ...owner,
    hash: accessHash,
    kind: "access",
    expiresAt: issued.accessExpiresAt,
  };
  const statements = [insertToken(db, access)];
  if (refreshHash) {
    const refresh = {
      ...owner,
      kind: "refresh",
      expiresAt: Number.MAX_SAFE_INTEGER,
    } as const;
    statements.push(insertToken(db, { ...refresh, hash: refreshHash }));
    if (presentedHash)
      statements.push(insertToken(db, { ...refresh, hash: presentedHash }));
    // Match the provider's current/previous rotation window. A confirmed
    // provider revocation can still handle any token the provider recognizes.
    statements.push(
      db
        .prepare(
          `
      DELETE FROM oauth_token_ledger
      WHERE user_id = ?1 AND generation = ?2 AND provider_grant_id = ?3
        AND kind = 'refresh' AND token_hash NOT IN (?4, ?5) AND revoked_at IS NULL
    `,
        )
        .bind(
          owner.userId,
          owner.generation,
          owner.providerGrantId,
          refreshHash,
          presentedHash ?? refreshHash,
        ),
    );
  }
  statements.push(usableToken(db, access));
  const committed = await db.batch<LedgerCheck>(statements);
  const result = committed.at(-1)?.results[0];
  return Boolean(result && accessAllowed(result, access));
}

export function knownToken(db: D1Database, hash: string, clientId: string) {
  return db
    .prepare(
      `
    SELECT token_hash AS hash, user_id AS userId, generation, provider_grant_id AS providerGrantId,
      client_id AS clientId, kind, expires_at AS expiresAt
    FROM oauth_token_ledger WHERE token_hash = ? AND client_id = ? AND expires_at > unixepoch()
  `,
    )
    .bind(hash, clientId)
    .first<TokenRecord>();
}

export async function fenceToken(db: D1Database, token: TokenRecord) {
  const statements = [
    insertToken(db, token, true),
    db
      .prepare(
        `
      UPDATE oauth_token_ledger SET revoked_at = coalesce(revoked_at, unixepoch())
      WHERE token_hash = ?1 AND user_id = ?2 AND generation = ?3 AND provider_grant_id = ?4 AND client_id = ?5 AND kind = ?6
    `,
      )
      .bind(
        token.hash,
        token.userId,
        token.generation,
        token.providerGrantId,
        token.clientId,
        token.kind,
      ),
  ];
  if (token.kind === "refresh") {
    statements.push(
      db
        .prepare(
          `
      DELETE FROM oauth_binding AS b WHERE b.user_id = ?1 AND b.generation = ?2
        AND EXISTS (SELECT 1 FROM oauth_token_ledger l WHERE l.token_hash = ?3 AND l.user_id = b.user_id
          AND l.generation = b.generation AND l.provider_grant_id = ?4 AND l.client_id = ?5
          AND l.kind = 'refresh' AND l.revoked_at IS NOT NULL)
    `,
        )
        .bind(
          token.userId,
          token.generation,
          token.hash,
          token.providerGrantId,
          token.clientId,
        ),
    );
  }
  await db.batch(statements);
}

export async function expireTokenLedger(db: D1Database) {
  await db
    .prepare("DELETE FROM oauth_token_ledger WHERE expires_at <= unixepoch()")
    .run();
}
