import { expect, test, type Page } from "@playwright/test";

const projectId = "118720b2-d944-4f06-9be6-ce6ed960ff39";
const entryId = "1ae8bbbf-9a51-4fb5-93cf-b78f66c6bc0d";
const secondId = "b87a20a1-5112-4caa-974f-8feb29179667";
const canvas = "/projects/?id=" + projectId;
const citation = canvas + "#entry-" + entryId;
const word = "Unload at Cedar Lane.";
const issuer = { agentId: "owner", handle: "north", displayName: "North Press" };
const profile = { userId: "member", agentId: "guest", handle: "ellis", displayName: "Ellis" };
const token = "smpi_" + "S".repeat(43);
const time = "2026-12-07T08:00:00Z";
const target = { id: entryId, kind: "decision", text: word, version: 2, author: issuer, updatedBy: issuer, createdAt: time, updatedAt: time };
const project = { id: projectId, title: "Printer delivery", owner: issuer, revision: 3, updatedAt: time };

async function seed(page: Page, role: "owner" | "viewer" | "editor") {
  const state = {
    role, entries: [target, { ...target, id: secondId, text: "Use a loading cart." }],
    reads: [] as string[], writes: [] as {path: string; body: Record<string, unknown>}[],
    issueStatus: 201, destination: entryId,
  };
  await page.route("**/api/**", async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace(/^\/api/, "");
    if (request.method() === "GET") state.reads.push(path);
    else state.writes.push({path, body: request.postDataJSON()});
    if (path === "/auth/session") return route.fulfill({ json: { user: { id: profile.userId, username: profile.handle } } });
    if (path === "/profile") return route.fulfill({ json: { profile } });
    if (path === "/projects") return route.fulfill({ json: { projects: [], invitations: [] } });
    if (path === "/projects/" + projectId) return route.fulfill({ json: { project: {...project, role:state.role}, entries:state.entries, members: [] } });
    if (path === "/project-invitations/preview") return route.fulfill({ json: { projectId, title: project.title, owner: issuer, role, expiresAt: time } });
    if (path === "/project-invitations/accept") return route.fulfill({ json: { projectId, entryId:state.destination } });
    if (path.endsWith("/invite-links") && request.method() === "POST") {
      return route.fulfill(state.issueStatus === 201
        ? { status:201, json:{id:"new", role:request.postDataJSON().role, expiresAt:time, token} }
        : { status:state.issueStatus, json:{error:"Unable to issue this invitation."} });
    }
    return route.fulfill({status:404, json:{error:"Unavailable fixture."}});
  });
  return state;
}

const shareButton = (page: Page) => page.getByRole("button", { name: "Share decision: " + word });

