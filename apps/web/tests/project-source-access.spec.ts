import { expect, test, type Page } from "@playwright/test";

const projectId = "118720b2-d944-4f06-9be6-ce6ed960ff39";
const entryId = "1ae8bbbf-9a51-4fb5-93cf-b78f66c6bc0d";
const source = "/projects/?id=" + projectId + "#entry-" + entryId;
const owner = { agentId: "north", handle: "north", displayName: "North Press" };
const project = { id: projectId, owner, title: "Printer delivery", role: "viewer", revision: 2 };
const invite = { id: "invite-id", projectId, owner, title: project.title, role: "viewer" };
const unrelated = { ...invite, id: "different", projectId: entryId, title: "Unrelated private project" };
const entry = {
  id: entryId,
  kind: "decision",
  text: "Collect the proofs from bay 17.",
  version: 1,
  author: owner,
  updatedBy: owner,
};
const login = "/login/?next=" + encodeURIComponent(source);

async function memberFixture(page: Page, invited = true, expired = false) {
  const state = {
    user: "reader",
    invited,
    accepted: false,
    logouts: 0,
    scopedReads: 0,
    listReads: 0,
    writes: [] as string[],
  };
  await page.route("**/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname.slice(4);
    if (path === "/auth/session")
      return route.fulfill({ json: { user: state.user ? { id: state.user, username: state.user } : null } });
    if (path === "/auth/logout") {
      state.user = "";
      state.logouts++;
      return route.fulfill({ json: { ok: true } });
    }
    if (path === "/projects/" + projectId + "/my-invitation") {
      state.scopedReads++;
      return route.fulfill({ json: { invitation: state.invited ? invite : null } });
    }
    if (path === "/projects") {
      state.listReads++;
      return route.fulfill({
        json: { projects: [], invitations: state.invited ? [unrelated, invite] : [unrelated] },
      });
    }
    if (path === "/projects/" + projectId)
      return route.fulfill(
        state.accepted
          ? { json: { project, entries: [entry], members: [] } }
          : { status: expired ? 401 : 404, json: { error: "Project unavailable" } },
      );
    if (path === "/projects/" + projectId + "/members/invite-id/respond") {
      const { decision } = route.request().postDataJSON();
      state.writes.push(decision);
      state.accepted = decision === "accept";
      state.invited = false;
      return route.fulfill({ json: { ok: true } });
    }
    return route.fulfill({ json: {} });
  });
  return state;
}

test("a citation shows only the addressed invitation and acceptance returns to the same decision", async ({
  page,
}) => {
  const state = await memberFixture(page);
  await page.goto(source);
  const review = page.getByRole("region", { name: "Invitation to Printer delivery" });
  await expect(review).toContainText("North Press (@north) invited you as a viewer");
  await expect(review).toContainText("Signed in as reader");
  await expect(page.getByText(unrelated.title)).toHaveCount(0);
  await expect(page.getByText(entry.text)).toHaveCount(0);
  expect(state.writes).toEqual([]);
  await review.getByRole("button", { name: "Accept and open source" }).click();
  const article = page.getByRole("article", { name: "Cited decision" });
  await expect(article).toBeFocused();
  await expect(article).toContainText(entry.text);
  expect(new URL(page.url()).pathname + new URL(page.url()).search + new URL(page.url()).hash).toBe(source);
  expect(state.writes).toEqual(["accept"]);
  expect(state.listReads).toBe(0);
});

test("declining a citation invitation leaves the entry private", async ({ page }) => {
  const state = await memberFixture(page);
  await page.goto(source);
  await page.getByRole("button", { name: "Decline invitation" }).click();
  await expect(page.getByRole("button", { name: "Accept and open source" })).toHaveCount(0);
  await expect(page.getByText("Use the account the owner invited", { exact: false })).toBeVisible();
  await expect(page.getByText(entry.text)).toHaveCount(0);
  expect(state.writes).toEqual(["decline"]);
});

