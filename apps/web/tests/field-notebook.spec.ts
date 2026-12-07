import { test, expect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("the public field notebook shows a real sample and a working private guest flow", async ({
  page,
}, info) => {
  const outbound: string[] = [],
    writes: string[] = [];
  page.on("request", (request) => {
    if (
      new URL(request.url()).origin !==
      new URL(page.url() === "about:blank" ? request.url() : page.url()).origin
    )
      outbound.push(request.url());
    if (["POST", "PUT", "PATCH", "DELETE"].includes(request.method()))
      writes.push(request.url());
  });
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    "A shared project your ChatGPT can follow.",
  );
  await expect(
    page.getByRole("link", {
      name: "Open your projects",
      exact: true,
    }),
  ).toHaveAttribute("href", "/projects/");
  await expect(
    page
      .getByRole("navigation", { name: "Main navigation" })
      .getByRole("link", { name: "Install", exact: true }),
  ).toHaveAttribute("href", "/install/");
  await expect(
    page.getByText("For project Tideway, we decided to use waterproof paper.", {
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    page.getByText("Use waterproof paper for the Tideway field notebook.", {
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    page.getByText("Fictional demo notebook", { exact: true }),
  ).toBeVisible();
  await page.screenshot({
    path: join(tmpdir(), `sharedmind-field-home-${info.project.name}.png`),
    fullPage: true,
    animations: "disabled",
  });
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  await page
    .getByRole("button", { name: "Try the browser notebook", exact: true })
    .click();
  const dialog = page.getByRole("dialog");
  await expect(
    dialog.getByRole("button", { name: "Download selected as JSON" }),
  ).toBeDisabled();
  await expect(dialog).toContainText("fictional-field-notebook.json");
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await page
    .getByRole("button", { name: "Use dark theme", exact: true })
    .click();
  await expect(page.locator("html")).toHaveClass(/dark/);
  await page.screenshot({
    path: join(tmpdir(), `sharedmind-field-home-${info.project.name}-dark.png`),
    fullPage: true,
    animations: "disabled",
  });
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  expect(outbound).toEqual([]);
  expect(writes).toEqual([]);
});

test("public navigation and passkey form fit a 320px screen without outside assets", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 780 });
  await page.route("**/api/auth/config", (route) =>
    route.fulfill({ json: { turnstileSiteKey: null } }),
  );
  const outbound: string[] = [];
  page.on("request", (request) => {
    if (
      new URL(request.url()).origin !==
      new URL(page.url() === "about:blank" ? request.url() : page.url()).origin
    )
      outbound.push(request.url());
  });
  await page.goto("/");
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page.getByText("Explore", { exact: true }).click();
  await expect(
    page.getByRole("link", { name: "Install SharedMind", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("link", {
      name: "Browser notebook & Mac Vault",
      exact: true,
    }),
  ).toBeVisible();
  await page.getByText("Explore", { exact: true }).click();
  await page.screenshot({
    path: join(tmpdir(), "sharedmind-field-home-320.png"),
    fullPage: true,
    animations: "disabled",
  });
  await page
    .locator(".site-header")
    .screenshot({
      path: join(tmpdir(), "sharedmind-field-header-320.png"),
      animations: "disabled",
    });
  await page.goto("/register/?next=%2Finvite%2F%3Fcode%3Dsynthetic-invitation");
  await expect(page).toHaveURL(/\/register\/\?next=%2Finvite%2F$/);
  await expect(page.getByText(/This invitation code is invalid/)).toBeVisible();
  await expect(page.getByLabel("Account username")).toBeVisible();
  await expect(
    page.getByRole("button", {
      name: "Create account with passkey",
      exact: true,
    }),
  ).toBeEnabled();
  await expect(
    page.getByRole("link", { name: "Sign in", exact: true }).last(),
  ).toHaveAttribute(
    "href",
    "/login/?next=%2Finvite%2F",
  );
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page.screenshot({
    path: join(tmpdir(), "sharedmind-field-register-320.png"),
    fullPage: true,
    animations: "disabled",
  });
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  await page
    .getByRole("button", { name: "Use dark theme", exact: true })
    .click();
  await page.screenshot({
    path: join(tmpdir(), "sharedmind-field-register-320-dark.png"),
    fullPage: true,
    animations: "disabled",
  });
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  expect(outbound).toEqual([]);
});

for (const path of ["/setup/", "/onboarding/"] as const) {
  test(`the field notebook ${path} keeps real setup controls usable`, async ({
    page,
  }, info) => {
    const data: Record<string, unknown> = {
      "/api/auth/session": {
        user: { id: "synthetic-owner", username: "tideway_demo" },
      },
      "/api/profile": {
        profile:
          path === "/onboarding/"
            ? null
            : {
                userId: "synthetic-owner",
                agentId: "synthetic-agent",
                displayName: "Tideway demo",
                handle: "tideway_demo",
                retentionDays: 30,
              },
      },
      "/api/status": {
        status: {
          profileReady: true,
          oauthAuthorized: false,
          receivingSubscriptionActive: false,
          responseSubscriptionActive: false,
          setupSubscriptionActive: false,
          lastEventDeliveryAt: null,
          lastAgentResponseAt: null,
          setupTestState: "not_run",
          agentReady: false,
        },
      },
    };
    await page.route("**/api/**", (route) =>
      route.fulfill({
        json: data[new URL(route.request().url()).pathname] ?? {},
      }),
    );
    await page.goto(path);
    await expect(page.getByRole("heading", { level: 1 })).toContainText(
      path === "/setup/" ? "Connect your assistant" : "Your public profile",
    );
    if (path === "/setup/") {
      await expect(
        page.getByRole("button", { name: "Run connection test", exact: true }),
      ).toBeDisabled();
      await expect(
        page.getByRole("button", { name: "Copy MCP endpoint", exact: true }),
      ).toBeVisible();
    } else
      await expect(
        page.getByLabel("Display name", { exact: true }),
      ).toBeVisible();
    const name = path.replaceAll("/", "");
    await page.screenshot({
      path: join(tmpdir(), `sharedmind-field-${name}-${info.project.name}.png`),
      fullPage: true,
      animations: "disabled",
    });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    await page
      .getByRole("button", { name: "Use dark theme", exact: true })
      .click();
    await page.screenshot({
      path: join(
        tmpdir(),
        `sharedmind-field-${name}-${info.project.name}-dark.png`,
      ),
      fullPage: true,
      animations: "disabled",
    });
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  });
}
