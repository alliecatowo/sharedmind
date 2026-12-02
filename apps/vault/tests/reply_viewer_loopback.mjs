/** Private two-owner acceptance test with the real Hono routes and encrypted fixture. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import {
  chromium,
  devices,
  expect,
} from "../../web/node_modules/@playwright/test/index.mjs";

const vault = fileURLToPath(new URL("../", import.meta.url));
let input = "";
for await (const chunk of process.stdin) input += chunk;
const fixture = JSON.parse(input);
const child = spawn(
  "uv",
  [
    "run",
    "--locked",
    "--project",
    vault,
    "python",
    vault + "/tests/launch_reply_viewer.py",
  ],
  { stdio: ["ignore", "pipe", "inherit"] },
);
let browser;
try {
  const [chunk] = await once(child.stdout, "data");
  const local = String(chunk).trim();
  assert.equal(new URL(local).hostname, "127.0.0.1");
  assert.equal(new URL(fixture.origin).hostname, "127.0.0.1");
  browser = await chromium.launch();
  const ctx = await browser.newContext(
    fixture.mobile ? devices["iPhone 13"] : {},
  );
  ctx.setDefaultTimeout(7000);
  const page = await ctx.newPage();
  const pageErrors = [];
  ctx.on("page", (p) => p.on("pageerror", (e) => pageErrors.push(e.message)));
  page.on("pageerror", (e) => pageErrors.push(e.message));
  // The hosted test broker uses synthetic session cookies. Apply them only on
  // its loopback port; the independent local viewer retains its actual cookie.
  await ctx.route(fixture.origin + "/**", async (route) => {
    const response = await route.fetch({
      headers: { ...route.request().headers(), cookie: fixture.bob },
      maxRedirects: 0,
    });
    await route.fulfill({ response });
  });
  const sender = async () =>
    (
      await fetch(
        fixture.origin + "/api/conversations/" + fixture.conversationId,
        { headers: { cookie: fixture.alice } },
      )
    ).json();
  const approvals = async () =>
    (
      await fetch(fixture.origin + "/api/approvals", {
        headers: { cookie: fixture.bob },
      })
    ).json();
  await page.goto(local);
  await page.getByLabel("Account label", { exact: true }).selectOption("Demo");
  await page
    .getByRole("button", { name: "Review and banks", exact: true })
    .click();
  await page.getByRole("button", { name: "Enable editing for Demo" }).click();
  await page.getByLabel("Inspect a named bank").selectOption("Fieldwork");
  await page
    .getByText("Reply to a SharedMind exchange", { exact: true })
    .click();
  await page
    .getByLabel("Incoming conversation link")
    .fill(fixture.origin + "/conversation/?id=" + fixture.conversationId);
  await page.getByRole("button", { name: "Connect exchange" }).click();
  const popup = ctx.waitForEvent("page");
  await page
    .getByRole("link", { name: "Authorize this exchange in SharedMind" })
    .click();
  const consent = await popup;
  await consent.getByRole("button", { name: "Allow this exchange" }).click();
  const code = await consent.locator("#local-reply-code").textContent();
  await page.getByLabel("One-use code from SharedMind").fill(code.trim());
  await page.getByRole("button", { name: "Read incoming request" }).click();
  await expect(page.locator("#reply-question")).toContainText("Tideway");
  await expect(page.locator("#reply-options button")).toHaveCount(1);
  await page.locator("#reply-options button").click();
  await expect(page.locator("#reply-wording")).toHaveText(fixture.wording);
  assert.equal((await approvals()).approvals.length, 0);
  assert.equal((await sender()).conversation.messages.length, 1);
  await page
    .getByRole("button", { name: "Send this wording for approval" })
    .click();
  await expect(
    page.getByRole("link", { name: "Open SharedMind Approvals" }),
  ).toBeVisible();
  const [draft] = (await approvals()).approvals;
  assert.equal(draft.proposedText, fixture.wording);
  assert.equal((await sender()).conversation.messages.length, 1);
  const release = await fetch(fixture.origin + "/api/approvals/" + draft.id, {
    method: "POST",
    headers: {
      Cookie: fixture.bob,
      Origin: fixture.origin,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ decision: "approve" }),
  });
  assert.equal(release.status, 200);
  assert.equal(
    (await sender()).conversation.messages.at(-1).text,
    fixture.wording,
  );
  assert.deepEqual(pageErrors, []);
} finally {
  await browser?.close();
  child.kill();
}