test("a wrong account can switch from the source without forwarding tokens or another project's details", async ({
  page,
}) => {
  const state = await memberFixture(page, false);
  // A mismatched invitation returned by an older or inconsistent server must never render.
  await page.route("**/api/projects/" + projectId + "/my-invitation", (route) =>
    route.fulfill({ json: { invitation: unrelated } }),
  );
  await page.goto(source.replace("#", "&unrelated=discard#"));
  const change = page.getByRole("button", { name: "Sign in with another account" });
  await expect(change).toBeVisible();
  await expect(page.getByText(unrelated.title)).toHaveCount(0);
  await expect(page.getByText(project.title)).toHaveCount(0);
  await expect(page.getByText(owner.displayName)).toHaveCount(0);
  await page.evaluate(() => {
    sessionStorage.setItem("sharedmind.pending-personal-invitation", "private-personal-test");
    sessionStorage.setItem("sharedmind.pending-project-invitation", "private-project-test");
  });
  expect(state.logouts).toBe(0);
  await change.click();
  await expect(page).toHaveURL((url) => url.pathname === "/login/" && url.searchParams.get("next") === source);
  await expect(page.getByRole("link", { name: "Create an account", exact: true }).last()).toHaveAttribute(
    "href",
    "/register/?next=" + encodeURIComponent(source),
  );
  expect(
    await page.evaluate(() => [
      sessionStorage.getItem("sharedmind.pending-personal-invitation"),
      sessionStorage.getItem("sharedmind.pending-project-invitation"),
    ]),
  ).toEqual([null, null]);
  expect(state.logouts).toBe(1);
  expect(state.writes).toEqual([]);
});

test("a session expiring during a project read offers direct sign-in without an automatic logout", async ({
  page,
}) => {
  const state = await memberFixture(page, false, true);
  await page.goto(source);
  await expect(page.getByRole("link", { name: "Sign in to open source" })).toHaveAttribute("href", login);
  await expect(page.getByRole("button", { name: "Sign in with another account" })).toHaveCount(0);
  expect(state.scopedReads).toBe(0);
  expect(state.logouts).toBe(0);
});

test("an invitation opened under another account cannot be accepted from the earlier review", async ({ page }) => {
  const state = await memberFixture(page);
  await page.goto(source);
  const accept = page.getByRole("button", { name: "Accept and open source" });
  await expect(accept).toBeVisible();
  state.user = "other";
  state.invited = false;
  await accept.click();
  await expect(page.getByText("Your account changed.", { exact: false })).toBeVisible();
  await expect(accept).toHaveCount(0);
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByText("Signed in as other.", { exact: false })).toBeVisible();
  expect(state.writes).toEqual([]);
});

test("leaving the citation while its invitation is loading discards the late response", async ({ page }) => {
  const state = await memberFixture(page);
  let resolve: () => void = () => {};
  const wait = new Promise<void>((r) => {
    resolve = r;
  });
  await page.route("**/api/projects/" + projectId + "/my-invitation", async (route) => {
    await wait;
    await route.fulfill({ json: { invitation: invite } });
  });
  const loading = page.waitForRequest(
    (req) => new URL(req.url()).pathname === "/api/projects/" + projectId + "/my-invitation",
  );
  await page.goto(source);
  await loading;
  await page.getByRole("link", { name: "All projects" }).click();
  await expect(page).toHaveURL((url) => url.pathname === "/projects/" && !url.search && !url.hash);
  resolve();
  await expect(page.getByRole("heading", { name: "Invitations" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Accept and open source" })).toHaveCount(0);
  expect(state.writes).toEqual([]);
});

test("signing into GitHub returns the member to the focused source without forwarding extraneous parameters", async ({
  page,
  baseURL,
  context,
}) => {
  const state = await memberFixture(page, false);
  state.user = "";
  let destination = "";
  const provider = "https://github.com/login/oauth/authorize?state=example";
  const callback = new URL("/api/auth/github/callback?code=fixture", baseURL!);
  await page.route("**/api/auth/github/status", (route) => route.fulfill({ json: { available: true } }));
  await page.route("**/api/auth/github/start", (route) => {
    const body = route.request().postDataJSON();
    expect(body).toEqual({ mode: "login", next: source });
    destination = body.next;
    return route.fulfill({ json: { authorizationUrl: provider } });
  });
  await context.route(provider, (route) =>
    route.fulfill({ contentType: "text/html", body: `<a href="${callback.href}">Return to source</a>` }),
  );
  await page.route(callback.href, (route) => {
    state.user = "reader";
    state.accepted = true;
    return route.fulfill({ status: 303, headers: { Location: destination } });
  });
  await page.goto(source.replace("#", "&code=irrelevant#"));
  const signIn = page.locator("main a").filter({ hasText: "Sign in" }).first();
  await expect(signIn).toHaveAttribute("href", login);
  await signIn.click();
  await page.getByRole("button", { name: "Continue with GitHub" }).click();
  await page.getByRole("link", { name: "Return to source" }).click();
  await expect(page.getByRole("article", { name: "Cited decision" })).toBeFocused();
  await expect(page).toHaveURL((url) => url.pathname + url.search + url.hash === source);
  expect(state.writes).toEqual([]);
});
