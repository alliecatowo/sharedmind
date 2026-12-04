import { test, expect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

test("a visitor can change a fictional project and carry the updated handoff into another chat", async ({
  page,
  context,
}, info) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const writeRequests: string[] = [];
  page.on("request", (request) => {
    const method = request.method();
    if (method !== "GET" && method !== "HEAD") writeRequests.push(method);
  });

  await page.goto("/");
  await page.getByRole("link", { name: "Try a sample project" }).click();
  await expect(page.getByRole("heading", { name: "Tideway field guide" })).toBeVisible();
  await page.getByLabel("Your wording").fill("Choose A6 paper for the pocket edition.");
  await page.getByRole("button", { name: "Add entry", exact: true }).click();
  await expect(page.getByText("Revision 5", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "View handoff" }).click();
  await page.getByRole("button", { name: "Copy handoff" }).click();

  const text = await page.evaluate(() => navigator.clipboard.readText());
  expect(text).toContain("Choose A6 paper for the pocket edition.");
  expect(text).toContain("Revision 5");
  expect(text).toContain("Maya");
  expect(text).toContain("sample-route");

  expect(writeRequests).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);

  await page.getByRole("button", { name: "Project canvas" }).click();
  await page.screenshot({
    path: `test-results/project-sample-${info.project.name}.png`,
    fullPage: true,
  });
});
