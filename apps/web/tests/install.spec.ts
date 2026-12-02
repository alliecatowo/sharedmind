import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

test("a visitor can find setup and download the exact production plugin", async ({ page, context, isMobile }) => {
  if (isMobile) await page.setViewportSize({ width: 320, height: 667 });
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto("/integrations/");
  await page.getByRole("link", { name: "Install SharedMind", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Install SharedMind", level: 1 })).toBeVisible();
  await page.getByRole("button", { name: "Copy SharedMind endpoint" }).click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe("https://sharedmind.alliecatowo.workers.dev/mcp");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await expect(page.getByRole("link", { name: "SharedMind plugin catalog" })).toHaveAttribute("href", "https://github.com/alliecatowo/sharedmind-plugins");
  const pending = page.waitForEvent("download");
  await page.getByRole("link", { name: "Download plugin ZIP" }).click();
  const file = await pending;
  expect(file.suggestedFilename()).toBe("sharedmind-plugin.zip");
  const stream = await file.createReadStream();
  const hash = createHash("sha256");
  for await (const chunk of stream!) hash.update(chunk);
  const release = await readFile("../../artifacts/sharedmind-production.zip");
  expect(hash.digest("hex")).toBe(createHash("sha256").update(release).digest("hex"));
  const scan = await new AxeBuilder({ page }).analyze();
  expect(scan.violations.filter(v => v.impact === "serious" || v.impact === "critical")).toEqual([]);
});
