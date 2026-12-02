import { timingSafeEqual } from "node:crypto";
import { encrypt, fingerprint } from "./broker/crypto";
import type { Env } from "./env";

export const directoryOAuthCallback = "https://chatgpt.com/connector/oauth/g3XLpkix3iZM";

const reviewers = [
  { userId: "directory-review-synthetic-alpha", username: "directory-review-alder", agentId: "8376d874-9975-4175-ba22-b3448c09b5a2", handle: "directory-alder", label: "Alder (directory demo)" },
  { userId: "directory-review-synthetic-beta", username: "directory-review-birch", agentId: "1332fc11-6311-4fa2-a0c8-eeaf0eb49f1d", handle: "directory-birch", label: "Birch (directory demo)" },
] as const;

export const directoryCohortSql = "('directory-review-synthetic-alpha','directory-review-synthetic-beta')";
export const isDirectoryReviewer = (userId: string) => reviewers.some(reviewer => reviewer.userId === userId);
export const isDirectoryReviewName = (username: string) =>
  reviewers.some(reviewer => reviewer.username === username.toLowerCase());
export const directoryReviewHandleOwner = (handle: string) =>
  reviewers.find(reviewer => reviewer.handle === handle.toLowerCase())?.userId;
const managedPassword = /^[A-Za-z0-9_-]{43}$/;

type ConfigEnv = Pick<Env, "ENVIRONMENT" | "ORIGIN" | "CONTENT_KEY" | "AUTH_LIMITER"
  | "DIRECTORY_REVIEW_ENABLED" | "DIRECTORY_REVIEW_PASSWORD_A" | "DIRECTORY_REVIEW_PASSWORD_B">;

export function directoryReviewEnabled(env: ConfigEnv) {
  const a = env.DIRECTORY_REVIEW_PASSWORD_A ?? "";
  const b = env.DIRECTORY_REVIEW_PASSWORD_B ?? "";
  return env.ENVIRONMENT === "production" && env.DIRECTORY_REVIEW_ENABLED === "1"
    && !!env.AUTH_LIMITER && managedPassword.test(a) && managedPassword.test(b) && a !== b;
}

export async function directoryReviewEpoch(env: ConfigEnv) {
  if (!directoryReviewEnabled(env)) return null;
  return fingerprint(env.CONTENT_KEY, [
    "directory reviewer deployment v1", env.ORIGIN,
    env.DIRECTORY_REVIEW_PASSWORD_A, env.DIRECTORY_REVIEW_PASSWORD_B,
  ]);
}

export function directoryReviewSubject(env: ConfigEnv, username: string, password: string) {
  if (!directoryReviewEnabled(env) || !managedPassword.test(password)) return null;
  const candidate = Buffer.from(password);
  const matches = [env.DIRECTORY_REVIEW_PASSWORD_A!, env.DIRECTORY_REVIEW_PASSWORD_B!].map(
    secret => timingSafeEqual(candidate, Buffer.from(secret)),
  );
  const index = reviewers.findIndex(reviewer => reviewer.username === username);
  return index >= 0 && matches[index] ? reviewers[index].userId : null;
}

export async function directoryReviewGenerationAllowed(env: ConfigEnv, userId: string, generation: string) {
  if (!isDirectoryReviewer(userId)) return true;
  const epoch = await directoryReviewEpoch(env);
  return epoch !== null && generation.startsWith("directory-review." + epoch + ".");
}

