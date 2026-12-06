import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";

const target = process.argv[2] ?? "staging";
assert.ok(["development", "staging", "production"].includes(target), "Unknown environment");
const worker = JSON.parse(await readFile(new URL("../apps/api/wrangler.json", import.meta.url), "utf8"));
const origin = (target === "development" ? worker : worker.env[target]).vars.ORIGIN;
const receiptPath = process.argv[3];
let expectedVersion;
if (receiptPath) {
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
if (target !== "development") {
  const zip = await verifiedFetch(origin + "/downloads/sharedmind-plugin.zip");
  assert.equal(zip.status, 200);
  const packaged = await readFile(new URL("../artifacts/sharedmind-" + target + ".zip", import.meta.url));
  const digest = bytes => createHash("sha256").update(bytes).digest("hex");
  assert.equal(digest(Buffer.from(await zip.arrayBuffer())), digest(packaged), "The deployed plugin ZIP has the wrong release or target.");
}
const home = await verifiedFetch(origin);
assert.equal(home.status, 200);
assert.match(await home.text(), /SharedMind/);
assert.equal((await verifiedFetch(origin + "/api/approvals")).status, 401);
console.log(
  "Passed health, OAuth discovery, S256, protected MCP, session isolation and homepage checks for " +
    origin + " (Worker " + expectedVersion + ")",
);
