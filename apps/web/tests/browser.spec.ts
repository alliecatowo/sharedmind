import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
const now = "2026-12-01T18:00:00Z";
const policy = {
  food: "approval",
  hobbies: "approval",
  entertainment: "approval",
  other: "approval",
};
const connection = {
  id: "test-connection",
  state: "active",
  agentId: "test-peer",
  handle: "synthetic_sam",
  displayName: "Synthetic Sam",
  createdAt: now,
  revokedAt: null,
  policy,
};
const conversation = {
  id: "test-conversation",
  connectionId: connection.id,
  state: "awaiting_approval",
  direction: "outgoing",
  topic: "food",
  peer: {
    agentId: "test-peer",
    handle: "synthetic_sam",
    displayName: "Synthetic Sam",
  },
  createdAt: now,
  updatedAt: now,
  expiresAt: "2026-12-02T18:00:00Z",
  messages: [
    {
      id: "test-message",
      kind: "request",
      text: "Synthetic test: what food would you enjoy?",
      senderUserId: "test-user",
      createdAt: now,
    },
  ],
};
async function fixtures(page: Page) {
  await page.route("**/api/**", async (route) => {
    const p = new URL(route.request().url()).pathname;
    const payload: Record<string, unknown> = {
      "/api/auth/session": {
        user: { id: "test-user", username: "synthetic_test" },
      },
      "/api/auth/config": { turnstileSiteKey: null },
      "/api/auth/sessions": {
        sessions: [
          { id: "test-session", current: true, createdAt: now, expiresAt: now },
        ],
      },
      "/api/profile": {
        profile: {
          userId: "test-user",
          agentId: "test-agent",
          displayName: "Synthetic Alex",
          handle: "synthetic_alex",
          retentionDays: 30,
        },
      },
      "/api/status": {
        status: {
          profileReady: true,
          oauthAuthorized: false,
          receivingSubscriptionActive: false,
          responseSubscriptionActive: false,
          lastEventDeliveryAt: null,
          lastAgentResponseAt: null,
          agentReady: false,
          setupTestState: "not_run",
        },
      },
      "/api/connections": { connections: [connection] },
      "/api/invitations": { invitations: [] },
      "/api/conversations": { conversations: [conversation] },
      "/api/conversations/test-conversation": { conversation },
      "/api/approvals": {
        approvals: [
          {
            id: "test-approval",
            conversationId: conversation.id,
            topic: "food",
            proposedText: "Synthetic proposed response for approval.",
            createdAt: now,
            expiresAt: now,
          },
        ],
      },
      "/api/event-diagnostics": { subscriptions: [], deliveries: [] },
    };
    await route.fulfill({
      json: payload[p] ?? { receipt: { state: "approved" } },
    });
  });
}
test("landing renders clearly at desktop and mobile, toggles themes and passes accessibility", async ({
  page,
}, info) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toContainText(
    "A shared project",
  );
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  await page.screenshot({
    path: `test-results/landing-${info.project.name}.png`,
    fullPage: true,
  });
  const scan = await new AxeBuilder({ page }).analyze();
  expect(scan.violations).toEqual([]);
  await page.getByRole("button", { name: "Use dark theme" }).click();
  await expect(page.locator("html")).toHaveClass(/dark/);
  await page.screenshot({
    path: `test-results/landing-dark-${info.project.name}.png`,
    fullPage: true,
  });
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  await page.keyboard.press("Tab");
  expect(
    await page.evaluate(() => document.activeElement?.tagName !== "BODY"),
  ).toBe(true);
});
test("authenticated synthetic workflow renders and approvals submit exact decisions", async ({
  page,
}, info) => {
  await fixtures(page);
  await page.goto("/dashboard/");
  await expect(
    page.getByRole("heading", { name: "Welcome, Synthetic Alex." }),
  ).toBeVisible();
  await expect(
    page.getByText("Not connected", { exact: true }).first(),
  ).toBeVisible();
  await page.screenshot({
    path: `test-results/dashboard-${info.project.name}.png`,
    fullPage: true,
  });
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  await page.goto("/connections/");
  await page.getByRole("button", { name: "Permissions", exact: true }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(
    page.getByRole("dialog").getByText("General messages"),
  ).toBeVisible();
  await page.getByRole("button", { name: "Review general and preset replies" }).click();
  const save = page.waitForRequest(r => r.url().endsWith("/policy") && r.method() === "PATCH");
  await page.getByRole("button", { name: "Save permissions" }).click();
  expect((await save).postDataJSON()).toEqual(policy);
  await page.goto("/approvals/");
  await expect(
    page.getByText("Synthetic proposed response for approval."),
  ).toBeVisible();
  const submitted = page.waitForRequest(
    (r) =>
      r.url().endsWith("/api/approvals/test-approval") && r.method() === "POST",
  );
  await page.getByRole("button", { name: "Approve this exact reply" }).click();
  expect((await submitted).postDataJSON()).toEqual({ decision: "approve" });
});
test("an open approval queue picks up a new private draft without navigation", async ({ page }) => {
  await fixtures(page);
  const state: { draft?: { id: string; peerHandle: string; conversationId: string; topic: string; proposedText: string; createdAt: string; expiresAt: string } } = {};
  await page.route("**/api/approvals", route => route.fulfill({ json: { approvals: state.draft ? [state.draft] : [] } }));
  await page.goto("/approvals/");
  await expect(page.getByText("Nothing waiting on your say-so.")).toBeVisible();
  state.draft = { id: "example-draft", peerHandle: "synthetic_sam", conversationId: "example-exchange", topic: "hobbies",
    proposedText: "The fictional notebook has a blue cover.", createdAt: now, expiresAt: now };
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(page.getByText(state.draft.proposedText)).toBeVisible();
  await expect(page.getByText("Reply to @synthetic_sam")).toBeVisible();
  await expect(page.getByRole("button", { name: "Approve this exact reply" })).toBeEnabled();
  await page.route("**/api/approvals", route => route.fulfill({ status: 403, json: { error: "Access ended." } }));
  await page.getByRole("button", { name: "Refresh approvals" }).click();
  await expect(page.getByText("Access ended.")).toBeVisible();
  await expect(page.getByText(state.draft.proposedText)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Approve this exact reply" })).toHaveCount(0);
});
for (const path of [
  "/setup/",
  "/onboarding/",
  "/conversations/",
  "/conversation/?id=test-conversation",
  "/permissions/",
  "/settings/",
  "/diagnostics/",
  "/invite/?code=synthetic-invitation",
]) {
  test(`account page fits the viewport and is accessible on ${path}`, async ({
    page,
  }) => {
    await fixtures(page);
    await page.goto(path);
    await page.waitForLoadState("networkidle");
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
      path,
    ).toBe(true);
    expect((await new AxeBuilder({ page }).analyze()).violations, path).toEqual(
      [],
    );
    await page.getByRole("button", { name: "Use dark theme" }).click();
    expect(
      (await new AxeBuilder({ page }).analyze()).violations,
      `${path} dark`,
    ).toEqual([]);
    await page.getByRole("button", { name: "Use light theme" }).click();
  });
}
test("public auth and legal pages are accessible and support sends a real-shaped ticket", async ({
  page,
}) => {
  await fixtures(page);
  for (const path of [
    "/how-it-works/",
    "/register/",
    "/login/",
    "/privacy/",
    "/terms/",
    "/support/",
  ]) {
    await page.goto(path);
    await page.waitForLoadState("networkidle");
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
      path,
    ).toBe(true);
    expect((await new AxeBuilder({ page }).analyze()).violations, path).toEqual(
      [],
    );
    await page.getByRole("button", { name: "Use dark theme" }).click();
    expect(
      (await new AxeBuilder({ page }).analyze()).violations,
      `${path} dark`,
    ).toEqual([]);
    await page.getByRole("button", { name: "Use light theme" }).click();
  }
  await page.getByLabel("Reply email").fill("test@example.invalid");
  await page
    .getByLabel("How can we help?")
    .fill("Synthetic test support ticket, no private data.");
  const submitted = page.waitForRequest(
    (r) => r.url().endsWith("/api/support") && r.method() === "POST",
  );
  await page.getByRole("button", { name: "Send support request" }).click();
  expect((await submitted).postDataJSON()).toEqual({
    email: "test@example.invalid",
    message: "Synthetic test support ticket, no private data.",
  });
});

