import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

const code = "a".repeat(43);
const second = "b".repeat(43);
const storageKey = "sharedmind.pending-personal-invitation";
const inviter = { agentId: "maya", displayName: "Maya Finch", handle: "mayaf" };
const otherInviter = { agentId: "river", displayName: "River Chen", handle: "riverc" };
const expiresAt = "2031-06-01T12:00:00Z";
const person = { id: "connection", state: "active", createdAt: expiresAt, ...inviter };
const stored = (page: Page) => page.evaluate((key) => sessionStorage.getItem(key), storageKey);

async function fixture(page: Page, user: string | null = "ellis") {
  const state = {
    user,
    profile: true,
    active: true,
    preview: 0,
    posted: 0,
    issued: false,
    revoked: false,
    requests: [] as { url: string; referrer: string; body: string }[],
  };
  page.on("request", (r) =>
    state.requests.push({
      url: r.url(),
      referrer: r.headers()["referer"] ?? "",
      body: /\/api\/invitations\/(preview|accept)$/.test(r.url()) ? "" : (r.postData() ?? ""),
    }),
  );
  await page.route("**/api/**", async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    const method = req.method();
    if (path === "/api/auth/session")
      return route.fulfill({ json: { user: state.user ? { id: state.user, username: state.user } : null } });
    if (path === "/api/profile")
      return route.fulfill({
        json: {
          profile: state.profile
            ? { userId: state.user, displayName: "Maya Finch", handle: "ellis", agentId: "ea" }
            : null,
        },
      });
    if (path === "/api/invitations/preview") {
      state.preview++;
      const { code: value } = req.postDataJSON();
      expect([code, second]).toContain(value);
      return route.fulfill(
        state.active
          ? { json: { inviter: value === code ? inviter : otherInviter, expiresAt } }
          : { status: 404, json: { error: "Unavailable" } },
      );
    }
    if (path === "/api/invitations/accept") {
      state.posted++;
      expect(req.postDataJSON()).toEqual({ code, expectedUserId: "ellis", expectedInviter: inviter });
      return route.fulfill(
        state.active ? { json: { connection: person } } : { status: 404, json: { error: "Unavailable" } },
      );
    }
    if (path === "/api/invitations" && method === "POST") {
      state.issued = true;
      return route.fulfill({
        json: { invitation: { id: "my-link", code, state: "pending", expiresAt, createdAt: expiresAt } },
      });
    }
    if (path === "/api/invitations")
      return route.fulfill({
        json: {
          invitations: state.issued
            ? [
                {
                  id: "my-link",
                  state: state.revoked ? "revoked" : "pending",
                  expiresAt,
                  createdAt: expiresAt,
                },
              ]
            : [],
        },
      });
    if (path === "/api/invitations/my-link" && method === "DELETE") {
      state.revoked = true;
      return route.fulfill({ json: { ok: true } });
    }
    if (path === "/api/connections") return route.fulfill({ json: { connections: [] } });
    if (path === "/api/auth/logout") {
      state.user = null;
      return route.fulfill({ json: { ok: true } });
    }
    if (path === "/api/auth/github/status") return route.fulfill({ json: { available: true } });
    if (path === "/api/auth/chatgpt/status") return route.fulfill({ json: { available: false } });
    if (path === "/api/auth/github/start") {
      expect(req.postDataJSON()).toEqual({ mode: "login", next: "/invite/" });
      return route.fulfill({
        json: { authorizationUrl: "https://github.com/login/oauth/authorize?synthetic=true" },
      });
    }
    return route.fulfill({ status: 404, json: { error: "Unsupported fixture endpoint" } });
  });
  return state;
}

