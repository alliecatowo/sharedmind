import { test, expect } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
test.use({ trace: "off", screenshot: "off" });
test.skip(
  !process.env.SHAREDMIND_LIVE,
  "Run explicitly against deployed staging.",
);
test("deployed static assets, CSP hydration, private reviewer dashboard and themes", async ({
  page,
}, info) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toContainText(
    "My GPT talks",
  );
  await page.getByRole("button", { name: "Use dark theme" }).click();
  await expect(page.locator("html")).toHaveClass(/dark/);
  await page.screenshot({
    path: `test-results/live-landing-dark-${info.project.name}.png`,
    fullPage: true,
  });
  await page.getByRole("button", { name: "Use light theme" }).click();
  const secrets = JSON.parse(
    fs.readFileSync(
      path.resolve(process.cwd(), "../../.sharedmind/staging-secrets.json"),
      "utf8",
    ),
  );
  await page.goto("/reviewer");
  await page.getByLabel("Reviewer password").fill(secrets.REVIEW_CREDENTIAL_A);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/dashboard/);
  await expect(page.getByRole("heading", { level: 1 })).toContainText(
    "Welcome",
  );
  await page.screenshot({
    path: `test-results/live-dashboard-${info.project.name}.png`,
    fullPage: true,
  });
  await page.goto("/setup/");
  await expect(page.getByRole("heading", { level: 1 })).toContainText(
    "Give your assistant a bridge",
  );
  await page.goto("/diagnostics/");
  await expect(page.getByRole("heading", { level: 1 })).toContainText(
    "See where the signal went",
  );
  expect(errors).toEqual([]);
});
