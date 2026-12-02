import { expect, test } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

test("the homepage links to a guide separating the browser notebook from the private Mac app", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto("/");
  await page.getByRole("link", { name: "Local Vault guide" }).click();
  await expect(page).toHaveURL("/vault/");
  await expect(page.getByRole("heading", { name: "Your local vault" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Browser notebook" })).toBeVisible();
  const notebook = page.getByRole("button", { name: "Try the browser notebook" });
  await notebook.click();
  await expect(page.getByRole("dialog")).toContainText("fictional-field-notebook.json");
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await expect(notebook).toBeFocused();
  await expect(page.getByText("The download requires access to the private SharedMind repository.", { exact: false })).toBeVisible();
  await expect(page.getByRole("link", { name: "Open installed Mac demo" })).toHaveAttribute("href", "sharedmind-vault://demo");
  await expect(page.getByRole("link", { name: "Mac alpha release on GitHub" })).toHaveAttribute("href", /github\.com\/alliecatowo\/sharedmind\/releases\/tag\/vault-/);
  await page.getByRole("button", { name: "Copy demo command" }).click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe("pnpm vault:demo");
  await expect(page.getByRole("main").getByRole("link", { name: "memory library" })).toHaveAttribute("href", "/memories/");
  const scan = await new AxeBuilder({ page }).analyze();
  expect(scan.violations.filter(v => v.impact === "serious" || v.impact === "critical")).toEqual([]);
  await page.getByRole("link", { name: "Back to home" }).click();
  await expect(page).toHaveURL("/");
  await expect(page.getByRole("button", { name: "Try the browser notebook" })).toBeVisible();
});
