import { expect, test, type Page } from "@playwright/test";
import { installTarget } from "./fixtures/web-target";

const token = "smpi_" + "u".repeat(43);
const start = "/projects/#invite=" + token;
const owner = { agentId: "maya", handle: "maya", displayName: "Maya Hall" };
const project = {
  id: "tide",
  title: "Tide survey",
  owner,
  revision: 7,
  role: "owner",
  updatedAt: "2026-12-04T18:00:00Z",
};
const link = { id: "link-1", role: "editor", expiresAt: "2026-12-11T18:00:00Z" };

async function seed(page: Page, authenticated: boolean, projectRole = "editor") {
  let signedIn = authenticated,
    profileReady = true,
    active = true,
    accepted = 0;
  let links: (typeof link)[] = [];
  const seen: string[] = [];
  const paths: string[] = [];
  page.on("request", (r) => {
    const path = new URL(r.url()).pathname;
    seen.push(r.url(), r.headers()["referer"] ?? "");
    if (!path.startsWith("/api/project-invitations/")) seen.push(r.postData() ?? "");
  });
  await page.route("**/api/**", async (route) => {
    const req = route.request(),
      p = new URL(req.url()).pathname,
      m = req.method();
    paths.push(p);
    if (p === "/api/auth/session")
      return route.fulfill({ json: { user: signedIn ? { id: "u", username: "alex" } : null } });
    if (p === "/api/profile" && m === "PUT") {
      expect(signedIn).toBe(true);
      expect(req.postDataJSON()).toEqual({ displayName: "Alex", handle: "alex" });
      profileReady = true;
      return route.fulfill({ json: { ok: true } });
    }
    if (p === "/api/profile")
      return route.fulfill({
        json: { profile: profileReady ? { userId: "u", agentId: "alex", handle: "alex", displayName: "Alex" } : null },
      });
    if (p === "/api/auth/config") return route.fulfill({ json: { turnstileSiteKey: null } });
    if (p === "/api/auth/chatgpt/status") return route.fulfill({ json: { available: true } });
    if (p === "/api/auth/github/status") return route.fulfill({ json: { available: false } });
    if (p === "/api/auth/chatgpt/start") {
      expect(req.postDataJSON()).toEqual({ mode: "login", next: "/projects/" });
      return route.fulfill({
        json: { authorizationUrl: "https://auth.openai.com/synthetic-project-invite" },
      });
    }
    if (p.startsWith("/api/project-invitations/")) {
      expect(m).toBe("POST");
      expect(req.postDataJSON()).toEqual(p.endsWith("/accept") ? { token, expectedUserId: "u" } : {token});
      if (!active) return route.fulfill({ status: 404, json: { error: "Invitation unavailable." } });
      if (p.endsWith("/preview"))
        return route.fulfill({
          json: {
            projectId: "tide",
            title: project.title,
            owner,
            role: link.role,
            expiresAt: link.expiresAt,
          },
        });
      accepted++;
      active = false;
      return route.fulfill({ json: { projectId: "tide" } });
    }
    if (p === "/api/projects/tide/invite-links" && m === "POST") {
      expect(req.postDataJSON()).toEqual({ role: "editor", days: 1, idempotencyKey: expect.any(String) });
      expect(req.postDataJSON().idempotencyKey).toBeTruthy();
      links = [link];
      return route.fulfill({ status: 201, json: { ...link, token } });
    }
    if (p === "/api/projects/tide/invite-links") return route.fulfill({ json: { links } });
    if (p === "/api/projects/tide/invite-links/link-1" && m === "DELETE") {
      links = [];
      return route.fulfill({ json: { ok: true } });
    }
    if (p === "/api/projects/tide")
      return route.fulfill({
        json: { project: { ...project, role: projectRole }, entries: [], members: [] },
      });
    if (p === "/api/projects") return route.fulfill({ json: { projects: [], invitations: [] } });
    return route.fulfill({ status: 404, json: { error: "Unavailable fixture" } });
  });
  return {
    seen,
    paths,
    signIn() {
      signedIn = true;
    },
    noProfile() {
      profileReady = false;
    },
    revoke() {
      active = false;
    },
    accepted: () => accepted,
  };
}
async function storedSecrets(page: Page) {
  return page.evaluate(() => Object.values(sessionStorage).join(" "));
}

