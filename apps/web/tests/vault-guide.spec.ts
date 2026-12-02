import { expect, test } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

test("local vault guide exposes the real demo command and private library entry point", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto("/vault/");
  await expect(page.getByRole("heading", { name: "Your local vault" })).toBeVisible();
  await page.getByRole("button", { name: "Copy demo command" }).click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe("pnpm vault:demo");
  await expect(page.getByRole("main").getByRole("link", { name: "memory library" })).toHaveAttribute("href", "/memories/");
  const scan = await new AxeBuilder({ page }).analyze();
  expect(scan.violations.filter(v => v.impact === "serious" || v.impact === "critical")).toEqual([]);
});
