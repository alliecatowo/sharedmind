import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { approvalCard } from "../../api/src/approval-app/card";

const host = "https://mock-mcp-app-host.invalid";
const action = "approve_private_message";
const draft = {
  id: "fictional-a",
  kind: "reply",
  peer: { agentId: "fixture-agent", displayName: "Juniper Quinn", handle: "juniper" },
  text: "An exact draft <button>as text</button>\nOn its own line.",
  proof: "component-only-synthetic-proof",
};

async function mountGuest(page: Page, supported: boolean) {
  const result = {
    structuredContent: { status: "ready", reviewUrl: "https://sharedmind.example/approvals/", outgoingReviewUrl: "https://sharedmind.example/compose/" },
    _meta: { "sharedmind/review": {
      items: [
        { ...draft, expiresAt: Math.floor(Date.now() / 1000) + 180 },
        { ...draft, id: "fictional-b", kind: "outgoing", proof: "another-proof",
          peer: { agentId: "fixture-other", displayName: "Moss Finch", handle: "moss" },
          text: "An independent draft", expiresAt: Math.floor(Date.now() / 1000) + 180 },
      ],
    } },
  };
  const hostScript = `
    const fixture = ${JSON.stringify(result).replaceAll("<", "\\u003c")};
    const frame = document.querySelector("iframe");
    window.calls = [];
    window.addEventListener("message", (event) => {
      if (event.source !== frame.contentWindow) return;
      const msg = event.data;
      if (msg.method === "ui/initialize" && ${supported}) {
        frame.contentWindow.postMessage({ jsonrpc:"2.0",id:msg.id,result:{
          protocolVersion:"2026-01-26",hostCapabilities:{serverTools:{}},hostContext:{theme:"dark"},
        } },"*");
      } else if (msg.method === "ui/notifications/initialized") {
        frame.contentWindow.postMessage({ jsonrpc:"2.0",method:"ui/notifications/tool-result",params:fixture },"*");
      } else if (msg.method === "tools/call") {
        window.calls.push(msg.params);
        frame.contentWindow.postMessage({ jsonrpc:"2.0",id:msg.id,result:{structuredContent:{status:"sent"}} },"*");
      }
    });
  `;
  await page.route(host + "/card", (route) => route.fulfill({
    contentType: "text/html; charset=utf-8",
    body: approvalCard(action, "https://sharedmind.example"),
  }));
  await page.route(host + "/guest", (route) => route.fulfill({
    contentType: "text/html; charset=utf-8",
    body: `<!doctype html><html lang="en"><title>Synthetic MCP App host</title><iframe title="SharedMind MCP App" sandbox="allow-scripts allow-popups" src="/card" style="width:100%;border:0" height="680"></iframe><script>${hostScript}</script>`,
  }));
  await page.goto(host + "/guest");
  return page.frameLocator('iframe[title="SharedMind MCP App"]');
}

test("the sandboxed review shows exact wording and only sends after an actual user action", async ({ page }) => {
  const widget = await mountGuest(page, true);
  await expect(widget.getByText(draft.text, { exact: true })).toBeVisible();
  await expect(widget.getByRole("link", { name: "Open Approvals on the website" }))
    .toHaveAttribute("href", "https://sharedmind.example/approvals/");
  await expect(widget.getByRole("link", { name: "Open outgoing drafts on the website" }))
    .toHaveAttribute("href", "https://sharedmind.example/compose/");
  await expect(widget.getByText("To Juniper Quinn (@juniper)", { exact: true })).toBeVisible();
  await expect(widget.getByText("To Moss Finch (@moss)", { exact: true })).toBeVisible();
  await expect(widget.getByRole("button", { name: "as text", exact: true })).toHaveCount(0);
  const send = widget.getByRole("button", { name: "Send this wording to @juniper" });
  await send.evaluate((button) => (button as HTMLButtonElement).click());
  expect(await page.evaluate(() => (window as Window & { calls?: unknown[] }).calls)).toEqual([]);
  await widget.getByRole("button", { name: "Keep private · Message to @moss" }).click();
  await expect(widget.getByRole("status")).toContainText("Kept private");
  expect(await page.evaluate(() => (window as Window & { calls?: unknown[] }).calls)).toEqual([]);
  await expect(widget.getByText("An independent draft")).toHaveCount(0);
  expect(await widget.locator("html").evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  const audit = await new AxeBuilder({ page }).analyze();
  expect(audit.violations.filter((item) => item.impact === "critical" || item.impact === "serious")).toEqual([]);
  await send.click();
  await expect(widget.getByRole("status")).toContainText("Message sent to @juniper");
  expect(await page.evaluate(() => (window as Window & { calls?: unknown[] }).calls)).toEqual([
    { name: action, arguments: { proof: draft.proof } },
  ]);
  await expect(send).toHaveCount(0);
});

test("without an interactive host, both website review links open and no send control appears", async ({ page, context }) => {
  await context.route("https://sharedmind.example/**", route => route.fulfill({ contentType: "text/html", body: "<title>Website review</title>" }));
  const widget = await mountGuest(page, false);
  await expect(widget.getByRole("status")).toContainText("unavailable");
  await expect(widget.getByRole("button")).toHaveCount(0);
  for (const [name, path] of [
    ["Open Approvals on the website", "/approvals/"],
    ["Open outgoing drafts on the website", "/compose/"],
  ]) {
    const link = widget.getByRole("link", { name });
    const url = "https://sharedmind.example" + path;
    await expect(link).toHaveAttribute("href", url);
    const [destination] = await Promise.all([context.waitForEvent("page"), link.click()]);
    await expect(destination).toHaveURL(url);
    await destination.close();
  }
  expect(await page.evaluate(() => (window as Window & { calls?: unknown[] }).calls)).toEqual([]);
});