test("owner creates a role-bound link, copies it once, and revokes it without disclosing it in the list", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await seed(page, true, "owner");
  await page.goto("/projects/?id=tide");
  const open = page.getByRole("button", { name: "Invite by link", exact: true });
  await open.click();
  await expect(page.getByLabel("Link expires in")).toHaveValue("7");
  await page.getByLabel("Project role").selectOption("editor");
  await page.getByLabel("Link expires in").selectOption("1");
  await page.getByRole("button", { name: "Create invitation link" }).click();
  const expected = new URL(start, page.url()).href;
  await expect(page.getByLabel("Your single-use invitation link")).toHaveValue(expected);
  await page.getByRole("button", { name: "Copy invitation link" }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(expected);
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await open.click();
  await expect(page.getByLabel("Your single-use invitation link")).toHaveCount(0);
  await expect(page.getByText(/Editor link/)).toBeVisible();
  expect(await storedSecrets(page)).not.toContain(token);
  await page.getByRole("button", { name: "Revoke", exact: true }).click();
  await page.getByRole("button", { name: "Confirm revocation" }).click();
  await expect(page.getByText("No unused invitations.")).toBeVisible();
});

test("signed-out invitation survives a provider roundtrip and joins only after explicit review", async ({
  page,
  context,
}) => {
  const state = await seed(page, false);
  await context.route("https://auth.openai.com/synthetic-project-invite", (r) =>
    r.fulfill({ contentType: "text/html", body: "<h1>Synthetic sign-in</h1>" }),
  );
  await page.goto(start);
  await expect(page.getByRole("heading", { name: "You have a project invitation" })).toBeVisible();
  await expect(page).toHaveURL(/\/projects\/$/);
  expect(await storedSecrets(page)).toContain(token);
  await expect(page.getByRole("link", { name: "Create an account" })).toHaveAttribute(
    "href",
    "/register/?next=%2Fprojects%2F",
  );
  await page.getByRole("link", { name: "Sign in to review" }).click();
  await expect(page).toHaveURL(/\/login\/\?next=%2Fprojects%2F$/);
  await page.getByRole("button", { name: "Continue with ChatGPT" }).click();
  await expect(page.getByRole("heading", { name: "Synthetic sign-in" })).toBeVisible();
  expect(state.paths).not.toContain("/api/project-invitations/preview");
  state.signIn();
  await page.goto("/projects/");
  await expect(page.getByRole("heading", { name: project.title })).toBeVisible();
  await expect(page.getByText(/Maya Hall.*invited you as an editor/)).toBeVisible();
  await expect(page.getByText("You’re joining as Alex (@alex).")).toBeVisible();
  await expect(page.getByText(/You can read, export, add, and edit entries/)).toBeVisible();
  await expect(page.getByText(/Accept by .*membership continues until you leave or the owner removes you/)).toBeVisible();
  expect(state.accepted()).toBe(0);
  await page.getByRole("button", { name: "Accept invitation" }).click();
  await expect(page).toHaveURL(/\/projects\/\?id=tide$/);
  await expect(page.getByRole("button", { name: "Prepare handoff" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Invite by link" })).toHaveCount(0);
  expect(state.accepted()).toBe(1);
  expect(await storedSecrets(page)).not.toContain(token);
  expect(state.paths.some((p) => p.includes("connections"))).toBe(false);
  expect(state.seen.some((value) => value.includes(token))).toBe(false);
});

test("a bearer invitation asks again after the account changes, even when display names match", async ({page}) => {
  await seed(page, true);
  let actor = {id:"u", handle:"alex"};
  const attempts: string[] = [];
  await page.route("**/api/auth/session", route => route.fulfill({json:{user:{id:actor.id,username:actor.handle}}}));
  await page.route("**/api/profile", route => route.fulfill({json:{profile:{userId:actor.id,agentId:actor.id,handle:actor.handle,displayName:"Alex"}}}));
  await page.route("**/api/project-invitations/accept", route => {
    const body = route.request().postDataJSON();
    attempts.push(body.expectedUserId);
    if (body.expectedUserId !== actor.id) return route.fulfill({status:409,json:{error:"Review your invitation again."}});
    return route.fulfill({json:{projectId:project.id}});
  });
  await page.goto(start);
  const accept = page.getByRole("button",{name:"Accept invitation"});
  await expect(page.getByText("You’re joining as Alex (@alex).")).toBeVisible();
  actor = {id:"u2",handle:"alex-studio"};
  await accept.click();
  await expect(page.getByText(/Your account or invitation changed/)).toBeVisible();
  await expect(accept).toHaveCount(0);
  await expect(page.getByText("You’re joining as Alex (@alex).")).toHaveCount(0);
  await page.getByRole("button",{name:"Retry preview"}).click();
  await expect(page.getByText("You’re joining as Alex (@alex-studio).")).toBeVisible();
  await expect(accept).toBeVisible();
  expect(attempts).toEqual(["u"]);
  await accept.click();
  await expect(page).toHaveURL(/\/projects\/\?id=tide$/);
  expect(attempts).toEqual(["u", "u2"]);
});

test("an expired or revoked link is forgotten and a cancelled review leaves no membership", async ({
  page,
}) => {
  const state = await seed(page, true);
  await page.goto(start);
  await expect(page.getByRole("button", { name: "Accept invitation" })).toBeVisible();
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByRole("heading", { name: "Projects", exact: true })).toBeVisible();
  expect(await storedSecrets(page)).not.toContain(token);
  expect(state.accepted()).toBe(0);
  await page.goto(start);
  await expect(page.getByRole("button", { name: "Accept invitation" })).toBeVisible();
  state.revoke();
  await page.getByRole("button", { name: "Accept invitation" }).click();
  await expect(page.getByRole("heading", { name: "This invitation is unavailable" })).toBeVisible();
  expect(await storedSecrets(page)).not.toContain(token);
  await expect(page.getByRole("button", { name: "Accept invitation" })).toHaveCount(0);
  expect(state.accepted()).toBe(0);
});

test("new account can complete its project identity with a clean return path", async ({ page }) => {
  const state = await seed(page, true);
  state.noProfile();
  await page.goto(start);
  await expect(page.getByRole("link", { name: "Set up profile" })).toHaveAttribute(
    "href",
    "/onboarding/?next=%2Fprojects%2F",
  );
  expect(state.paths).not.toContain("/api/project-invitations/preview");
  expect(state.seen.some((v) => v.includes(token))).toBe(false);
});

test("a new collaborator joins, completes an exact-project ChatGPT handoff, and keeps the project during install", async ({
  page, context, baseURL,
}) => {
  const state = await seed(page, false);
  state.noProfile();
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const callback = new URL("/api/auth/github/callback?code=fixture", baseURL!);
  const provider = "https://github.com/login/oauth/authorize?state=fixture";
  await page.route("**/api/auth/github/status", route => route.fulfill({ json: { available: true } }));
  await page.route("**/api/auth/github/start", route => {
    expect(route.request().postDataJSON()).toMatchObject({ mode: "register", username: "alex", next: "/projects/" });
    return route.fulfill({ json: { authorizationUrl: provider } });
  });
  await context.route(provider, route => route.fulfill({
    contentType: "text/html", body: `<a href="${callback.href}">Finish test registration</a>`,
  }));
  await page.route("**/api/auth/github/callback?code=fixture", route => {
    state.signIn();
    return route.fulfill({ status: 303, headers: { Location: "/onboarding/?next=%2Fprojects%2F" } });
  });

  await page.goto(start);
  await page.getByRole("link", { name: "Create an account" }).click();
  await page.getByLabel("Account username").fill("alex");
  await page.getByRole("button", { name: /GitHub/ }).click();
  await page.getByRole("link", { name: "Finish test registration" }).click();
  await page.getByLabel("Display name").fill("Alex");
  await page.getByLabel("Unique handle").fill("alex");
  await page.getByRole("button", { name: "Save and continue" }).click();
  await expect(page.getByRole("heading", { name: project.title })).toBeVisible();
  expect(state.accepted()).toBe(0);
  await page.getByRole("button", { name: "Accept invitation" }).click();
  await expect(page).toHaveURL(/\/projects\/\?id=tide$/);
  await expect(page.getByRole("heading", { name: project.title })).toBeVisible();
  const ask = page.getByRole("button", { name: "Ask in ChatGPT", exact: true });
  if (installTarget === "development") {
    await expect(ask).toHaveCount(0);
    return;
  }

  const writes: string[] = [];
  page.on("request", req => {
    if (req.method() !== "GET" && new URL(req.url()).pathname.startsWith("/api/")) writes.push(req.url());
  });
  await ask.click();
  const dialog = page.getByRole("dialog", { name: "Ask in ChatGPT" });
  await expect(dialog.getByRole("link", { name: project.title })).toHaveAttribute("href", "/projects/?id=tide");
  const prompt = await dialog.getByLabel("Project request").inputValue();
  expect(prompt).toContain('open_project_workspace with {"projectId":"tide"}');
  expect(prompt).toContain("get_project_context for the same project");
  for (const omitted of [project.title, owner.handle, token, "project.changed", "subscribe", "publish"]) {
    expect(prompt).not.toContain(omitted);
  }
  await dialog.getByRole("button", { name: "Copy project request" }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(prompt);
  const guidePage = page.waitForEvent("popup");
  await dialog.getByRole("link", { name: /Open the install guide/ }).click();
  const guide = await guidePage;
  await expect(guide).toHaveURL(/\/install\/#chatgpt$/);
  await expect(guide.getByRole("heading", { name: "Personal ChatGPT" })).toBeVisible();
  await guide.close();
  await page.bringToFront();
  await expect(dialog.getByLabel("Project request")).toHaveValue(prompt);
  const openChat = dialog.getByRole("link", { name: /Open ChatGPT/ });
  await expect(openChat).toHaveAttribute("href", "https://chatgpt.com/");
  await expect(openChat).toHaveAttribute("rel", /noreferrer/);
  await context.route("https://chatgpt.com/", route => {
    expect(route.request().headers().referer).toBeUndefined();
    return route.fulfill({ contentType: "text/html", body: "<h1>Empty test chat</h1>" });
  });
  const chatPage = page.waitForEvent("popup");
  await openChat.click();
  const chat = await chatPage;
  await expect(chat.getByRole("heading", { name: "Empty test chat" })).toBeVisible();
  await expect(chat).toHaveURL("https://chatgpt.com/");
  await chat.close();
  expect(await storedSecrets(page)).not.toContain(token);
  expect(state.seen.some(value => value.includes(token))).toBe(false);
  expect(state.accepted()).toBe(1);
  expect(writes).toEqual([]);
});

test("an unavailable tab store still redacts the fragment and explains how to return", async ({ page }) => {
  const state = await seed(page, false);
  await page.addInitScript(() => {
    Object.defineProperty(window, "sessionStorage", {
      get() {
        throw new DOMException("Blocked", "SecurityError");
      },
    });
  });
  await page.goto(start);
  await expect(page.getByText(/After signing in, reopen your original invitation link/)).toBeVisible();
  await expect(page).toHaveURL(/\/projects\/$/);
  await expect(page.getByRole("link", { name: "Sign in to review" })).toHaveAttribute(
    "href",
    "/login/?next=%2Fprojects%2F",
  );
  expect(state.seen.some((value) => value.includes(token))).toBe(false);
  await page.getByRole("link", { name: "Sign in to review" }).click();
  await expect(page).toHaveURL(/\/login\//);
  state.signIn();
  state.noProfile();
  await page.goto(start);
  await expect(
    page.getByText("After setting up your profile, reopen your original invitation link."),
  ).toBeVisible();
});

for (const result of ["accepted", "unavailable", "left page"] as const) {
  test(`a delayed acceptance response cannot replace the current review or page: ${result}`, async ({
    page,
  }) => {
    await seed(page, true);
    const second = "smpi_" + "v".repeat(43);
    let release!: () => void;
    const delay = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route("**/api/project-invitations/accept", async (route) => {
      expect(route.request().postDataJSON()).toEqual({ token, expectedUserId: "u" });
      await delay;
      await route.fulfill(
        result === "unavailable"
          ? { status: 404, json: { error: "Unavailable" } }
          : { json: { projectId: "tide" } },
      );
    });
    await page.route("**/api/project-invitations/preview", (route) => {
      const isSecond = route.request().postDataJSON().token === second;
      return route.fulfill({
        json: {
          projectId: isSecond ? "river" : "tide",
          title: isSecond ? "River sample" : "Tide sample",
          owner,
          role: "viewer",
          expiresAt: link.expiresAt,
        },
      });
    });
    await page.goto(start);
    const pending = page.waitForRequest((r) => r.url().endsWith("/project-invitations/accept"));
    await page.getByRole("button", { name: "Accept invitation" }).click();
    await pending;
    if (result === "left page") {
      await page.getByRole("link", { name: "Overview", exact: true }).click();
      await expect(page).toHaveURL(/\/dashboard\/$/);
    } else {
      await page.evaluate((next) => {
        window.location.hash = "invite=" + next;
      }, second);
      await expect(page.getByRole("heading", { name: "River sample" })).toBeVisible();
    }
    const response = page.waitForResponse((r) => r.url().endsWith("/project-invitations/accept"));
    release();
    await (await response).finished();
    await page.evaluate(
      () =>
        new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
    );
    if (result === "left page") {
      await expect(page).toHaveURL(/\/dashboard\/$/);
    } else {
      await expect(page.getByRole("heading", { name: "River sample" })).toBeVisible();
      await expect(page.getByRole("button", { name: "Accept invitation" })).toBeEnabled();
      expect(await storedSecrets(page)).toContain(second);
      await expect(page).toHaveURL(/\/projects\/$/);
    }
  });
}

test("successful explicit logout clears only the pending project invitation", async ({ page }, info) => {
  // The account sign-out action is on the desktop sidebar.
  if (info.project.name === "mobile") await page.setViewportSize({ width: 1024, height: 768 });
  await seed(page, true);
  await page.route("**/api/auth/logout", (route) => route.fulfill({ json: { ok: true } }));
  await page.goto(start);
  await expect(page.getByRole("button", { name: "Accept invitation" })).toBeVisible();
  await page.evaluate(() => sessionStorage.setItem("unrelated-setting", "keep"));
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/login\/$/);
  expect(await storedSecrets(page)).not.toContain(token);
  expect(await page.evaluate(() => sessionStorage.getItem("unrelated-setting"))).toBe("keep");
});