test("new visitor reviews a named inviter after a clean provider round trip and explicitly accepts", async ({
  page,
}) => {
  const state = await fixture(page, null);
  await page.route("https://github.com/login/oauth/authorize?synthetic=true", (route) =>
    route.fulfill({ contentType: "text/html", body: "<p>Synthetic provider</p>" }),
  );
  await page.goto("/invite/#code=" + code);
  const signIn = page.getByRole("link", { name: "Sign in to review" });
  await expect(signIn).toHaveAttribute("href", "/login/?next=%2Finvite%2F");
  const header = page.getByRole("navigation", { name: "Main navigation" });
  await expect(header.getByRole("link", { name: "Sign in", exact: true })).toHaveAttribute(
    "href",
    "/login/?next=%2Finvite%2F",
  );
  expect(await header.locator('a[href^="/register/"]').count()).toBeGreaterThan(0);
  await expect(page).toHaveURL(/\/invite\/$/);
  expect(state.preview).toBe(0);
  await signIn.click();
  await page.getByRole("button", { name: /GitHub/ }).click();
  await expect(page).toHaveURL(/github\.com\/login\/oauth/);
  state.user = "ellis";
  state.profile = false;
  await page.goto("/invite/");
  await expect(page.getByRole("link", { name: "Set up profile" })).toHaveAttribute(
    "href",
    "/onboarding/?next=%2Finvite%2F",
  );
  expect(state.preview).toBe(0);
  state.profile = true;
  await page.reload();
  await expect(page.getByRole("heading", { name: "Connect with Maya Finch?" })).toBeVisible();
  await expect(header.getByRole("link", { name: "My workspace", exact: true })).toHaveAttribute(
    "href",
    "/dashboard/",
  );
  await expect(header.locator('a[href^="/login/"], a[href^="/register/"]')).toHaveCount(0);
  await expect(page.getByText(/@mayaf/)).toContainText("Maya Finch (@mayaf) invited you to connect");
  await expect(page.getByText(/You’re connecting as/)).toContainText("Maya Finch (@ellis)");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  expect(state.posted).toBe(0);
  await page.getByRole("button", { name: "Accept invitation" }).click();
  await expect(page.getByRole("heading", { name: "You’re connected with Maya Finch." })).toBeVisible();
  expect(state.posted).toBe(1);
  expect(await stored(page)).toBeNull();
  expect(state.requests.some((r) => [r.url, r.referrer, r.body].some((v) => v.includes(code)))).toBe(false);
});

test("legacy link scrubs before authentication and cancellation removes the pending code", async ({
  page,
}) => {
  const state = await fixture(page);
  await page.goto("/invite/?code=" + code);
  await expect(page.getByRole("heading", { name: "Connect with Maya Finch?" })).toBeVisible();
  await expect(page).toHaveURL(/\/invite\/$/);
  expect(
    await page
      .getByRole("link")
      .evaluateAll((nodes) => nodes.some((n) => n.getAttribute("href")?.includes("a".repeat(43)))),
  ).toBe(false);
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByText("You closed the invitation.")).toBeVisible();
  await page.reload();
  await expect(page.getByLabel("Invitation code or link")).toBeVisible();
  expect(state.posted).toBe(0);
  expect(await stored(page)).toBeNull();
});

test("closed and changed invitations require a fresh review", async ({ page }) => {
  const state = await fixture(page);
  await page.goto("/invite/#code=" + code);
  const accept = page.getByRole("button", { name: "Accept invitation" });
  await expect(accept).toBeVisible();
  await page.route(
    "**/api/invitations/accept",
    (route) => route.fulfill({ status: 409, json: { error: "Identity changed." } }),
    { times: 1 },
  );
  await accept.click();
  await expect(accept).toHaveCount(0);
  await page.getByRole("button", { name: "Review again" }).click();
  await expect(accept).toBeVisible();
  state.active = false;
  await accept.click();
  await expect(page.getByText(/This invitation is unavailable for the current account/)).toBeVisible();
  expect(await stored(page)).toBeNull();
});

test("an account switch drops an earlier review; explicit logout clears tab state", async ({ page }) => {
  const state = await fixture(page);
  await page.goto("/invite/#code=" + code);
  await expect(page.getByRole("button", { name: "Accept invitation" })).toBeEnabled();
  state.user = "someone-else";
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(page.getByText(/Your account changed/)).toBeVisible();
  expect(await stored(page)).toBeNull();
  state.user = "ellis";
  await page.goto("/invite/#code=" + code);
  await expect(page.getByRole("button", { name: "Accept invitation" })).toBeEnabled();
  await page.goto("/connections/");
  await page.setViewportSize({ width: 1180, height: 800 });
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/login\/$/);
  expect(await stored(page)).toBeNull();
  expect(state.posted).toBe(0);
});

