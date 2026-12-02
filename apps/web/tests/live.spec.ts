import { test, expect } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
test.use({ trace: "off", screenshot: "off" });
test.skip(
  !process.env.SHAREDMIND_LIVE,
  "Run explicitly against an approved deployed origin.",
);
function matchesOrigin(baseURL: string | undefined, expected: string) {
  try {
    return new URL(baseURL ?? "").origin === expected;
  } catch {
    return false;
  }
}
test("deployed static assets, CSP hydration, private reviewer dashboard and themes", async ({
  page,
  baseURL,
}, info) => {
  test.skip(
    !matchesOrigin(
      baseURL,
      "https://sharedmind-staging.alliecatowo.workers.dev",
    ),
    "Reviewer credentials may be used only on the approved staging origin.",
  );
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  // Asset-only diagnostics intentionally omit all request bodies and queries.
  page.on("requestfailed", (request) => {
    if (["script", "stylesheet"].includes(request.resourceType()))
      console.error(
        "Asset request failed",
        new URL(request.url()).pathname,
        request.failure()?.errorText,
      );
  });
  page.on("response", (response) => {
    if (
      ["script", "stylesheet"].includes(response.request().resourceType()) &&
      response.status() >= 400
    )
      console.error(
        "Asset HTTP failure",
        new URL(response.url()).pathname,
        response.status(),
      );
  });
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
  await page.goto("/reviewer");
  expect(new URL(page.url()).origin).toBe(
    "https://sharedmind-staging.alliecatowo.workers.dev",
  );
  const secrets = JSON.parse(
    fs.readFileSync(
      path.resolve(process.cwd(), "../../.sharedmind/staging-secrets.json"),
      "utf8",
    ),
  );
  await page.getByLabel("Reviewer password").fill(secrets.REVIEW_CREDENTIAL_B);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/dashboard/);
  await expect(page.getByRole("heading", { level: 1 })).toContainText(
    "Welcome",
  );
  await page.screenshot({
    path: `test-results/live-dashboard-${info.project.name}.png`,
    fullPage: true,
  });
  const statusLoaded = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/status" &&
      response.status() === 200,
  );
  await page.goto("/setup/");
  const { status } = await (await statusLoaded).json();
  await expect(
    page.getByText("SharedMind profile", { exact: true }).locator(".."),
  ).toContainText(status.profileReady ? "Active" : "Not connected");
  await expect(page.getByRole("heading", { level: 1 })).toContainText(
    "Give your assistant a bridge",
  );
  await expect(
    page.getByRole("link", { name: "Open ChatGPT Plugins", exact: true }),
  ).toHaveAttribute("href", "https://chatgpt.com/plugins");
  await expect(
    page.getByText(`${new URL(page.url()).origin}/mcp`, { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", {
      name: "Check your ChatGPT access",
      exact: true,
    }),
  ).toBeVisible();
  await page.screenshot({
    path: `test-results/live-setup-${info.project.name}.png`,
    fullPage: true,
  });
  await page.goto("/diagnostics/");
  await expect(page.getByRole("heading", { level: 1 })).toContainText(
    "See where the signal went",
  );
  expect(errors).toEqual([]);
});

test("production public pages render with working themes and usable registration", async ({
  page,
  baseURL,
}, info) => {
  test.skip(
    !matchesOrigin(baseURL, "https://sharedmind.alliecatowo.workers.dev"),
    "Production smoke runs only on the approved production origin.",
  );
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toContainText(
    "My GPT talks",
  );
  await expect(
    page.getByRole("button", { name: "Use dark theme" }),
  ).toBeEnabled();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  await page.screenshot({
    path: `test-results/production-landing-${info.project.name}.png`,
    fullPage: true,
  });
  await page.getByRole("button", { name: "Use dark theme" }).click();
  await expect(page.locator("html")).toHaveClass(/dark/);
  await page.screenshot({
    path: `test-results/production-landing-dark-${info.project.name}.png`,
    fullPage: true,
  });
  await page
    .getByRole("link", { name: "Connect your assistant", exact: true })
    .click();
  await expect(page).toHaveURL(/register/);
  await expect(page.getByLabel("Account username")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Create account with passkey" }),
  ).toBeVisible();
  expect(errors).toEqual([]);
});
