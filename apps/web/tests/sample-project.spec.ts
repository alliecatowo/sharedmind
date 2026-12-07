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

test("a second assistant can cite the revised decision until its sample reader key is revoked", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto("/sample-project/");
  const original = "Start the route at the footbridge and finish at the bird hide.";
  const replacement = "Meet at the north sluice and finish beside the signal box.";
  const source = page.locator("#sample-route");
  await source.getByRole("button", { name: "Revise decision" }).click();
  await expect(page.getByRole("button", { name: "Save revision" })).toBeDisabled();
  await page.getByLabel("Revised decision").fill("Discarded draft.");
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(source).toBeFocused();
  await expect(source).toContainText(original);
  await expect(page.getByText("Revision 4", { exact: true })).toBeVisible();

  await source.getByRole("button", { name: "Revise decision" }).click();
  await page.getByLabel("Revised decision").fill(replacement);
  await page.getByRole("button", { name: "Save revision" }).click();
  await expect(source).toBeFocused();
  await expect(source).toContainText("Maya · v2 · Edited by You");
  await expect(page.getByText("Revision 5", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "View handoff" }).click();
  const reader = page.getByRole("region", { name: "Field editor’s handoff" });
  await expect(reader.locator("blockquote")).toContainText(replacement);
  await expect(reader.locator("blockquote")).toContainText("Maya · v2 · Edited by You");
  await reader.getByRole("button", { name: "View source" }).click();
  await expect(source).toBeFocused();

  await page.getByRole("button", { name: "Agent handoff", exact: true }).click();
  await reader.getByRole("button", { name: "Copy handoff" }).click();
  const snapshot = await page.evaluate(() => navigator.clipboard.readText());
  expect(snapshot).toContain("Written by Maya (@maya)");
  expect(snapshot).toContain("Last edited by You");
  expect(snapshot).toContain(replacement);
  expect(snapshot).not.toContain(original);

  await page.getByRole("button", { name: "Revoke reader key" }).click();
  await expect(reader.getByRole("heading", { name: "Reader access revoked" })).toBeVisible();
  await expect(reader).not.toContainText(replacement);
  await expect(reader.getByRole("button", { name: "Copy handoff" })).toHaveCount(0);
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(snapshot);
  await page.getByRole("button", { name: "Project canvas", exact: true }).click();
  await expect(source).toContainText(replacement);
  await expect(page.getByText("Revision 5", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Agent handoff", exact: true }).click();
  await expect(reader.getByRole("heading", { name: "Reader access revoked" })).toBeVisible();
  await page.getByRole("button", { name: "Give reader a new key" }).click();
  await expect(reader.locator("blockquote")).toContainText(replacement);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);

  await page.getByRole("button", { name: "Reset sample" }).click();
  await expect(source).toContainText(original);
  await expect(page.getByText("Revision 4", { exact: true })).toBeVisible();
});
