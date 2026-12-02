import { test, expect } from "@playwright/test";
test.use({ trace: "off", screenshot: "off" });
test.skip(
  !process.env.SHAREDMIND_AUTH_E2E,
  "Run explicitly against the local Worker with WebAuthn.",
);
test("real passkey register, onboarding, sign out and login", async ({
  page,
  context,
}, info) => {
  test.skip(
    info.project.name !== "desktop",
    "Virtual WebAuthn uses Chrome DevTools.",
  );
  const cdp = await context.newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      transport: "internal",
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
  const suffix = Date.now().toString(36);
  const username = `qa_${suffix}`;
  await page.goto("/register/");
  await page.getByLabel("Account username").fill(username);
  await page
    .getByRole("button", { name: "Create account with passkey" })
    .click();
  await expect(page).toHaveURL(/onboarding/, { timeout: 15000 });
  await page.getByLabel("Display name").fill("Synthetic Browser Test");
  await page.getByLabel("Unique handle").fill(username);
  await page.getByRole("button", { name: "Save and connect ChatGPT" }).click();
  await expect(page).toHaveURL(/setup/);
  await page.goto("/dashboard/");
  await expect(page.getByRole("heading", { level: 1 })).toContainText(
    "Synthetic Browser Test",
  );
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await expect(page).toHaveURL(/login/);
  await page.getByRole("button", { name: "Sign in with passkey" }).click();
  await expect(page).toHaveURL(/dashboard/, { timeout: 15000 });
  await page.goto("/settings/");
  await expect(page.getByLabel("Display name")).toHaveValue(
    "Synthetic Browser Test",
  );
  await page.getByRole("button", { name: "Delete account…" }).click();
  await page.getByLabel("Type your account username to confirm").fill(username);
  await page
    .getByRole("button", { name: "Permanently delete account" })
    .click();
  await expect(page).toHaveURL(/\/$/);
  const session = await page.request.get("/api/auth/session");
  expect(await session.json()).toEqual({ user: null });
});