test("a delayed response for the first code cannot clear the second invitation", async ({ page }) => {
  await fixture(page);
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/invitations/accept", async (route) => {
    await wait;
    return route.fulfill({ json: { connection: person } });
  });
  await page.goto("/invite/#code=" + code);
  const sent = page.waitForRequest((r) => r.url().endsWith("/invitations/accept"));
  await page.getByRole("button", { name: "Accept invitation" }).click();
  await sent;
  await page.evaluate((value) => {
    window.location.hash = "code=" + value;
  }, second);
  await expect(page.getByRole("heading", { name: "Connect with River Chen?" })).toBeVisible();
  const received = page.waitForResponse((r) => r.url().endsWith("/invitations/accept"));
  release();
  await (await received).finished();
  await expect(page.getByRole("button", { name: "Accept invitation" })).toBeEnabled();
  expect(await stored(page)).toContain(second);
});

test("storage-disabled sign-in uses a clean return; reopening the link lets the signed-in visitor review", async ({
  page,
}) => {
  const state = await fixture(page, null);
  await page.addInitScript(() => {
    Object.defineProperty(window, "sessionStorage", {
      get() {
        throw new DOMException("Disabled", "SecurityError");
      },
    });
  });
  await page.goto("/invite/#code=" + code);
  await expect(page.getByText(/reopen your original invitation link/)).toBeVisible();
  await page.getByRole("link", { name: "Sign in to review" }).click();
  await expect(page).toHaveURL(/\/login\/\?next=%2Finvite%2F/);
  state.user = "ellis";
  await page.goto("/invite/");
  await expect(page.getByLabel("Invitation code or link")).toBeVisible();
  await page.goto("/invite/#code=" + code);
  await expect(page.getByRole("button", { name: "Accept invitation" })).toBeEnabled();
  expect(state.posted).toBe(0);
  expect(state.requests.some((r) => [r.url, r.referrer, r.body].some((v) => v.includes(code)))).toBe(false);
});

test("issuer can revoke a new fragment link and no longer copy it from the invitation slip", async ({
  page,
}) => {
  const state = await fixture(page);
  await page.goto("/connections/");
  await page.getByRole("button", { name: "Create invitation" }).click();
  await expect(page.getByText("/invite/#code=" + code, { exact: false })).toBeVisible();
  await page.getByRole("button", { name: "Revoke invitation" }).click();
  await expect(page.getByRole("button", { name: "Copy invitation link" })).toHaveCount(0);
  await expect(page.getByText("revoked", { exact: true })).toBeVisible();
  expect(state.revoked).toBe(true);
});

test("a server-detected account change closes the review without sending from the new account", async ({
  page,
}) => {
  const state = await fixture(page);
  await page.goto("/invite/#code=" + code);
  const accept = page.getByRole("button", { name: "Accept invitation" });
  await expect(accept).toBeEnabled();
  state.user = "different-person";
  await page.route("**/api/invitations/accept", (route) => {
    expect(route.request().postDataJSON().expectedUserId).toBe("ellis");
    return route.fulfill({ status: 409, json: { error: "Your signed-in account changed." } });
  });
  await accept.click();
  await expect(page.getByText(/Your account changed/)).toBeVisible();
  await expect(accept).toHaveCount(0);
  expect(await stored(page)).toBeNull();
});

test("the connections page accepts existing pasted links and opens the named review", async ({ page }) => {
  const state = await fixture(page);
  await page.goto("/connections/");
  await page
    .getByRole("textbox", { name: "Invitation", exact: true })
    .fill(new URL("/invite/?code=" + code, page.url()).href);
  await page.getByRole("button", { name: "Review invitation" }).click();
  await expect(page.getByRole("heading", { name: "Connect with Maya Finch?" })).toBeVisible();
  await expect(page).toHaveURL(/\/invite\/$/);
  expect(state.posted).toBe(0);
  expect(state.requests.some((r) => [r.url, r.referrer, r.body].some((v) => v.includes(code)))).toBe(false);
});

