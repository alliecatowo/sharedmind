import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";
import { decrypt } from "../apps/api/src/broker/crypto.ts";
import { pilotWorkflowLabels } from "../shared/studio-pilot.ts";

const root = fileURLToPath(new URL("../", import.meta.url));
const [target, operation, argument] = process.argv.slice(2);
const referencePattern = /^pilot-[A-Za-z0-9_-]{43}$/;

async function main() {
  if (!["development", "staging", "production"].includes(target) || !["list", "read"].includes(operation)) {
    throw new Error("Use node scripts/read-pilot-inquiries.mjs <development|staging|production> list [page] or read <reference>.");
  }
  const local = target === "development";
  const page = Number(argument ?? 1);
  if (operation === "list" && (!Number.isSafeInteger(page) || page < 1 || page > 100000)) throw new Error("Choose a positive page number below 100001.");
  if (operation === "read" && !referencePattern.test(argument ?? "")) throw new Error("Enter the complete pilot reference.");
  if (operation === "read" && !process.stdout.isTTY) throw new Error("Open a private terminal to view a reply address.");
  const active = "created_at >= unixepoch() - 2592000";
  const sql = operation === "list"
    ? `SELECT id, created_at FROM support_ticket WHERE id GLOB 'pilot-*' AND ${active} ORDER BY created_at DESC, id DESC LIMIT 50 OFFSET ${(page - 1) * 50}`
    : `SELECT id, payload FROM support_ticket WHERE id='${argument}' AND ${active}`;
  const envFlags = local ? ["--local"] : ["--env", target, "--remote"];
  const json = execFileSync("pnpm", ["--filter", "@sharedmind/api", "exec", "wrangler", "d1", "execute", "DB", ...envFlags, "--command", sql, "--json"], {
    cwd: root, stdio: ["ignore", "pipe", "pipe"], encoding: "utf8",
  });
  const rows = JSON.parse(json)[0].results;
  if (operation === "list") {
    for (const row of rows) console.log(new Date(row.created_at * 1000).toISOString(), row.id);
    if (!rows.length) console.log("No current inquiries on this page.");
    return;
  }
  if (!rows.length) throw new Error("No current pilot inquiry with this reference in this environment.");
  const localFile = new URL("../apps/api/.dev.vars", import.meta.url);
  const ownerFile = process.env.SHAREDMIND_OPERATOR_SECRETS ?? new URL(`../.sharedmind/${target}-secrets.json`, import.meta.url);
  const secrets = local ? parseEnv(readFileSync(localFile, "utf8")) : JSON.parse(readFileSync(ownerFile, "utf8"));
  const row = rows[0];
  const data = JSON.parse(await decrypt(secrets.CONTENT_KEY, "support:" + row.id, row.payload));
  if (data.contactConsent !== true || data.consentVersion !== 1 ||
      !Object.hasOwn(pilotWorkflowLabels, data.workflow) || typeof data.email !== "string" ||
      /[\u0000-\u001F\u007F]/u.test(data.email)) throw new Error("Unrecognized inquiry format.");
  console.log("Reply email", data.email);
  console.log("Project handoff", pilotWorkflowLabels[data.workflow]);
  console.log("Requested email contact about this studio pilot only.");
}
try {
  await main();
} catch (error) {
  // Child output, database payloads and cryptographic errors are never logged.
  if (error instanceof Error && /^(Use node|Choose a |Enter the complete|Open a private|No current |Unrecognized inquiry)/.test(error.message)) {
    console.error(error.message);
  } else {
    console.error("Could not read this inquiry. Check your selected environment, D1 access and local key backup.");
  }
  process.exitCode = 1;
}