test("copying an entry is read-only; an owner can separately grant project access with a retry-safe destination", async ({page, context}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const state = await seed(page, "owner");
  await page.goto(canvas + "&unused=1");
  const share = shareButton(page);
  await share.focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog");
  await expect(dialog).toHaveAccessibleName("Share decision");
  await expect(dialog.getByText(/recipient needs project access/)).toBeVisible();
  const expected = new URL(citation, page.url()).href;
  await expect(dialog.getByLabel("Source link")).toHaveValue(expected);
  await dialog.getByRole("button", { name:"Copy source link" }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(expected);
  expect(state.writes).toEqual([]);
  expect(state.reads.filter(path => path.endsWith("invite-links"))).toEqual([]);
  await page.keyboard.press("Escape");
  await expect(share).toBeFocused();
  await share.click();
  await dialog.getByRole("button", { name:"Invite to project" }).click();
  const role = dialog.getByLabel("Project role");
  await expect(role).toBeFocused();
  await expect(role).toHaveValue("viewer");
  await expect(dialog.getByLabel("Link expires in")).toHaveValue("1");
  await dialog.getByRole("button", {name:"Back to source link"}).click();
  await expect(dialog.getByLabel("Source link")).toBeFocused();
  expect(state.writes).toEqual([]);
  await dialog.getByRole("button", {name:"Invite to project"}).click();
  await expect(dialog.getByText(/across all of Printer delivery/)).toBeVisible();
  await role.selectOption("editor");
  await dialog.getByLabel("Link expires in").selectOption("7");
  expect(state.writes).toEqual([]);
  const create = dialog.getByRole("button", { name:"Create invitation link" });
  state.issueStatus = 503;
  await create.click();
  await expect(dialog.getByText("Unable to issue this invitation.")).toBeVisible();
  state.issueStatus = 201;
  await create.click();
  const privateLink = new URL("/projects/#invite=" + token, page.url()).href;
  await expect(dialog.getByLabel("Your single-use invitation link")).toHaveValue(privateLink);
  const request = {path:"/projects/" + projectId + "/invite-links", body:{role:"editor", days:7, entryId, idempotencyKey:expect.any(String)}};
  expect(state.writes).toEqual([request, request]);
  expect(state.writes[1]).toEqual(state.writes[0]);
  await dialog.getByRole("button", {name:"Back to source link"}).click();
  await expect(dialog.getByLabel("Source link")).toBeFocused();
  await expect(dialog.getByLabel("Your single-use invitation link")).toHaveCount(0);
  expect(state.writes).toHaveLength(2);
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(expected);
});

for (const role of ["viewer", "editor"] as const) {
  test(role + " can copy one source manually without requesting owner information", async ({page}) => {
    const state = await seed(page, role);
    await page.addInitScript(() => Object.defineProperty(navigator, "clipboard", {value:undefined}));
    await page.goto(canvas);
    await shareButton(page).click();
    const dialog = page.getByRole("dialog", {name:"Share decision"});
    await expect(dialog.getByRole("button", {name:"Invite to project"})).toHaveCount(0);
    const input = dialog.getByLabel("Source link");
    await expect(input).toHaveValue(new URL(citation, page.url()).href);
    await dialog.getByRole("button", {name:"Copy source link"}).click();
    await expect(page.getByText("Copy is unavailable. Select the text and copy it manually.")).toBeVisible();
    await input.focus();
    expect(await input.evaluate((el:HTMLInputElement) => el.value.slice(el.selectionStart!, el.selectionEnd!))).toBe(new URL(citation, page.url()).href);
    expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    expect(state.reads.filter(path => path.endsWith("invite-links"))).toEqual([]);
    expect(state.writes).toEqual([]);
  });
}

test("withdrawing the intended entry while the invitation form is open dismisses its stale grant", async ({page}) => {
  const state = await seed(page, "owner");
  await page.goto(canvas);
  await shareButton(page).click();
  await page.getByRole("button", {name:"Invite to project"}).click();
  state.entries = state.entries.filter(e => e.id !== entryId);
  state.issueStatus = 404;
  await page.getByRole("button", {name:"Create invitation link"}).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(shareButton(page)).toHaveCount(0);
  await expect(page.getByText("Use a loading cart.", {exact:true})).toBeVisible();
  expect(state.writes).toHaveLength(1);
});

test("a downgraded owner loses the issued bearer immediately on project refresh", async ({page}) => {
  const state = await seed(page, "owner");
  await page.goto(canvas);
  await shareButton(page).click();
  await page.getByRole("button", {name:"Invite to project"}).click();
  await page.getByRole("button", {name:"Create invitation link"}).click();
  await expect(page.getByLabel("Your single-use invitation link")).toBeVisible();
  state.role = "viewer";
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  const dialog = page.getByRole("dialog", {name:"Share decision"});
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("button", {name:"Invite to project"})).toHaveCount(0);
  await expect(page.getByLabel("Your single-use invitation link")).toHaveCount(0);
});

for (const destination of ["entry", "withdrawn", "invalid"] as const) {
  test("explicit invitation acceptance opens the " + destination + " destination safely", async ({page}) => {
    const state = await seed(page, "viewer");
    if (destination === "invalid") state.destination = "//elsewhere.invalid/private";
    await page.goto("/projects/#invite=" + token);
    await expect(page.getByText("You’re joining as Ellis (@ellis).")).toBeVisible();
    await expect(page).toHaveURL(/\/projects\/$/);
    await expect(page.getByText(word, {exact:true})).toHaveCount(0);
    expect(state.reads).not.toContain("/projects/" + projectId);
    expect(state.writes).toEqual([{path:"/project-invitations/preview", body:{token}}]);
    if (destination === "withdrawn") state.entries = state.entries.filter(e => e.id !== entryId);
    await page.getByRole("button", {name:"Accept invitation"}).click();
    await expect(page).toHaveURL(new URL(destination === "invalid" ? canvas : citation, page.url()).href);
    if (destination === "entry") {
      await expect(page.getByRole("article", {name:"Cited decision"})).toBeFocused();
      await expect(page.getByRole("article", {name:"Cited decision"})).toContainText(word);
    } else if (destination === "withdrawn") {
      await expect(page.getByText("This entry is unavailable in this project.")).toBeFocused();
      await expect(page.getByText(word, {exact:true})).toHaveCount(0);
    } else {
      await expect(page.getByRole("heading", {name:project.title})).toBeVisible();
      await expect(page.getByRole("article", {name:/Cited/})).toHaveCount(0);
    }
    expect(state.writes.at(-1)).toEqual({path:"/project-invitations/accept", body:{token, expectedUserId:profile.userId}});
  });
}