test("a profile from a different account cannot preview or accept", async ({ page }) => {
  const state = await fixture(page);
  await page.route(
    "**/api/profile",
    (route) =>
      route.fulfill({
        json: {
          profile: {
            userId: "prior-user",
            displayName: "Maya Finch",
            handle: "prior",
            agentId: "prior-agent",
          },
        },
      }),
    { times: 1 },
  );
  await page.goto("/invite/#code=" + code);
  await expect(page.getByRole("heading", { name: "Check your SharedMind identity" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Accept invitation" })).toHaveCount(0);
  await expect(page.getByText(/@prior/)).toHaveCount(0);
  expect(state.preview).toBe(0);
  expect(state.posted).toBe(0);
  await page.getByRole("button", { name: "Check account" }).click();
  await expect(page.getByText(/You’re connecting as/)).toContainText("Maya Finch (@ellis)");
  await expect(page.getByRole("button", { name: "Accept invitation" })).toBeEnabled();
  expect(state.posted).toBe(0);
});

test("an older registration bookmark carries a valid invitation through sign-in without forwarding its code", async ({
  page,
}) => {
  const state = await fixture(page, null);
  const wrapper = "/register/?next=" + encodeURIComponent("/invite/?code=" + code);
  // The Worker sends this on the document, before the parser starts any asset preloads.
  await page.route(
    (url) => url.pathname + url.search === wrapper,
    async (route) => {
      const response = await route.fetch();
      await route.fulfill({ response, headers: { ...response.headers(), "Referrer-Policy": "no-referrer" } });
    },
  );
  await page.goto(wrapper);
  await expect(page).toHaveURL(/\/register\/\?next=%2Finvite%2F$/);
  expect(await stored(page)).toContain(code);
  const alternate = page.getByRole("link", { name: "Sign in", exact: true }).last();
  await expect(alternate).toHaveAttribute("href", "/login/?next=%2Finvite%2F");
  await alternate.click();
  await page.route("https://github.com/login/oauth/authorize?synthetic=true", (route) =>
    route.fulfill({ contentType: "text/html", body: "<p>Synthetic provider</p>" }),
  );
  await page.getByRole("button", { name: /GitHub/ }).click();
  await expect(page).toHaveURL(/github\.com\/login\/oauth/);
  state.user = "ellis";
  await page.goto("/invite/");
  await expect(page.getByRole("heading", { name: "Connect with Maya Finch?" })).toBeVisible();
  expect(state.posted).toBe(0);
  // The browser necessarily requested the old bookmark once. No later URL, referrer, or provider payload carries it.
  expect(state.requests.filter((r) => r.url.includes(code))).toHaveLength(1);
  expect(state.requests.some((r) => [r.referrer, r.body].some((v) => v.includes(code)))).toBe(false);
});

test("a storage-blocked old login bookmark can recover through a manual code on the clean invitation page", async ({
  page,
}) => {
  const state = await fixture(page, null);
  await page.addInitScript(() => {
    Object.defineProperty(window, "sessionStorage", {
      get() {
        throw new DOMException("Disabled", "SecurityError");
      },
    });
  });
  await page.goto("/login/?next=" + encodeURIComponent("/invite/?code=" + code));
  await expect(page).toHaveURL(/\/login\/\?next=%2Finvite%2F$/);
  await expect(page.getByText(/Tab storage is unavailable/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Copy invitation code" })).toBeEnabled();
  await page.getByText("Show code for manual copying").click();
  const recovered = await page.locator("details[open] code").innerText();
  expect(recovered).toBe(code);
  expect(
    await page
      .locator("a")
      .evaluateAll((links) => links.every((l) => !l.getAttribute("href")?.includes("a".repeat(43)))),
  ).toBe(true);
  state.user = "ellis";
  await page.goto("/invite/");
  await page.getByLabel("Invitation code or link").fill(recovered);
  await page.getByRole("button", { name: "Review invitation" }).click();
  await expect(page.getByText(/You’re connecting as/)).toBeVisible();
  expect(state.posted).toBe(0);
});

test("an external invitation destination is removed instead of being stored or forwarded", async ({
  page,
}) => {
  const state = await fixture(page, null);
  await page.goto("/login/?next=" + encodeURIComponent("https://outside.test/invite/?code=" + code));
  await expect(page).toHaveURL(/\/login\/$/);
  await expect(page.getByRole("link", { name: "Create an account", exact: true }).last()).toHaveAttribute(
    "href",
    "/register/",
  );
  expect(await stored(page)).toBeNull();
  expect(state.preview).toBe(0);
  expect(state.requests.some((r) => r.url.startsWith("https://outside.test"))).toBe(false);
});
