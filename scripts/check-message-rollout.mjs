import assert from "node:assert/strict";

const [target, expectedVersion, ...extra] = process.argv.slice(2);
const origins = new Map([
  ["staging", "https://sharedmind-staging.alliecatowo.workers.dev"],
  ["production", "https://sharedmind.alliecatowo.workers.dev"],
]);
const origin = origins.get(target);
assert.ok(
  origin && !extra.length && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(expectedVersion ?? ""),
  "Usage: node scripts/check-message-rollout.mjs (staging|production) WORKER_VERSION_UUID",
);

async function request(path, status, method = "GET") {
  const response = await fetch(origin + path, {
    method,
    cache: "no-store",
    credentials: "omit",
    redirect: "error",
    headers: { "User-Agent": "SharedMind-Release-Verification" },
    signal: AbortSignal.timeout(15_000),
  });
  const serving = response.headers.get("x-sharedmind-version");
  assert.equal(serving === expectedVersion, true, path + " did not serve the expected Worker version");
  assert.equal(response.status, status, path + " returned an unexpected HTTP status");
  return response;
}

async function publicPage(path, phrases) {
  const response = await request(path, 200);
  assert.ok(response.headers.get("content-type")?.startsWith("text/html"), path + " did not serve HTML");
  const html = await response.text();
  for (const phrase of phrases) {
    assert.ok(html.includes(phrase), path + " is missing expected guide text " + JSON.stringify(phrase));
  }
}

async function health() {
  const response = await request("/health", 200);
  const value = await response.json();
  assert.ok(value.environment === target && value.status === "ok", "Health did not identify the expected environment");
}

async function protectedRoutes() {
  const drafts = await request("/api/outgoing-drafts", 401);
  await drafts.body?.cancel();
  const mcp = await request("/mcp", 401, "POST");
  assert.ok(mcp.headers.get("www-authenticate")?.includes("resource_metadata"), "MCP did not advertise OAuth");
  await mcp.body?.cancel();
}

await Promise.all([
  health(),
  publicPage("/install/", ["Incoming requests", "Replies", "Outgoing drafts", "Optional unattended conversation"]),
  publicPage("/privacy/", ["Private message drafts", "Unattended conversations"]),
  protectedRoutes(),
]);
console.log("Verified public messaging guides, private draft authentication, and MCP OAuth on " + target + " Worker " + expectedVersion);
