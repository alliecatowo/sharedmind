import assert from "node:assert/strict";

const target = process.argv[2] ?? "staging";
const origins = {
  development: "http://localhost:8787",
  staging: "https://sharedmind-staging.alliecatowo.workers.dev",
  production: "https://sharedmind.alliecatowo.workers.dev",
};
const origin = origins[target];
assert.ok(origin, "Unknown environment");
const receiptPath = process.argv[3];
let expectedVersion;
if (receiptPath) {
  const { readFile } = await import("node:fs/promises");
  const rows = (await readFile(receiptPath, "utf8")).trim().split("\n").map(line => JSON.parse(line));
  const record = rows.findLast(row => row.type === "deploy" && row.wrangler_environment === target);
  assert.ok(record?.version_id, "Wrangler did not record a deployment for this environment");
  expectedVersion = record.version_id;
}
async function verifiedFetch(url, init) {
  for (let attempt = 0; attempt < 12; attempt++) {
    const response = await fetch(url, { ...init, cache: "no-store", signal: AbortSignal.timeout(15000) });
    const serving = response.headers.get("x-sharedmind-version");
    if (!expectedVersion && serving) expectedVersion = serving;
    if (serving && serving === expectedVersion) return response;
    await response.body?.cancel();
    if (attempt === 11) {
      throw new Error(`Endpoint ${new URL(url).pathname} served Worker ${serving ?? "unknown"} instead of ${expectedVersion ?? "a versioned release"}`);
    }
    await new Promise(resolve => setTimeout(resolve, 2000));
  }
}
const health = await verifiedFetch(origin + "/health");
assert.equal(health.status, 200);
assert.equal((await health.json()).environment, target);
const as = await (
  await verifiedFetch(origin + "/.well-known/oauth-authorization-server")
).json();
assert.equal(as.issuer, origin);
assert.ok(as.code_challenge_methods_supported.includes("S256"));
assert.equal(as.authorization_endpoint, origin + "/authorize");
assert.equal(as.token_endpoint, origin + "/oauth/token");
assert.equal(as.registration_endpoint, origin + "/oauth/register");
const resource = await (
  await verifiedFetch(origin + "/.well-known/oauth-protected-resource/mcp")
).json();
assert.equal(resource.resource, origin + "/mcp");
const denied = await verifiedFetch(origin + "/mcp", { method: "POST" });
assert.equal(denied.status, 401);
assert.match(denied.headers.get("www-authenticate") ?? "", /resource_metadata/);
const home = await verifiedFetch(origin);
assert.equal(home.status, 200);
assert.match(await home.text(), /SharedMind/);
assert.equal((await verifiedFetch(origin + "/api/approvals")).status, 401);
console.log(
  "Passed health, OAuth discovery, S256, protected MCP, session isolation and homepage checks for " +
    origin + " (Worker " + expectedVersion + ")",
);