test("retrying an unchanged message draft preserves its idempotency key", async ({
  page,
}) => {
  await fixtures(page);
  const keys: string[] = [];
  await page.route("**/api/outgoing-drafts", async (route) => {
    if (route.request().method() === "GET") {
      await route.fallback();
      return;
    }
    keys.push(route.request().postDataJSON().idempotencyKey);
    await route.fulfill(
      keys.length === 1
        ? {
            status: 503,
            json: {
              error: { message: "Synthetic temporary failure. Retry safely." },
            },
          }
        : { json: { draft: { id: "test-draft" } } },
    );
  });
  await page.goto("/conversations/");
  await page.getByRole("button", { name: "New message" }).click();
  await page.getByLabel("Recipient", { exact: true }).click();
  await page
    .getByRole("option", { name: "Synthetic Sam · @synthetic_sam" })
    .click();
  await page
    .getByLabel("Message", { exact: true })
    .fill("Synthetic test statement for a friend.");
  await page.getByRole("button", { name: "Review message", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText(
    "Synthetic temporary failure",
  );
  await page.getByRole("button", { name: "Review message", exact: true }).click();
  await expect(page).toHaveURL(/compose\/\?draft=test-draft/);
  expect(keys).toHaveLength(2);
  expect(keys[0]).toBe(keys[1]);
});

test("auth switch retains valid consent destinations and rejects external returns", async ({
  page,
}) => {
  await fixtures(page);
  const destination = "/authorize?client_id=synthetic&scope=messages%3Awrite";
  await page.goto(`/login/?next=${encodeURIComponent(destination)}`);
  const register = page.getByRole("link", {
    name: "Create an account",
    exact: true,
  });
  await expect(register).toHaveAttribute(
    "href",
    `/register/?next=${encodeURIComponent(destination)}`,
  );
  await register.click();
  await expect(
    page.getByRole("link", { name: "Sign in", exact: true }).last(),
  ).toHaveAttribute("href", `/login/?next=${encodeURIComponent(destination)}`);
  for (const unsafe of [
    "https://example.invalid/",
    "//example.invalid/",
    "/\\example.invalid/",
  ]) {
    await page.goto(`/login/?next=${encodeURIComponent(unsafe)}`);
    await expect(
      page.getByRole("link", { name: "Create an account", exact: true }),
    ).toHaveAttribute("href", "/register/");
  }
});

test("a signed-out conversation citation keeps its local destination across auth screens", async ({
  page,
}) => {
  await fixtures(page);
  await page.route("**/api/auth/session", (route) =>
    route.fulfill({ json: { user: null } }),
  );
  const citation =
    "/conversation/?id=11111111-1111-4111-8111-111111111111#request";
  await page.goto(citation);
  await expect(
    page.getByRole("heading", { name: "Your connections are private." }),
  ).toBeVisible();
  await expect(page.getByRole("link", { name: "Create an account", exact: true })).toHaveAttribute(
    "href",
    `/register/?next=${encodeURIComponent(citation)}`,
  );
  const login = page.getByRole("link", { name: "Sign in", exact: true });
  await expect(login).toHaveAttribute(
    "href",
    `/login/?next=${encodeURIComponent(citation)}`,
  );
  await login.click();
  await expect(page).toHaveURL(/\/login\//);
  expect(new URL(page.url()).searchParams.get("next")).toBe(citation);
  const register = page.getByRole("link", {
    name: "Create an account",
    exact: true,
  });
  await expect(register).toHaveAttribute(
    "href",
    `/register/?next=${encodeURIComponent(citation)}`,
  );
  await register.click();
  await expect(page).toHaveURL(/\/register\//);
  expect(new URL(page.url()).searchParams.get("next")).toBe(citation);
  await expect(
    page.getByRole("link", { name: "Sign in", exact: true }).last(),
  ).toHaveAttribute("href", `/login/?next=${encodeURIComponent(citation)}`);
});

test("sets a private topic filing rule and writes an explicit note from the conversation", async ({page})=>{
  await fixtures(page);
  const topic = {id:"topic-visit",label:"Museum visit",policy:"inherit",shared:true};
  const bank = {id:"bank-travel",name:"Travel journal",assistantVisible:true,isDefault:false};
  let bankId:string|null=null;
  await page.route("**/api/memory-banks",route=>route.fulfill({json:{banks:[bank]}}));
  await page.route("**/api/connections/*/topics",route=>route.fulfill({json:{topics:[topic]}}));
  await page.route("**/api/connections/*/topic-memory-banks",route=>route.fulfill({json:{routes:bankId?[{topicId:topic.id,bankId}]:[]}}));
  await page.route("**/api/connections/*/topics/*/memory-bank",route=>{
    bankId=route.request().postDataJSON().bankId;
    return route.fulfill({json:{saved:true}});
  });
  await page.goto("/connections/");
  await page.getByRole("button",{name:"Permissions",exact:true}).click();
  await page.getByLabel("Save notes from Museum visit in").selectOption(bank.id);
  await expect(page.getByRole("status")).toContainText("Saved your filing rule for Museum visit.");
  expect(bankId).toBe(bank.id);
  await page.goto("/conversation/?id=test-conversation");
  await page.getByRole("button",{name:"Save a private note"}).click();
  await expect(page.getByLabel("Memory",{exact:true})).toHaveValue("");
  await page.getByLabel("Title",{exact:true}).fill("My meeting point");
  await page.getByLabel("Memory",{exact:true}).fill("I want to use the west entrance.");
  await expect(page.getByLabel("Save in bank")).toHaveValue("default");
  const save = page.waitForRequest(request=>request.url().endsWith("/api/memories")&&request.method()==="POST");
  await page.getByRole("button",{name:"Save private memory"}).click();
  expect((await save).postDataJSON()).toEqual({title:"My meeting point",text:"I want to use the west entrance.",source:{kind:"manual"},conversationId:"test-conversation",idempotencyKey:expect.any(String)});
});
