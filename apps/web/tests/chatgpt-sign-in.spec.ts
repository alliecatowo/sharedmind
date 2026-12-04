import { expect, test } from "@playwright/test";

test("passkeys remain usable and there is no ChatGPT sign-in control without an enabled provider", async ({ page }) => {
  await page.route("**/api/auth/chatgpt/status", route => route.fulfill({ json: { available: false } }));
  await page.route("**/api/auth/config", route => route.fulfill({ json: { turnstileSiteKey: null } }));
  await page.goto("/login/");
  await expect(page.getByRole("button", { name: "Sign in with passkey" })).toBeEnabled();
  await expect(page.getByRole("button", { name: "Continue with ChatGPT" })).toHaveCount(0);
  await page.goto("/register/");
  await expect(page.getByRole("button", { name: "Create account with passkey" })).toBeEnabled();
  await expect(page.getByRole("button", { name: "Continue with ChatGPT" })).toHaveCount(0);
});

test("configured login preserves the destination and leaves the provider to authenticate the user", async ({ page }) => {
  const fakeProvider = "https://auth.openai.com/website-sign-in-local-test";
  await page.route(fakeProvider, route => route.fulfill({ contentType: "text/html", body: "<h1>Local provider fixture</h1>" }));
  await page.route("**/api/auth/chatgpt/status", route => route.fulfill({ json: { available: true } }));
  const authPath = "/authorize?state=synthetic-return";
  await page.route("**/api/auth/chatgpt/start", async route => {
    expect(route.request().postDataJSON()).toEqual({ mode: "login", next: authPath });
    await route.fulfill({ json: { authorizationUrl: fakeProvider } });
  });
  await page.goto("/login/?next=" + encodeURIComponent(authPath));
  await expect(page.getByRole("button", { name: "Sign in with passkey" })).toBeEnabled();
  const button = page.getByRole("button", { name: "Continue with ChatGPT" });
  await expect(button).toHaveAttribute("data-oai-siwc-button", "");
  await button.click();
  await expect(page.getByRole("heading", { name: "Local provider fixture" })).toBeVisible();
});

test("registration sends the deliberately entered username and displays only a local sign-in failure", async ({ page }) => {
  await page.route("**/api/auth/chatgpt/status", route => route.fulfill({ json: { available: true } }));
  await page.route("**/api/auth/config", route => route.fulfill({ json: { turnstileSiteKey: null } }));
  await page.route("**/api/auth/chatgpt/start", async route => {
    expect(route.request().postDataJSON()).toEqual({ mode: "register", next: null, username: "fictional-owner", turnstileToken: null });
    await route.fulfill({ status: 503, json: { error: "ChatGPT sign-in is temporarily unavailable." } });
  });
  await page.goto("/register/");
  const chatgpt = page.getByRole("button", { name: "Continue with ChatGPT" });
  await chatgpt.click();
  expect(await page.getByLabel("Account username").evaluate((input: HTMLInputElement) => input.validity.valueMissing)).toBe(true);
  await page.getByLabel("Account username").fill("fictional-owner");
  await chatgpt.click();
  await expect(page.getByText("ChatGPT sign-in is temporarily unavailable.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Create account with passkey" })).toBeEnabled();
});

test("a linked owner must confirm removal before the settings control changes sign-in access", async ({ page }) => {
  let linked = true;
  let removals = 0;
  await page.route("**/api/**", async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/auth/chatgpt/status") return route.fulfill({ json: { available: true, hasPasskey: true, linked } });
    if (path === "/api/auth/chatgpt/unlink") {
      expect(route.request().method()).toBe("POST");
      removals++;
      linked = false;
      return route.fulfill({ json: { ok: true } });
    }
    if (path === "/api/auth/session") return route.fulfill({ json: { user: { id: "fixture", username: "fictional-owner" } } });
    if (path === "/api/auth/sessions") return route.fulfill({ json: { sessions: [] } });
    return route.fulfill({ json: { profile: null } });
  });
  await page.goto("/settings/");
  const remove = page.getByRole("button", { name: "Remove ChatGPT sign-in", exact: true });
  await remove.click();
  expect(removals).toBe(0);
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  expect(removals).toBe(0);
  await remove.click();
  await page.getByRole("button", { name: "Confirm removal", exact: true }).click();
  await expect(page.getByRole("button", { name: "Link ChatGPT sign-in" })).toBeVisible();
  expect(removals).toBe(1);
});

test("GitHub sign-in preserves the destination and opens only the configured provider", async ({ page }) => {
  await page.route("**/api/auth/chatgpt/status", route => route.fulfill({ json: { available: false } }));
  await page.route("**/api/auth/github/status", route => route.fulfill({ json: { available: true } }));
  await page.route("**/api/auth/github/start", async route => {
    expect(route.request().postDataJSON()).toEqual({ mode: "login", next: "/board/" });
    await route.fulfill({ json: { authorizationUrl: "https://github.com/login/oauth/authorize?state=synthetic" } });
  });
  await page.route("https://github.com/login/oauth/authorize?state=synthetic", route =>
    route.fulfill({ contentType: "text/html", body: "<h1>Fixture GitHub authorization</h1>" }));
  await page.goto("/login/?next=%2Fboard%2F");
  await page.getByRole("button", { name: "Continue with GitHub" }).click();
  await expect(page.getByRole("heading", {name:"Fixture GitHub authorization"})).toBeVisible();
});
