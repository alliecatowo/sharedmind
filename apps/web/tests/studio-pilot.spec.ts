import { expect, test } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

test("the pilot is reachable publicly and submits only consented contact details, retaining the attempt after failure", async ({ page }) => {
  const responses: Record<string, unknown>[] = [];
  const reference = "pilot-" + "a".repeat(43);
  await page.route("**/api/support", async route => {
    responses.push(route.request().postDataJSON());
    await route.fulfill(responses.length === 1
      ? { status: 503, json: { error: "Temporarily unavailable." } }
      : { status: 200, json: { reference } });
  });
  await page.goto("/");
  await page.getByRole("link", { name: "Studio pilot", exact: true }).click();
  await expect(page.getByRole("heading", { name: "The studio pilot" })).toBeVisible();
  const send = page.getByRole("button", { name: "Send pilot inquiry" });
  await send.click();
  expect(responses).toEqual([]);
  await page.getByLabel("Reply email").fill("studio@example.invalid");
  await page.getByLabel("Who would share the project?").selectOption("studio-contractor");
  await send.click();
  expect(responses).toEqual([]);
  await page.getByRole("checkbox").check();
  await send.click();
  await expect(page.locator("form").getByRole("alert")).toContainText("Temporarily unavailable");
  await expect(page.getByLabel("Reply email")).toHaveValue("studio@example.invalid");
  await send.click();
  await expect(page.getByRole("status")).toContainText(reference);
  expect(responses).toHaveLength(2);
  expect(responses[0]).toEqual({
    kind: "studio-pilot", email: "studio@example.invalid", workflow: "studio-contractor",
    contactConsent: true, idempotencyKey: expect.stringMatching(/^[a-f0-9-]{36}$/),
  });
  expect(responses[0]).toEqual(responses[1]);
  expect(page.url()).not.toContain("example.invalid");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  const scan = await new AxeBuilder({ page }).analyze();
  expect(scan.violations.filter(v => v.impact === "serious" || v.impact === "critical")).toEqual([]);
});

// A form can submit before React hydrates. Keep contact details out of URLs.
test("the native form keeps private fields in a same-origin POST", async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL, javaScriptEnabled: false });
  try {
    const page = await context.newPage();
    await page.route("**/api/support", route => route.fulfill({ status: 415, body: "JSON required." }));
    await page.goto("/pilot/");
    await page.getByLabel("Reply email").fill("studio@example.invalid");
    await page.getByLabel("Who would share the project?").selectOption("client-handoff");
    await page.getByRole("checkbox").check();
    const request = page.waitForRequest(r => r.url().includes("/api/support"));
    await page.getByRole("button", { name: "Send pilot inquiry" }).click();
    const received = await request;
    expect(received.method()).toBe("POST");
    expect(received.url()).toBe(new URL("/api/support", baseURL).href);
  } finally {
    await context.close();
  }
});
