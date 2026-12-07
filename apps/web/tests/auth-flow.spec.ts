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
  const destination = `/conversation/?id=${crypto.randomUUID()}`;
  await page.goto(destination);
  await page.getByRole("link", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(/\/login\//);
  await page
    .getByRole("link", { name: "Create an account", exact: true })
    .click();
  await expect(page).toHaveURL(/\/register\//);
  await page.getByLabel("Account username").fill(username);
  await page
    .getByRole("button", { name: "Create account with passkey" })
    .click();
  await expect(page).toHaveURL(/onboarding/, { timeout: 15000 });
  await page.getByLabel("Display name").fill("Synthetic Browser Test");
  await page.getByLabel("Unique handle").fill(username);
  expect(new URL(page.url()).searchParams.get("next") === destination).toBe(
    true,
  );
  await page.getByRole("button", { name: "Save and continue" }).click();
  await expect(page).toHaveURL(/\/conversation\//);
  expect(
    new URL(page.url()).pathname + new URL(page.url()).search === destination,
  ).toBe(true);
  await expect(
    page.getByRole("alert").filter({ hasText: "Conversation was not found" }),
  ).toBeVisible();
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

test("fresh invitation recipient keeps destination through registration and required profile", async ({
  browser,
  baseURL,
}, info) => {
  test.skip(
    info.project.name !== "desktop",
    "Virtual WebAuthn uses Chrome DevTools.",
  );
  const origin = new URL(baseURL!).origin;
  const owner = await browser.newContext({ baseURL });
  const recipient = await browser.newContext({ baseURL });
  const suffix = Date.now().toString(36);
  const ownerName = `owner_${suffix}`;
  const recipientName = `guest_${suffix}`;
  try {
    for (const context of [owner, recipient]) {
      const page = await context.newPage();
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
    }
    const first = owner.pages()[0];
    await first.goto("/register/");
    await first.getByLabel("Account username").fill(ownerName);
    await first
      .getByRole("button", { name: "Create account with passkey" })
      .click();
    await expect(first).toHaveURL(/onboarding/);
    await first.getByLabel("Display name").fill("Synthetic Inviter");
    await first.getByLabel("Unique handle").fill(ownerName);
    await first
      .getByRole("button", { name: "Save and connect ChatGPT" })
      .click();
    await expect(first).toHaveURL(/setup/);
    const response = await owner.request.post("/api/invitations", {
      headers: { Origin: origin },
      data: {},
    });
    expect(response.ok()).toBe(true);
    const { invitation } = await response.json();
    const returnTo = "/invite/";
    const guest = recipient.pages()[0];
    await guest.goto(returnTo + "#code=" + invitation.code);
    await guest.getByRole("link", { name: "Sign in to review" }).click();
    await expect(guest).toHaveURL(/\/login\//);
    expect(new URL(guest.url()).searchParams.get("next") === returnTo).toBe(
      true,
    );
    await guest
      .getByRole("link", { name: "Create an account", exact: true })
      .click();
    await expect(guest).toHaveURL(/\/register\//);
    expect(new URL(guest.url()).searchParams.get("next") === returnTo).toBe(
      true,
    );
    await guest
      .getByRole("link", { name: "Sign in", exact: true })
      .last()
      .click();
    await expect(guest).toHaveURL(/\/login\//);
    expect(new URL(guest.url()).searchParams.get("next") === returnTo).toBe(
      true,
    );
    await guest
      .getByRole("link", { name: "Create an account", exact: true })
      .click();
    await guest.getByLabel("Account username").fill(recipientName);
    await guest
      .getByRole("button", { name: "Create account with passkey" })
      .click();
    await expect(guest).toHaveURL(/onboarding/);
    expect(new URL(guest.url()).searchParams.get("next") === returnTo).toBe(
      true,
    );
    // A session without an agent profile must still complete onboarding after login.
    await recipient.request.post("/api/auth/logout", {
      headers: { Origin: origin },
      data: {},
    });
    await guest.goto(`/login/?next=${encodeURIComponent(returnTo)}`);
    await guest.getByRole("button", { name: "Sign in with passkey" }).click();
    await expect(guest).toHaveURL(/onboarding/);
    expect(new URL(guest.url()).searchParams.get("next") === returnTo).toBe(
      true,
    );
    await guest.getByLabel("Display name").fill("Synthetic Recipient");
    await guest.getByLabel("Unique handle").fill(recipientName);
    await guest.getByRole("button", { name: "Save and continue" }).click();
    await expect(guest).toHaveURL(/\/invite\//);
    await expect(guest).toHaveURL((url) => url.pathname === returnTo && !url.search && !url.hash);
    await expect(guest.getByRole("heading", { name: "Connect with Synthetic Inviter?" })).toBeVisible();
    await expect(guest.getByText("@" + ownerName, { exact: false })).toBeVisible();
    await expect(guest.getByText(/You’re connecting as/)).toContainText(`Synthetic Recipient (@${recipientName})`);
    const unreviewed = await recipient.request.post("/api/invitations/accept", {
      headers: { Origin: origin },
      data: { code: invitation.code },
    });
    expect(unreviewed.status()).toBe(409);
    for (const account of [owner, recipient]) {
      const contacts = await account.request.get("/api/connections");
      expect((await contacts.json()).connections).toHaveLength(0);
    }
    await guest.getByRole("button", { name: "Accept invitation" }).click();
    await expect(
      guest.getByText("You’re connected with Synthetic Inviter.", {
        exact: false,
      }),
    ).toBeVisible();
    // A real released request citation must survive sign-out and passkey login.
    const question = "Which outdoor lunch would you suggest this weekend?";
    const recipientProfile = await (
      await recipient.request.get("/api/profile")
    ).json();
    const sent = await owner.request.post("/api/conversations", {
      headers: { Origin: origin },
      data: {
        agentId: recipientProfile.profile.agentId,
        topic: "food",
        question,
        idempotencyKey: crypto.randomUUID(),
      },
    });
    expect(sent.ok()).toBe(true);
    const { receipt } = await sent.json();
    const citation = `/conversation/?id=${encodeURIComponent(receipt.conversationId)}`;
    await recipient.request.post("/api/auth/logout", {
      headers: { Origin: origin },
      data: {},
    });
    await guest.goto(citation);
    await guest.getByRole("link", { name: "Sign in", exact: true }).click();
    await expect(guest).toHaveURL(/\/login\//);
    expect(new URL(guest.url()).searchParams.get("next") === citation).toBe(
      true,
    );
    await guest.getByRole("button", { name: "Sign in with passkey" }).click();
    await expect(guest).toHaveURL(/\/conversation\//);
    expect(
      new URL(guest.url()).searchParams.get("id") === receipt.conversationId,
    ).toBe(true);
    await expect(guest.getByText(question, { exact: true })).toBeVisible();
    await test.step("the invited viewer signs in and opens the exact cited project entry", async () => {
      const headers = { Origin: origin };
      const contacts = await owner.request.get("/api/connections");
      expect(contacts.ok()).toBe(true);
      const { connections } = await contacts.json();
      const title = "Synthetic project citation";
      const response = await owner.request.post("/api/projects", {
        headers, data: { title, idempotencyKey: crypto.randomUUID() },
      });
      expect(response.status()).toBe(201);
      const { project } = await response.json();
      const projectPath = "/api/projects/" + project.id;
      const wording = "Use the eastern studio door for the paper delivery.";
      const created = await owner.request.post(projectPath + "/entries", {
        headers, data: { kind: "decision", text: wording, idempotencyKey: crypto.randomUUID() },
      });
      expect(created.status()).toBe(201);
      const { entryId } = await created.json();
      const invited = await owner.request.post(projectPath + "/members", {
        headers, data: { connectionId: connections[0].id, role: "viewer", idempotencyKey: crypto.randomUUID() },
      });
      expect(invited.status()).toBe(200);
      const source = "/projects/?id=" + project.id + "#entry-" + entryId;
      expect((await recipient.request.get(projectPath)).status()).toBe(404);
      expect((await recipient.request.post("/api/auth/logout", { headers, data: {} })).ok()).toBe(true);
      const invitationLookups: string[] = [];
      guest.on("request", req => {
        const url = new URL(req.url());
        if (req.method() === "GET" && url.origin === origin &&
            (url.pathname === "/api/projects" || url.pathname.endsWith("/my-invitation"))) {
          invitationLookups.push(url.pathname);
        }
      });
      await guest.goto(source);
      await guest.getByRole("link", { name: "Sign in", exact: true }).click();
      await expect(guest).toHaveURL(url => url.pathname === "/login/" && url.searchParams.get("next") === source);
      await guest.getByRole("button", { name: "Sign in with passkey" }).click();
      await expect(guest).toHaveURL(origin + source);
      const review = guest.getByRole("region", { name: "Invitation to " + title });
      await expect(review).toContainText("Synthetic Inviter");
      await expect(review).toContainText("invited you as a viewer");
      await expect(review).toContainText(recipientName);
      expect(new Set(invitationLookups)).toEqual(new Set([projectPath + "/my-invitation"]));
      await expect(guest.getByText(wording, { exact: true })).toHaveCount(0);
      const acceptances: string[] = [];
      guest.on("request", req => {
        if (req.method() === "POST" && req.url().startsWith(origin + projectPath + "/members/") &&
            req.url().endsWith("/respond")) acceptances.push(req.postDataJSON().decision);
      });
      await review.getByRole("button", { name: "Accept and open source" }).click();
      const entry = guest.getByRole("article", { name: "Cited decision" });
      await expect(entry).toBeFocused();
      await expect(entry).toHaveAttribute("id", "entry-" + entryId);
      await expect(entry).toContainText(wording);
      await expect(guest).toHaveURL(origin + source);
      expect(acceptances).toEqual(["accept"]);
      const canvas = await recipient.request.get(projectPath);
      expect(canvas.ok()).toBe(true);
      expect((await canvas.json()).project.role).toBe("viewer");
      const denied = await recipient.request.post(projectPath + "/entries", {
        headers, data: { kind: "note", text: "Viewer edit check.", idempotencyKey: crypto.randomUUID() },
      });
      expect(denied.status()).toBe(403);
    });
  } finally {
    for (const [context, username] of [
      [owner, ownerName],
      [recipient, recipientName],
    ] as const) {
      await context.request
        .post("/api/auth/delete", {
          headers: { Origin: origin },
          data: { confirmation: username },
        })
        .catch(() => {});
      await context.close();
    }
  }
});
