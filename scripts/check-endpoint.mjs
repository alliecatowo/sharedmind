import assert from "node:assert/strict";

const target = process.argv[2] ?? "staging";
const origins = {
  development: "http://localhost:8787",
  staging: "https://sharedmind-staging.alliecatowo.workers.dev",
  production: "https://sharedmind.alliecatowo.workers.dev",
};
const origin = origins[target];
assert.ok(origin, "Unknown environment");
const health = await fetch(origin + "/health");
assert.equal(health.status, 200);
assert.equal((await health.json()).environment, target);
const as = await (
  await fetch(origin + "/.well-known/oauth-authorization-server")
).json();
assert.equal(as.issuer, origin);
assert.ok(as.code_challenge_methods_supported.includes("S256"));
assert.equal(as.registration_endpoint, origin + "/oauth/register");
const resource = await (
  await fetch(origin + "/.well-known/oauth-protected-resource/mcp")
).json();
assert.equal(resource.resource, origin + "/mcp");
const denied = await fetch(origin + "/mcp", { method: "POST" });
assert.equal(denied.status, 401);
assert.match(denied.headers.get("www-authenticate") ?? "", /resource_metadata/);
const home = await fetch(origin);
assert.equal(home.status, 200);
assert.match(await home.text(), /SharedMind/);
assert.equal((await fetch(origin + "/api/approvals")).status, 401);
console.log(
  "Passed health, OAuth discovery, S256, protected MCP, session isolation and homepage checks for " +
    origin,
);
