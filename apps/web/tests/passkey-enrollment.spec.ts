import { expect, test } from "@playwright/test";

test("Settings enrolls a passkey through the device and returns a stale owner to the sign-in page", async ({ page, baseURL }) => {
  const origin = new URL(baseURL!);
  // WebAuthn accepts localhost as a secure testing origin and rejects IP literals.
  if (origin.hostname === "127.0.0.1") origin.hostname = "localhost";
  const browser = await page.context().newCDPSession(page);
  await browser.send("WebAuthn.enable");
  await browser.send("WebAuthn.addVirtualAuthenticator", { options: {
    protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true,
    isUserVerified: true, automaticPresenceSimulation: true,
  } });
  let count = 0;
  let canEnroll = true;
  let signedOut = false;
  const challenge = Buffer.from("fixture-passkey-enrollment-challenge").toString("base64url");
  await page.route("**/api/**", async route => {
    const path = new URL(route.request().url()).pathname;
    let result: unknown = {};
    if (path === "/api/auth/session") result = { user: signedOut ? null : { id: "fixture", username: "synthetic-owner" } };
    if (path === "/api/auth/sessions") result = { sessions: [] };
    if (path === "/api/auth/passkeys") result = { count, canEnroll };
    if (path === "/api/auth/passkeys/options") result = {
      rp: { name: "SharedMind", id: origin.hostname },
      user: { id: Buffer.from("fixture").toString("base64url"), name: "synthetic-owner", displayName: "Synthetic owner" },
      challenge, pubKeyCredParams: [{ type: "public-key", alg: -7 }],
      authenticatorSelection: { residentKey: "required", userVerification: "required" },
    };
    if (path === "/api/auth/passkeys/verify") {
      const { credential } = route.request().postDataJSON();
      const client = JSON.parse(Buffer.from(credential.response.clientDataJSON, "base64url").toString());
      expect(client).toMatchObject({ type: "webauthn.create", challenge });
      count++;
      result = { ok: true };
    }
    if (path === "/api/auth/logout") {
      signedOut = true;
      result = { ok: true };
    }
    await route.fulfill({ json: result });
  });
  await page.goto(new URL("/settings/", origin).href);
  await page.getByRole("button", { name: "Add a passkey" }).click();
  await expect(page.getByText("Passkey added to synthetic-owner.")).toBeVisible();
  await expect(page.getByText("1 passkey registered for synthetic-owner.")).toBeVisible();
  canEnroll = false;
  await page.reload();
  await page.getByRole("button", { name: "Sign out and sign in again" }).click();
  await expect(page).toHaveURL(/\/login\/\?next=%2Fsettings%2F%23passkeys$/);
  expect(signedOut).toBe(true);
});
