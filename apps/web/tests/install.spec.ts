import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { installOrigin, installTarget } from "./fixtures/web-target";
import AxeBuilder from "@axe-core/playwright";

test("a visitor gets the connection details and package for this build", async ({ page, context, isMobile }) => {
  if (isMobile) await page.setViewportSize({ width: 320, height: 667 });
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto("/integrations/");
  await page.getByRole("link", { name: "Install SharedMind", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Install SharedMind", level: 1 })).toBeVisible();
  await page.getByRole("button", { name: "Copy SharedMind endpoint" }).click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(installOrigin + "/mcp");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await expect(page.getByText(installOrigin + "/mcp", { exact: true })).toBeVisible();
  await expect(page.locator('meta[property="og:image"]')).toHaveAttribute("content", installOrigin + "/sharedmind.png");
  await expect(page.getByText("Staging", { exact: true })).toHaveCount(installTarget === "staging" ? 1 : 0);
  const marketplace = page.getByRole("link", { name: "SharedMind plugin catalog" });
  if (installTarget === "production") {
    await expect(marketplace).toHaveAttribute("href", "https://github.com/alliecatowo/sharedmind");
  } else {
    await expect(marketplace).toHaveCount(0);
    await expect(page.getByText("codex plugin marketplace add", { exact: false })).toHaveCount(0);
  }
  const download = page.getByRole("link", { name: "Download plugin ZIP" });
  if (installTarget === "development") {
    await expect(download).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Open the staging ChatGPT installation guide" })).toBeVisible();
    await expect(page.locator('a[href="https://chatgpt.com/plugins"]')).toHaveCount(0);
  } else {
    const pending = page.waitForEvent("download");
    await download.click();
    const file = await pending;
    expect(new URL(file.url()).origin).toBe(new URL(page.url()).origin);
    expect(file.suggestedFilename()).toBe(installTarget === "staging" ? "sharedmind-staging-plugin.zip" : "sharedmind-plugin.zip");
    const stream = await file.createReadStream();
    const hash = createHash("sha256");
    for await (const chunk of stream!) hash.update(chunk);
    const release = await readFile(`../../artifacts/sharedmind-${installTarget}.zip`);
    expect(hash.digest("hex")).toBe(createHash("sha256").update(release).digest("hex"));
  }
  const scan = await new AxeBuilder({ page }).analyze();
  expect(scan.violations.filter(v => v.impact === "serious" || v.impact === "critical")).toEqual([]);
});