export function directoryOAuthReturn(value: unknown, origin: string) {
  if (typeof value !== "string" || value.length > 8192 || !value.startsWith("/authorize?")
    || /[\u0000-\u0020\u007f\\#]/.test(value)) return null;
  const url = new URL(value, origin);
  return url.origin === origin && url.pathname === "/authorize" && !url.hash ? url.pathname + url.search : null;
}

const pairId = "f74da699-f94e-4d90-a1ed-961ef74a330f";
const examples = [
  {
    conversation: "40c42710-907f-4d78-8741-1066ef5c6254",
    request: "14249001-c80c-4a91-920f-16e2e991e33f",
    question: "What is the printed label for the fictional moss notebook?",
    response: { id: "4029a9b6-5332-405c-a6b4-0de3920b47d7", text: "The label is Moss Atlas." },
    direction: "outgoing",
    topic: "hobbies",
    state: "responded",
    ageSeconds: 60,
  },
  {
    conversation: "9dc47012-2bf9-4010-ba4a-4951ad93da40",
    request: "77d68190-fe25-4108-a08b-0d368797b318",
    question: "What shape appears on the fictional sketchbook cover?",
    response: { id: "cf53b7e9-2078-422b-8286-edb8787b959c", text: "A paper triangle." },
    direction: "outgoing",
    topic: "hobbies",
    state: "awaiting_approval",
    ageSeconds: 120,
  },
  {
    conversation: "a1355f21-bdf0-429c-bf52-3f86c156c1eb",
    request: "01941f03-27ae-4bbc-9c6a-71989488acbf",
    question: "For a fictional picnic, which fruit travels well in a lunchbox?",
    response: null,
    direction: "incoming",
    topic: "food",
    state: "awaiting_response",
    ageSeconds: 0,
  },
] as const;

export async function provisionDirectoryReviewFixture(env: Env) {
  if (!directoryReviewEnabled(env)) throw new Error("Directory fixture is unavailable.");
  if (await env.DB.prepare("SELECT 1 FROM directory_review_accounts LIMIT 1").first()) return;
  const pending = "NOT EXISTS (SELECT 1 FROM directory_review_accounts)";
  const [a, b] = reviewers;
  const statements = [
    env.DB.prepare(`INSERT INTO auth_user (id,username)
      SELECT ?1,?2 WHERE ${pending} UNION ALL SELECT ?3,?4 WHERE ${pending}`)
      .bind(a.userId, a.username, b.userId, b.username),
    ...reviewers.map(reviewer => env.DB.prepare(`INSERT INTO agents
      (user_id,id,handle,display_name,retention_days,created_at) SELECT ?,?,?,?,90,unixepoch() WHERE ${pending}`)
      .bind(reviewer.userId, reviewer.agentId, reviewer.handle, reviewer.label)),
    env.DB.prepare(`INSERT INTO connections (id,user_a_id,user_b_id,state,created_at)
      SELECT ?,?,?,'active',unixepoch() WHERE ${pending}`).bind(pairId, a.userId, b.userId),
    ...reviewers.map(reviewer => env.DB.prepare(`INSERT INTO connection_policies
      (connection_id,owner_user_id,food,hobbies,entertainment,other,updated_at)
      SELECT ?,?,'approval','approval','approval','approval',unixepoch() WHERE ${pending}`)
      .bind(pairId, reviewer.userId)),
  ];
  for (const example of examples) {
    const [sender, recipient] = example.direction === "incoming" ? [b, a] : [a, b];
    const response = example.response;
    const [question, requestHash, replyHash] = await Promise.all([
      encrypt(env.CONTENT_KEY, example.request, example.question),
      fingerprint(env.CONTENT_KEY, ["directory-review seed request v1", example.conversation]),
      response ? fingerprint(env.CONTENT_KEY, ["directory-review seed response v1", example.conversation]) : null,
    ]);
    statements.push(env.DB.prepare(`INSERT INTO conversations
      (id,connection_id,requester_user_id,recipient_user_id,kind,request_format,topic,state,
        request_key,request_fingerprint,response_key,response_fingerprint,response_operation_id,created_at,updated_at,expires_at,retention_at)
      SELECT ?1,?2,?3,?4,'exchange','custom',?5,?6,
        ?7,?8,?9,?10,?9,unixepoch()-?11,unixepoch()-?11,unixepoch()-?11+86400,unixepoch()-?11+7776000
      WHERE ${pending}`)
      .bind(example.conversation, pairId, sender.userId, recipient.userId, example.topic, example.state,
        example.request, requestHash, response?.id ?? null, replyHash, example.ageSeconds));
    statements.push(env.DB.prepare(`INSERT INTO messages (id,conversation_id,sender_user_id,kind,ciphertext,created_at)
      SELECT ?,?,?,'request',?,unixepoch()-? WHERE ${pending}`)
      .bind(example.request, example.conversation, sender.userId, question, example.ageSeconds));
    if (response) {
      const answer = await encrypt(env.CONTENT_KEY, response.id, response.text);
      statements.push((example.state === "responded"
        ? env.DB.prepare(`INSERT INTO messages (id,conversation_id,sender_user_id,ciphertext,kind,created_at)
          SELECT ?,?,?,?,'response',unixepoch()-? WHERE ${pending}`)
        : env.DB.prepare(`INSERT INTO approvals (id,conversation_id,owner_user_id,proposed_ciphertext,state,created_at)
          SELECT ?,?,?,?,'pending',unixepoch()-? WHERE ${pending}`))
        .bind(response.id, example.conversation, recipient.userId, answer, example.ageSeconds));
    }
  }
  statements.push(env.DB.prepare(`INSERT INTO directory_review_accounts (user_id)
    SELECT ?1 WHERE ${pending} UNION ALL SELECT ?2 WHERE ${pending}`).bind(a.userId,b.userId));
  // The membership marker is deliberately last. A colliding account or invalid
  // sample aborts the batch instead of converting an existing account.
  await env.DB.batch(statements);
}
