import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { readFile } from "node:fs/promises";
import { installTarget } from "./fixtures/web-target";
import type { ProjectEntry, ProjectRole } from "../lib/project-handoff";
import type { Member, Project } from "../lib/projects";

const owner = { displayName: "Ada Rowan", agentId: "ada", handle: "ada" };
const peer = { displayName: "Mina Ellis", agentId: "mina", handle: "mina" };
const date = "2026-12-04T09:30:00Z";
const projectTitle = "Harbor field study";
function entry(id: string, kind: ProjectEntry["kind"], text: string): ProjectEntry {
  return { id, kind, text, version: 1, author: owner, updatedBy: owner, createdAt: date, updatedAt: date };
}

async function fixture(page: Page, mode: "empty" | "invite" | "conflict" | "editor") {
  let created = mode === "conflict" || mode === "editor";
  let invited = mode === "invite";
  let role: ProjectRole = invited ? "viewer" : mode === "editor" ? "editor" : "owner";
  let revision = 4;
  const members: Member[] = created
    ? [{ id: "member", person: peer, role: "editor", state: "active" }]
    : [];
  const entries =
    mode !== "empty"
      ? [
          entry("b", "brief", "Document the harbor paths that stay passable at high tide."),
          entry("d", "decision", "Use waterproof paper for the walking maps."),
          entry("t", "task", "Mina will walk the north route on Saturday."),
          entry("n", "note", "The western entrance closes at dusk."),
        ]
      : [];
  const revisions: number[] = [];
  const paths: string[] = [];
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const p = new URL(request.url()).pathname.slice(4);
    const method = request.method();
    const body = request.postDataJSON() ?? {};
    paths.push(p);
    const project: Project = { id: "harbor", title: projectTitle, owner, role, revision, updatedAt: date };
    if (p === "/auth/session") return route.fulfill({ json: { user: { id: "user", username: "ada" } } });
    if (p === "/profile") return route.fulfill({ json: { profile: peer } });
    if (p === "/projects/harbor" && method === "DELETE") {
      expect(body.expectedRevision).toBe(revision);
      created = false;
      return route.fulfill({ json: { ok: true } });
    }
    if (p === "/projects" && method === "POST") {
      expect(body.title).toBe(projectTitle);
      expect(body.idempotencyKey).toBeTruthy();
      created = true;
      return route.fulfill({ json: { project } });
    }
    if (p === "/projects")
      return route.fulfill({
        json: {
          projects: created ? [project] : [],
          invitations: invited
            ? [{ id: "member", projectId: "harbor", title: projectTitle, owner, role }]
            : [],
        },
      });
    if (p === "/projects/harbor") return route.fulfill({ json: { project, members, entries } });
    if (p === "/projects/harbor/handoff")
      return route.fulfill({
        json: { projectId: "harbor", title: project.title, revision, role, entries, omittedCount: 0 },
      });
    if (p === "/projects/harbor/entries") {
      expect(body.idempotencyKey).toBeTruthy();
      entries.push({ ...entry("new", body.kind, body.text), author: mode === "editor" ? peer : owner });
      revision++;
      return route.fulfill({ json: { entryId: "new", version: 1, revision } });
    }
    if (p === "/projects/harbor/entries/new" && method === "DELETE") {
      expect(body.expectedVersion).toBe(1);
      expect(body.idempotencyKey).toBeTruthy();
      const index = entries.findIndex((e) => e.id === "new");
      entries.splice(index, 1);
      return route.fulfill({ json: { entryId: "new", version: 2, revision: ++revision } });
    }
    if (p === "/projects/harbor/entries/b") {
      revisions.push(body.expectedVersion);
      if (revisions.length === 1) {
        Object.assign(entries[0], {
          text: "Include the ferry ramp in the survey.",
          version: 2,
          updatedBy: peer,
        });
        revision++;
        return route.fulfill({ status: 409, json: { error: "Entry has changed." } });
      }
      expect(body.expectedVersion).toBe(2);
      Object.assign(entries[0], { text: body.text, version: 3 });
      revision++;
      return route.fulfill({ json: { entryId: "b", version: 3, revision } });
    }
    if (p === "/connections")
      return route.fulfill({ json: { connections: [{ ...peer, id: "peer-link", state: "active" }] } });
    if (p === "/projects/harbor/members") {
      expect(body).toMatchObject({ role: "viewer", connectionId: "peer-link" });
      expect(body.idempotencyKey).toBeTruthy();
      members.push({ id: "member", person: peer, role: body.role, state: "invited" });
      return route.fulfill({ json: { ok: true } });
    }
    if (p === "/projects/harbor/members/member/respond") {
      expect(body.decision).toBe("accept");
      invited = false;
      created = true;
      role = "viewer";
      members.push({ id: "member", person: peer, role: "viewer", state: "active" });
      return route.fulfill({ json: { ok: true } });
    }
    if (p === "/projects/harbor/members/member" && method === "PATCH") {
      members[0].role = body.role;
      return route.fulfill({ json: { ok: true } });
    }
    if (p === "/projects/harbor/members/member" && method === "DELETE") {
      members.splice(0);
      return route.fulfill({ json: { ok: true } });
    }
    return route.fulfill({ status: 404, json: { error: "Fixture route unavailable." } });
  });
  return { revisions, paths, entries };
}

test("create a project, add its first entry, and manage a reader invitation", async ({ page }) => {
  await fixture(page, "empty");
  await page.goto("/projects/");
  await expect(page.getByRole("heading", { name: "Start your first shared project" })).toBeVisible();
  await page.getByRole("button", { name: "New project" }).click();
  await page.getByLabel("Project name").fill(projectTitle);
  await page.getByRole("button", { name: "Create project", exact: true }).click();
  await expect(page).toHaveURL(/projects\/\?id=harbor$/);
  await page.getByRole("button", { name: "Add brief", exact: true }).click();
  await page.getByLabel("Entry text").fill("Survey the ferry landing.");
  await page.getByRole("button", { name: "Save entry" }).click();
  await expect(page.getByText("Survey the ferry landing.", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Invite a connection" }).click();
  await page.getByLabel("Connection", { exact: true }).selectOption("peer-link");
  await page.getByLabel("Project role").selectOption("viewer");
  await page.getByRole("button", { name: "Send invitation" }).click();
  await expect(page.getByText("Viewer · Invited")).toBeVisible();
  await page.getByRole("button", { name: "Manage Mina Ellis" }).click();
  await page.getByLabel("Project role").selectOption("editor");
  await page.getByRole("button", { name: "Save role" }).click();
  await expect(page.getByText("Editor · Invited")).toBeVisible();
  await page.getByRole("button", { name: "Manage Mina Ellis" }).click();
  await page.getByRole("button", { name: "Cancel invitation" }).click();
  await page.getByRole("button", { name: "Cancel invitation" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByText("Viewer · Invited")).toHaveCount(0);
  await page.getByRole("link", { name: "All projects" }).click();
  await page.getByRole("link", { name: /Harbor field study/ }).click();
  await page.getByRole("button", { name: "Delete project" }).click();
  await page.getByRole("button", { name: "Confirm deletion" }).click();
  await expect(page.getByRole("heading", { name: "Start your first shared project" })).toBeVisible();
});

test("a conflicting edit preserves the draft until the author reviews the updated version", async ({
  page,
}, info) => {
  const { revisions } = await fixture(page, "conflict");
  await page.goto("/projects/?id=harbor");
  await expect(page.getByText("The western entrance closes at dusk.")).toBeVisible();
  await page.screenshot({ path: info.outputPath("project-canvas.png"), fullPage: true });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  await page.getByRole("button", { name: "Use dark theme" }).click();
  await expect(page.locator("html")).toHaveClass(/dark/);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  await page.getByRole("button", { name: /Edit brief/ }).click();
  await page.getByLabel("Your edit").fill("Count accessible paths.");
  await page.getByRole("button", { name: "Save entry" }).click();
  await expect(page.getByText("Include the ferry ramp in the survey.")).toBeVisible();
  await expect(page.getByLabel("Your edit")).toHaveValue("Count accessible paths.");
  await expect(page.getByRole("button", { name: "Save entry" })).toBeDisabled();
  await page.getByRole("button", { name: "Continue editing from v2" }).click();
  await page.getByLabel("Your edit").fill("Count accessible paths, including the ferry ramp.");
  await page.getByRole("button", { name: "Save entry" }).click();
  await expect(
    page.getByText("Count accessible paths, including the ferry ramp.", { exact: true }),
  ).toBeVisible();
  expect(revisions).toEqual([1, 2]);
});

test("accept a viewer invitation and download only attributed project content", async ({
  page,
  context,
}) => {
  const { paths } = await fixture(page, "invite");
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto("/projects/");
  await page.getByRole("button", { name: "Accept", exact: true }).click();
  await expect(page.getByRole("heading", { name: projectTitle })).toBeVisible();
  await expect(page.getByRole("button", { name: /^(Add |Edit |Invite a connection)/ })).toHaveCount(0);
  await page.getByRole("button", { name: "Prepare handoff" }).click();
  const markdown = await page.getByLabel("Markdown preview").inputValue();
  expect(markdown).toContain("Revision 4");
  expect(markdown).toContain("Written by Ada Rowan (@ada)");
  expect(markdown).toContain("> Use waterproof paper");
  await page.getByRole("button", { name: "Copy full handoff" }).click();
  await expect(page.getByText("Full handoff copied.")).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(markdown);
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download full handoff" }).click();
  const file = await download;
  expect(file.suggestedFilename()).toBe("Harbor field study - handoff.md");
  expect(await readFile((await file.path())!, "utf8")).toBe(markdown);
  const ask = page.getByRole("dialog").getByRole("button", { name: "ask in ChatGPT" });
  if (installTarget === "development") {
    await expect(ask).toHaveCount(0);
  } else {
    await ask.click();
    const chat = page.getByRole("dialog", { name: "Ask in ChatGPT" });
    await expect(chat.getByLabel("Project request")).toHaveValue(/"projectId":"harbor"/);
    await expect(chat.getByLabel("Project request")).not.toHaveValue(/waterproof paper|Ada Rowan/);
    await expect(chat.getByRole("link", { name: projectTitle })).toHaveAttribute("href", "/projects/?id=harbor");
    expect(await chat.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
    expect((await new AxeBuilder({ page }).include('[role="dialog"]').analyze()).violations).toEqual([]);
  }
  expect(paths.some((p) => /memory|memories|conversations/.test(p))).toBe(false);
});

test("a pending handoff copy releases no data if project access closes during pagination", async ({ page }) => {
  await fixture(page, "editor");
  // Exercise the ClipboardItem contract without touching the system clipboard.
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", { value: {
      async write(items: ClipboardItem[]) {
        document.documentElement.dataset.copyResult = "waiting-for-pages";
        try {
          await items[0].getType("text/plain");
          document.documentElement.dataset.copyResult = "received-project-data";
        } catch (error) {
          document.documentElement.dataset.copyResult = "cancelled";
          throw error;
        }
      },
    } });
  });
  let allowLastPage!: () => void;
  const held = new Promise<void>(resolve => { allowLastPage = resolve; });
  const entries = [entry("page-one", "note", "Cedar route."), entry("page-two", "note", "Willow route.")];
  await page.route("**/api/projects/harbor/handoff*", async route => {
    const last = new URL(route.request().url()).searchParams.has("beforeRevision");
    if (last) await held;
    return route.fulfill({ json: {
      projectId: "harbor", title: projectTitle, role: "editor", revision: 4, entries: [entries[last ? 1 : 0]],
      omittedCount: last ? 0 : 1, nextCursor: last ? null : { atRevision: 4, beforeRevision: 3 },
    } });
  });
  await page.goto("/projects/?id=harbor");
  await page.getByRole("button", { name: "Prepare handoff" }).click();
  const paging = page.waitForRequest("**/api/projects/harbor/handoff?*");
  await page.getByRole("button", { name: "Copy full handoff" }).click();
  await paging;
  try {
    await expect(page.locator("html")).toHaveAttribute("data-copy-result", "waiting-for-pages");
    await page.route("**/api/projects/harbor", route => route.fulfill({ status: 404, json: { error: "Project unavailable." } }));
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(page.getByRole("dialog")).toHaveCount(0);
  } finally {
    allowLastPage();
  }
  await expect(page.locator("html")).toHaveAttribute("data-copy-result", "cancelled");
  await expect(page.getByText("Full handoff copied.")).toHaveCount(0);
});

test("an editor can withdraw their contribution and see who wrote other entries", async ({ page }) => {
  await fixture(page, "editor");
  await page.goto("/projects/?id=harbor");
  await expect(page.getByRole("button", { name: "Delete project" })).toHaveCount(0);
  await page.getByRole("button", { name: /Edit brief/ }).click();
  await expect(page.getByLabel("Your edit")).toBeVisible();
  await expect(page.getByRole("button", { name: "Withdraw entry" })).toHaveCount(0);
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await page.getByRole("button", { name: "Add note" }).click();
  await page.getByLabel("Entry text").fill("Mina will check the tide times.");
  await page.getByRole("button", { name: "Save entry" }).click();
  await page.getByRole("button", { name: /Edit note: Mina will/ }).click();
  await page.getByRole("button", { name: "Withdraw entry" }).click();
  await page.getByRole("button", { name: "Confirm withdrawal" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByText("Mina will check the tide times.", { exact: true })).toHaveCount(0);
});

test("returning from ChatGPT clears a joined project's launch dialog after membership is revoked", async ({ page }) => {
  test.skip(installTarget === "development", "An ordinary ChatGPT connection needs a hosted project.");
  await fixture(page, "editor");
  await page.goto("/projects/?id=harbor");
  await page.getByRole("button", { name: "Ask in ChatGPT" }).click();
  await expect(page.getByRole("dialog").getByRole("link", { name: projectTitle })).toBeVisible();
  await page.route("**/api/projects/harbor", route => route.fulfill({ status: 404, json: { error: "Project unavailable." } }));
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(page.getByText("Project unavailable.")).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Ask in ChatGPT" })).toHaveCount(0);
});

test("the bounded preview can export every page at one revision and refuses mixed revisions", async ({
  page,
  context,
  browserName,
}) => {
  await fixture(page, "conflict");
  const canInspectClipboard = browserName === "chromium";
  if (canInspectClipboard) await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const entries = Array.from({ length: 27 }, (_, i) =>
    entry("record-" + i, "note", "Log for walking route " + i + "."),
  );
  let stale = true;
  let revision = 31;
  const pages: number[] = [];
  await page.route("**/api/projects/harbor/handoff*", async (route) => {
    const query = new URL(route.request().url()).searchParams;
    const offset = query.has("beforeRevision") ? 40 - Number(query.get("beforeRevision")) : 0;
    if (offset) {
      expect(query.get("atRevision")).toBe(String(revision));
      pages.push(offset);
      if (stale) {
        revision++;
        stale = false;
        return route.fulfill({ status: 409, json: { error: "This project changed." } });
      }
    }
    const chunk = entries.slice(offset, offset + 12);
    const end = offset + chunk.length;
    return route.fulfill({
      json: {
        projectId: "harbor",
        title: projectTitle,
        role: "owner",
        revision,
        entries: chunk,
        omittedCount: entries.length - end,
        nextCursor: end < entries.length ? { atRevision: revision, beforeRevision: 40 - end } : null,
      },
    });
  });
  await page.goto("/projects/?id=harbor");
  await page.getByRole("button", { name: "Prepare handoff" }).click();
  const preview = page.getByLabel("Markdown preview");
  await expect(preview).toContainText("Revision 31");
  expect(await preview.inputValue()).not.toContain("Log for walking route 26.");
  await expect(page.getByText(/full handoff includes all 27 entries/)).toBeVisible();
  if (canInspectClipboard) await page.evaluate(() => navigator.clipboard.writeText("previous value"));
  await page.getByRole("button", { name: "Copy full handoff" }).click();
  await expect(page.getByText(/project changed while preparing/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Download full handoff" })).toBeDisabled();
  if (canInspectClipboard) expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("previous value");
  await page.getByRole("button", { name: "Refresh preview" }).click();
  await expect(preview).toContainText("Revision 32");
  await page.getByRole("button", { name: "Copy full handoff" }).click();
  await expect(page.getByText("Full handoff copied.")).toBeVisible();
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download full handoff" }).click();
  const full = await readFile((await (await download).path())!, "utf8");
  if (canInspectClipboard) expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(full);
  expect(full).toContain("Revision 32");
  expect(full).toContain("Project ID: harbor");
  expect(full).toContain(new URL("/projects/?id=harbor", page.url()).href);
  for (const e of entries) {
    expect(full).toContain("Entry ID: " + e.id + "\n");
    expect(full).toContain(e.text);
  }
  expect(full).not.toContain("older entries omitted");
  expect(pages).toEqual([12, 12, 24, 12, 24]);
});

test("publishing a memory requires an exact excerpt, a destination review, and renewed consent after edits", async ({
  page,
}) => {
  const { paths } = await fixture(page, "editor");
  const requests: {
    memoryId: string;
    memoryRevision: string;
    kind: string;
    text: string;
    idempotencyKey: string;
  }[] = [];
  const reads: string[] = [];
  const title = "Private field observations";
  let source = {
    id: "source-note",
    title,
    text: "Personal details.\r\n  First route.\r\nSecond route.\r\nPrivate footer.",
    revision: "v1",
  };
  let copied = "";
  await page.route("**/api/memories*", (route) => {
    reads.push("list");
    return route.fulfill({ json: { memories: [{ id: source.id, title }] } });
  });
  await page.route("**/api/memories/source-note", (route) => {
    reads.push("selected");
    return route.fulfill({ json: { memory: source } });
  });
  await page.route("**/api/projects/harbor/from-memory", (route) => {
    const body = route.request().postDataJSON();
    requests.push(body);
    expect(Object.keys(body).sort()).toEqual(
      ["idempotencyKey", "kind", "memoryId", "memoryRevision", "text"].sort(),
    );
    if (requests.length === 1) {
      source = {
        ...source,
        revision: "v2",
        text: "Checked today.\r\n  North route.\r\nSouth route.\r\nPrivate footer.",
      };
      return route.fulfill({ status: 409, json: { error: "The source changed. Review the note again." } });
    }
    copied = body.text;
    return route.fulfill({ json: { entryId: "published", version: 1, revision: 5 } });
  });
  await page.goto("/projects/?id=harbor");
  const start = page.getByRole("button", { name: "Add from my memories" });
  await expect(start).toBeVisible();
  expect(reads).toEqual([]);
  await start.click();
  await expect(page.getByRole("option", { name: title })).toBeAttached();
  expect(reads).toEqual(["list"]);
  await page.getByLabel("Your memory", { exact: true }).selectOption("source-note");
  await page.getByLabel("Wording to share").fill("Invented wording");
  await expect(page.getByRole("button", { name: "Review contribution" })).toBeDisabled();
  await page.getByLabel("Wording to share").fill("  First route.\nSecond route.");
  await page.getByLabel("Project section").selectOption("decision");
  await page.getByRole("button", { name: "Review contribution" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText(projectTitle);
  await expect(dialog).toContainText("Ada Rowan, Mina Ellis");
  await expect(dialog).toContainText("Current and future members");
  expect(requests).toHaveLength(0);
  await page.getByRole("button", { name: "Add to project" }).click();
  await expect(page.getByRole("button", { name: "Review current note" })).toBeVisible();
  expect(requests[0]).toMatchObject({
    kind: "decision",
    text: "  First route.\r\nSecond route.",
    memoryId: "source-note",
    memoryRevision: "v1",
  });
  await page.getByRole("button", { name: "Review current note" }).click();
  await expect(page.getByRole("button", { name: "Add to project" })).toHaveCount(0);
  await expect(page.getByText("Current original note")).toBeVisible();
  await expect(page.getByLabel("Wording to share")).toHaveValue(/First route/);
  await expect(page.getByRole("button", { name: "Review contribution" })).toBeDisabled();
  await expect(page.getByLabel("Project section")).toHaveValue("decision");
  await page.getByLabel("Wording to share").fill("  North route.\nSouth route.");
  await page.getByRole("button", { name: "Review contribution" }).click();
  await page.getByRole("button", { name: "Add to project" }).click();
  await expect(dialog).toHaveCount(0);
  expect(copied).toBe("  North route.\r\nSouth route.");
  expect(requests[1].memoryRevision).toBe("v2");
  expect(requests[1].idempotencyKey).not.toBe(requests[0].idempotencyKey);
  expect(paths.some((p) => /conversations/.test(p))).toBe(false);
});

test("a permission downgrade closes the personal picker and removes its action", async ({ page }) => {
  await fixture(page, "editor");
  await page.route("**/api/memories", (route) =>
    route.fulfill({ json: { memories: [{ id: "source-note", title: "Private walk" }] } }),
  );
  await page.route("**/api/memories/source-note", (route) =>
    route.fulfill({
      json: {
        memory: { id: "source-note", title: "Private walk", text: "Personal draft.", revision: "v1" },
      },
    }),
  );
  await page.goto("/projects/?id=harbor");
  await page.getByRole("button", { name: "Add from my memories" }).click();
  await page.getByLabel("Your memory", { exact: true }).selectOption("source-note");
  await page.getByRole("button", { name: "Review contribution" }).click();
  await page.route("**/api/projects/harbor", (route) =>
    route.fulfill({
      json: {
        project: { id: "harbor", title: projectTitle, owner, role: "viewer", revision: 5, updatedAt: date },
        entries: [],
        members: [],
      },
    }),
  );
  await page.route("**/api/projects/harbor/from-memory", (route) =>
    route.fulfill({ status: 403, json: { error: "Your project role changed." } }),
  );
  await page.getByRole("button", { name: "Add to project" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByText(/Viewer access/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Add from my memories" })).toHaveCount(0);
});

test("following a project copies its exact filter and reports only confirmed subscription state", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await fixture(page, "editor");
  let checkCount = 0;
  let active = false;
  let available = true;
  const writes: string[] = [];
  page.on("request", request => {
    if (request.method() !== "GET" && new URL(request.url()).pathname.startsWith("/api/")) writes.push(request.url());
  });
  await page.route("**/api/projects/harbor/change-subscription", route => {
    checkCount++;
    expect(route.request().method()).toBe("GET");
    return available
      ? route.fulfill({ json: { active, checkedAt: "2026-12-07T06:40:00Z" } })
      : route.fulfill({ status: 403, json: { error: "Access ended." } });
  });

  await page.goto("/projects/?id=harbor");
  const panel = page.locator("details").filter({ has: page.locator("summary", { hasText: /^Follow changes in ChatGPT$/ }) });
  await expect(panel.locator("summary").first()).toBeVisible();
  expect(checkCount).toBe(0);
  await panel.locator("summary").first().click();
  if (installTarget === "development") {
    await expect(panel).toContainText("Cloud Work needs a hosted project");
    expect(checkCount).toBe(0);
    return;
  }

  await expect(panel).toContainText("No active subscription for this project.");
  await panel.getByRole("button", { name: "Copy project task prompt" }).click();
  const prompt = await page.evaluate(() => navigator.clipboard.readText());
  expect(prompt).toContain('project.changed with the exact filter {"project_id":"harbor"}');
  expect(prompt).toContain("Start a new task at project revision 4");
  expect(prompt).toContain("the last revision successfully processed");
  expect(prompt).toContain("get_project_context");
  for (const omitted of [projectTitle, owner.displayName, "waterproof paper", "north route"]) expect(prompt).not.toContain(omitted);
  await expect(panel).toContainText("No active subscription for this project.");

  active = true;
  await panel.getByRole("button", { name: "Refresh subscription status" }).click();
  await expect(panel).toContainText("Your project-change subscription is active.");
  await expect(panel.locator("time")).toHaveAttribute("datetime", "2026-12-07T06:40:00Z");
  await expect(panel).not.toContainText("No notice recorded");
  available = false;
  await panel.getByRole("button", { name: "Refresh subscription status" }).click();
  await expect(panel).toContainText("Couldn’t check your subscription");
  await expect(panel).not.toContainText("subscription is active");
  await panel.getByRole("button", { name: "Open the current handoff" }).click();
  await expect(page.getByRole("dialog")).toContainText("Harbor field study");
  expect(writes).toEqual([]);
});

test("project notice receipts distinguish delivery from a task run and clear on access loss", async ({ page }) => {
  test.skip(installTarget === "development", "Cloud project notices require a hosted target.");
  await fixture(page, "editor");
  const changed = "2026-12-07T06:38:00Z";
  const acknowledged = "2026-12-07T06:39:00Z";
  let state: "pending" | "acknowledged" | "missed" | null = null;
  let forbidden = false;
  await page.route("**/api/projects/harbor/change-subscription", route => {
    expect(route.request().method()).toBe("GET");
    if (forbidden) return route.fulfill({ status: 403, json: { error: "Access ended." } });
    return route.fulfill({ json: {
      active: true,
      checkedAt: "2026-12-07T06:40:00Z",
      latestDelivery: state && {
        revision: state === "missed" ? 5 : 4,
        state, occurredAt: changed, acknowledgedAt: state === "acknowledged" ? acknowledged : null,
      },
    } });
  });

  await page.goto("/projects/?id=harbor");
  await page.getByText("Follow changes in ChatGPT", { exact: true }).click();
  const refresh = page.getByRole("button", { name: "Refresh subscription status" });
  await expect(page.getByText("No notice recorded for your subscription in the past 24 hours.")).toBeVisible();
  state = "pending";
  await refresh.click();
  await expect(page.getByText("Revision 4 · Pending")).toBeVisible();
  await expect(page.locator(`time[datetime="${changed}"]`)).toBeVisible();
  await expect(page.getByText("Receipt recorded", { exact: false })).toHaveCount(0);
  state = "acknowledged";
  await refresh.click();
  await expect(page.getByText("Revision 4 · Acknowledged")).toBeVisible();
  await expect(page.getByText("At least one of your subscribed endpoints confirmed receipt.")).toBeVisible();
  await expect(page.locator(`time[datetime="${acknowledged}"]`)).toBeVisible();
  await expect(page.getByRole("link", { name: "ChatGPT Scheduled" })).toHaveAttribute("href", "https://chatgpt.com/scheduled");
  const receiptPanel = page.locator("details", { has: refresh });
  expect(await receiptPanel.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  state = "missed";
  await refresh.click();
  await expect(page.getByText("Revision 5 · Missed")).toBeVisible();
  await expect(page.getByText("Revision 4 · Acknowledged")).toHaveCount(0);
  await expect(page.locator(`time[datetime="${acknowledged}"]`)).toHaveCount(0);
  await page.getByRole("button", { name: "Open the current handoff" }).click();
  await expect(page.getByRole("dialog")).toContainText("Use waterproof paper");
  await page.keyboard.press("Escape");
  forbidden = true;
  await refresh.click();
  await expect(page.getByText("Couldn’t check your subscription.", { exact: false })).toBeVisible();
  await expect(page.getByText("Your latest project notice")).toHaveCount(0);
  await expect(page.getByText("Revision 5 · Missed")).toHaveCount(0);
});

test("switching projects clears an earlier viewer receipt and reopening rechecks the subscription", async ({ page }) => {
  test.skip(installTarget === "development", "Cloud project notices require a hosted target.");
  await fixture(page, "editor");
  const beacon = { id: "beacon", title: "Beacon survey", owner, role: "viewer", revision: 1, updatedAt: date };
  await page.route("**/api/projects", route => route.fulfill({ json: { projects: [beacon], invitations: [] } }));
  await page.route("**/api/projects/beacon", route => route.fulfill({ json: { project: beacon, members: [], entries: [] } }));
  const receipt = { revision: 4, state: "acknowledged", occurredAt: date, acknowledgedAt: date };
  await page.route("**/api/projects/harbor/change-subscription", route =>
    route.fulfill({ json: { active: true, checkedAt: date, latestDelivery: receipt } }));
  let beaconChecks = 0;
  await page.route("**/api/projects/beacon/change-subscription", route => {
    beaconChecks++;
    return route.fulfill({ json: { active: false, checkedAt: date, latestDelivery: null } });
  });

  await page.goto("/projects/?id=harbor");
  const follow = page.getByText("Follow changes in ChatGPT", { exact: true });
  await follow.click();
  await expect(page.getByText("Revision 4 · Acknowledged")).toBeVisible();
  await page.getByRole("link", { name: "All projects" }).click();
  await page.getByRole("link", { name: /Beacon survey/ }).click();
  await expect(follow).toBeVisible();
  await expect(page.getByText("Revision 4 · Acknowledged")).toHaveCount(0);
  expect(beaconChecks).toBe(0);
  await follow.click();
  await expect(page.getByText("No active subscription for this project.")).toBeVisible();
  await expect(page.getByText("Your latest project notice")).toHaveCount(0);
  await follow.click();
  await follow.click();
  await expect(page.getByText("No active subscription for this project.")).toBeVisible();
  expect(beaconChecks).toBe(2);
});

test("a project reader key is shown once and can be revoked from the workspace", async ({ page }) => {
  await fixture(page, "conflict");
  const key = "fictional-test-reader-key";
  const endpoint = "https://example.test/project-mcp";
  const expiry = "2026-12-11T09:30:00Z";
  let active = false;
  await page.route("**/api/projects/harbor/readers", async (route) => {
    if (route.request().method() === "POST") {
      expect(route.request().postDataJSON()).toEqual({ client: "codex", days: 7 });
      active = true;
      return route.fulfill({ status: 201, json: { id: "sample", secret: key, endpoint, expiresAt: expiry } });
    }
    return route.fulfill({ json: { projectId: "harbor", visibility: "all", projectRevision: 4, checkedAt: date,
      readers: active ? [{ id: "sample", client: "codex", sponsorHandle: "ada", expiresAt: expiry,
        status: "current", lastReadRevision: 4, lastReadAt: date }] : [] } });
  });
  await page.route("**/api/projects/harbor/readers/sample", async (route) => {
    expect(route.request().method()).toBe("DELETE");
    active = false;
    await route.fulfill({ json: { ok: true } });
  });

  await page.goto("/projects/?id=harbor");
  const disclosure = page.getByText("Connect another agent", { exact: true });
  await disclosure.click();
  await expect(page.getByText("No active keys.")).toBeVisible();
  await page.getByRole("button", { name: "Create read-only key" }).click();
  await expect(page.getByText("Save your key now")).toBeVisible();
  await expect(page.getByText(key)).toHaveCount(0);
  await page.getByRole("button", { name: "Show key" }).click();
  await expect(page.getByText(key, { exact: true })).toBeVisible();
  await disclosure.click();
  await disclosure.click();
  await expect(page.getByText("Save your key now")).toHaveCount(0);
  await expect(page.getByText(key)).toHaveCount(0);
  await expect(page.getByText("Current · fetched revision 4")).toBeVisible();
  await page.getByRole("button", { name: "Revoke", exact: true }).click();
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  expect(active).toBe(true);
  await page.getByRole("button", { name: "Revoke", exact: true }).click();
  await page.getByRole("button", { name: "Confirm revocation" }).click();
  await expect(page.getByText("No active keys.")).toBeVisible();
  expect(active).toBe(false);
});

test("a project edit refreshes open reader status and a later fetch can be checked on demand", async ({ page }) => {
  await fixture(page, "editor");
  let revision = 4;
  let fetched: number | null = null;
  let deny = false;
  let checkedAt = date;
  const expiry = "2026-12-11T09:30:00Z";
  await page.route("**/api/projects/harbor/entries", async route => {
    revision++;
    await route.fallback();
  });
  await page.route("**/api/projects/harbor/readers", async route => {
    if (deny) return route.fulfill({ status: 403, json: { error: "Project access removed." } });
    return route.fulfill({ json: {
      projectId: "harbor", projectRevision: revision, checkedAt,
      visibility: "sponsored", readers: [{ id: "own-key", client: "codex", sponsorHandle: "mina", expiresAt: expiry,
        status: fetched === null ? "unread" : fetched === revision ? "current" : "behind",
        lastReadRevision: fetched, lastReadAt: fetched === null ? null : date }],
    } });
  });
  await page.goto("/projects/?id=harbor");
  await page.getByText("Connect another agent", { exact: true }).click();
  const panel = page.getByRole("region", { name: "Your active readers" });
  await expect(panel.getByText("Unread · no revision fetched")).toBeVisible();
  await expect(panel.getByText("Project revision 4 · Checked", { exact: false }).locator("time"))
    .toHaveAttribute("datetime", date);
  fetched = 4;
  await panel.getByRole("button", { name: "Refresh status" }).click();
  await expect(panel.getByText("Current · fetched revision 4")).toBeVisible();
  await page.getByRole("button", { name: "Add note" }).click();
  await page.getByLabel("Entry text").fill("A new decision for this project.");
  await page.getByRole("button", { name: "Save entry" }).click();
  await expect(panel.getByText("Behind · last fetched revision 4")).toBeVisible();
  await expect(panel.getByText("Project revision 5 · Checked", { exact: false })).toBeVisible();
  fetched = 5;
  checkedAt = "2026-12-04T09:32:11Z";
  await panel.getByRole("button", { name: "Refresh status" }).click();
  await expect(panel.getByText("Current · fetched revision 5")).toBeVisible();
  await expect(panel.getByText("Project revision 5 · Checked", { exact: false }).locator("time")).toHaveAttribute("datetime", checkedAt);
  deny = true;
  await panel.getByRole("button", { name: "Refresh status" }).click();
  await expect(page.getByText("Project access removed.")).toBeVisible();
  await expect(panel.getByText("Current · fetched revision 5")).toHaveCount(0);
});

test("an entry citation focuses its named source and lets the reader move on during refresh", async ({ page }) => {
  const { entries } = await fixture(page, "editor");
  await page.goto("/projects/?id=harbor#entry-d");
  const decision = page.getByRole("article", { name: "Cited decision" });
  await expect(decision).toBeFocused();
  await expect(decision).toHaveAttribute("aria-current", "location");
  await expect(decision).toBeInViewport();
  const elsewhere = page.getByRole("button", { name: "Add note" });
  await elsewhere.focus();
  entries.find(item => item.id === "d")!.text = "Use heavier waterproof paper.";
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(decision).toContainText("Use heavier waterproof paper.");
  await expect(elsewhere).toBeFocused();

  await page.evaluate(() => { window.location.hash = "entry-missing"; });
  const notice = page.getByRole("status").filter({ hasText: "This entry is unavailable in this project." });
  await expect(notice).toBeFocused();
  await expect(page.getByRole("article", { name: "Cited decision" })).toHaveCount(0);
  await page.evaluate(() => { window.location.hash = "entry-t"; });
  await expect(page.getByRole("article", { name: "Cited task" })).toBeFocused();
  await expect(notice).toHaveCount(0);
});

test("a cited entry can become available on refresh and a failed project read never reveals entry status", async ({ page }) => {
  const { entries } = await fixture(page, "editor");
  await page.goto("/projects/?id=harbor#entry-new");
  const notice = page.getByRole("status").filter({ hasText: "This entry is unavailable in this project." });
  await expect(notice).toBeFocused();
  entries.push(entry("new", "note", "The latest field survey."));
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(page.getByRole("article", { name: "Cited note" })).toBeFocused();
  await expect(notice).toHaveCount(0);

  await page.route("**/api/projects/harbor", route => route.fulfill({ status: 404, json: { error: "Project unavailable" } }));
  await page.reload();
  await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();
  await expect(notice).toHaveCount(0);
  await expect(page.getByRole("article", { name: "Cited note" })).toHaveCount(0);
});

test("search opens the cited entry and the editor previews checklists without fetching embedded images", async ({ page }) => {
  await fixture(page, "editor");
  await page.route("**/api/projects/harbor/search", route => {
    expect(route.request().postDataJSON().query).toBe("weatherproof maps");
    return route.fulfill({ json: { method: "hybrid", semanticCount: 4, searchedCount: 4,
      results: [{ id: "d", title: "Use waterproof paper", text: "Use waterproof paper for the walking maps.", kind: "decision", authorHandle: "ada", editorHandle: "charlie", version: 2 }] } });
  });
  let remoteRequests = 0;
  await page.route("https://redacted.example/**", route => { remoteRequests++; return route.abort(); });
  await page.goto("/projects/?id=harbor");
  await page.getByRole("button", { name: "Search project" }).click();
  await page.getByLabel("Search wording").fill("weatherproof maps");
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await expect(page.getByRole("status")).toContainText("Ranked by meaning");
  await expect(page.getByText("decision · @ada · v2 · edited by @charlie")).toBeVisible();
  await page.getByRole("button", { name: /Use waterproof paper/ }).click();
  await expect(page).toHaveURL(/#entry-d$/);
  await expect(page.locator("#entry-d")).toBeInViewport();
  await page.getByRole("button", { name: "Add task" }).click();
  const draft = page.getByLabel("Entry text");
  // Capture the selection when the toolbar gesture ends, before the user can select all and replace it.
  await draft.evaluate((field: HTMLTextAreaElement) => {
    document.addEventListener("click", () => {
      field.dataset.selectedOnFormat = field.value.slice(field.selectionStart, field.selectionEnd);
    }, { once: true });
  });
  await page.getByRole("button", { name: "Checklist", exact: true }).click();
  await expect(draft).toHaveAttribute("data-selected-on-format", "Task");
  await expect(draft).toHaveValue("- [ ] Task");
  await draft.fill("## Route\n\n- [ ] Inspect ramp\n\n![Map](https://redacted.example/map.png)");
  await page.getByRole("button", { name: "Preview", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Route" })).toBeVisible();
  await page.getByRole("checkbox", { name: "Inspect ramp" }).check();
  await page.getByRole("button", { name: "Save entry" }).click();
  const entry = page.locator("#entry-new");
  await expect(entry.getByRole("checkbox", { name: "Inspect ramp" })).toBeChecked();
  expect(remoteRequests).toBe(0);
});

test("a member can trace an edit to its live entry and see a withdrawal without its former wording", async ({ page }) => {
  await fixture(page, "editor");
  await page.route("**/api/projects/harbor/changes?afterRevision=*", route => {
    const after = Number(new URL(route.request().url()).searchParams.get("afterRevision"));
    return route.fulfill({ json: {
      projectRevision: 4, historyStartsAt: 2, completeFromRequestedRevision: after >= 2, nextAfterRevision: null,
      changes: [{ revision: 3, entryId: "d", entryVersion: 2, kind: "decision", action: "edited", actorHandle: "mina", changedAt: date, currentEntryUrl: "#entry-d" },
        { revision: 4, entryId: "old", entryVersion: 2, kind: "note", action: "withdrawn", actorHandle: "ada", changedAt: date, currentEntryUrl: null }].filter(c => c.revision > after),
    } });
  });
  await page.goto("/projects/?id=harbor");
  await page.getByRole("button", { name: "Activity", exact: true }).click();
  await page.getByRole("button", { name: "Look up a revision" }).click();
  await expect(page.getByRole("button", { name: /Save my place/ })).toHaveCount(0);
  await expect(page.getByText("@mina edited a decision")).toBeVisible();
  await expect(page.getByText("@ada withdrew a note")).toBeVisible();
  await expect(page.getByText("Entry history begins at revision 2 for this project.")).toBeVisible();
  await page.getByLabel("Changes after revision").fill("3");
  await page.getByRole("button", { name: "Show changes" }).click();
  await expect(page.getByText("@mina edited a decision")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Read current entry" })).toHaveCount(0);
});

const editedDecision = {
  revision: 3, entryId: "d", entryVersion: 2, kind: "decision", action: "edited", actorHandle: "mina",
  changedAt: date, currentEntryUrl: "#entry-d",
  currentEntryPreview: { text: "Use waterproof paper for the walking maps.", version: 3, truncated: false, editorHandle: "ada" },
};
const withdrawnNote = {
  revision: 4, entryId: "n", entryVersion: 3, kind: "note", action: "withdrawn", actorHandle: "ada",
  changedAt: date, currentEntryUrl: null,
  currentEntryPreview: null,
};

async function closeActivityAndSettle(page: Page, action: "Close" | "Read current entry") {
  const dialog = page.getByRole("dialog");
  await dialog.evaluate(element => {
    const root = element.ownerDocument.documentElement;
    delete root.dataset.activityDismissed;
    // Radix restores focus after unmount. A pre-dismissal frame may already show the destination.
    element.addEventListener("focusScope.autoFocusOnUnmount", () => {
      requestAnimationFrame(() => requestAnimationFrame(() => { root.dataset.activityDismissed = "true"; }));
    }, { once: true });
  });
  await dialog.getByRole("button", { name: action, exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-activity-dismissed", "true");
}

test("a viewer pages a private review, explicitly saves its shown revision, and can catch the next edit", async ({ page }, info) => {
  const { entries } = await fixture(page, "editor");
  const writes: unknown[] = [];
  let reviewed = 2;
  await page.route("**/api/projects/harbor", route => route.fulfill({ json: {
    project: { id: "harbor", title: projectTitle, owner, role: "viewer", revision: 5, updatedAt: date },
    members: [], entries,
  } }));
  await page.route("**/api/projects/harbor/catchup*", route => {
    const cursor = new URL(route.request().url()).searchParams.get("cursor");
    const nextEdit = { ...editedDecision, revision: 5, actorHandle: "third-editor",
      currentEntryPreview: { text: "Show <b>dry storage</b> on every map.", version: 3, truncated: true } };
    const shown = reviewed === 4 ? 5 : cursor ? 4 : 3;
    return route.fulfill({ json: {
      projectId: "harbor", reviewedThrough: reviewed, projectRevision: reviewed === 4 ? 5 : 4,
      throughRevision: shown, changes: [shown === 3 ? editedDecision : shown === 4 ? withdrawnNote : nextEdit],
      historyStartsAt: 1, completeFromRequestedRevision: true,
      nextCursor: shown === 3 ? "next/page" : null, reviewToken: "through-" + shown,
    } });
  });
  await page.route("**/api/projects/harbor/reviewed", route => {
    expect(route.request().method()).toBe("POST");
    writes.push(route.request().postDataJSON());
    reviewed = 4;
    return route.fulfill({ json: { projectId: "harbor", reviewedThrough: reviewed } });
  });

  await page.goto("/projects/?id=harbor");
  await page.getByRole("button", { name: "Activity", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Since your last review" });
  await expect(dialog.getByText("Your place · Revision 2")).toBeVisible();
  await expect(dialog.getByText("@mina edited a decision")).toBeVisible();
  await expect(dialog.getByText("Use waterproof paper for the walking maps.")).toBeVisible();
  await expect(dialog.getByText("Current wording · v3 (this change was v2) · edited by @ada")).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Save my place through revision 3" })).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Save my place through revision 4" })).toHaveCount(0);
  await dialog.screenshot({ path: info.outputPath("personal-project-review.png") });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect((await new AxeBuilder({ page }).include('[role="dialog"]').analyze()).violations).toEqual([]);

  await dialog.getByRole("button", { name: "Next changes" }).click();
  await expect(dialog.getByText("@ada withdrew a note")).toBeVisible();
  await expect(dialog.getByText(/Current wording/)).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: "Read current entry" })).toHaveCount(0);
  expect(writes).toEqual([]);
  await dialog.getByRole("button", { name: "Save my place through revision 4" }).click();
  await expect(dialog.getByText("Your place is saved through revision 4.")).toBeVisible();
  await expect(dialog.getByText("@third-editor edited a decision")).toBeVisible();
  await expect(dialog.getByText("Show <b>dry storage</b> on every map.…")).toBeVisible();
  await expect(dialog.locator("b")).toHaveCount(0);
  expect(writes).toEqual([{ reviewToken: "through-4", throughRevision: 4 }]);
  await closeActivityAndSettle(page, "Read current entry");
  await expect(page).toHaveURL(/#entry-d$/);
  await expect(page.getByRole("article", { name: "Cited decision" })).toBeFocused();
  expect(writes).toHaveLength(1);
});

test("first review recovers from an expired page and clears personal activity when access is lost", async ({ page }) => {
  await fixture(page, "conflict");
  const writes: unknown[] = [];
  let reads = 0;
  let saved = false;
  let inaccessible = false;
  await page.route("**/api/projects/harbor/catchup*", route => {
    reads++;
    if (inaccessible) return route.fulfill({ status: 404, json: { error: "Project unavailable." } });
    return route.fulfill({ json: {
      projectId: "harbor", reviewedThrough: saved ? 4 : null, projectRevision: 4,
      throughRevision: 4, historyStartsAt: 2, completeFromRequestedRevision: saved,
      changes: saved ? [] : [editedDecision], nextCursor: null, reviewToken: "page-" + reads,
    } });
  });
  await page.route("**/api/projects/harbor/reviewed", route => {
    writes.push(route.request().postDataJSON());
    if (writes.length === 1) return route.fulfill({ status: 409, json: { error: "Your review page has expired." } });
    saved = true;
    return route.fulfill({ json: { projectId: "harbor", reviewedThrough: 4 } });
  });
  await page.goto("/projects/?id=harbor#activity");
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("No saved review yet")).toBeVisible();
  await expect(dialog.getByText("Entry history begins at revision 2 for this project.")).toBeVisible();
  await expect(dialog.getByText("@mina edited a decision")).toBeVisible();
  expect(writes).toHaveLength(0);
  await dialog.getByRole("button", { name: "Save my place through revision 4" }).click();
  await expect(dialog.getByRole("alert")).toHaveText("Your review page has expired.");
  await expect(dialog.getByText("@mina edited a decision")).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: /Save my place/ })).toHaveCount(0);
  await dialog.getByRole("button", { name: "Refresh review" }).click();
  await expect(dialog.getByText("No saved review yet")).toBeVisible();
  expect(writes).toHaveLength(1);

  await dialog.getByRole("button", { name: "Save my place through revision 4" }).click();
  await expect(dialog.getByText("You’re caught up through revision 4.")).toBeVisible();
  expect(writes).toEqual([{ reviewToken: "page-1", throughRevision: 4 }, { reviewToken: "page-2", throughRevision: 4 }]);
  await expect(dialog.getByRole("button", { name: /Save my place/ })).toHaveCount(0);
  inaccessible = true;
  await dialog.getByRole("button", { name: "Refresh review" }).click();
  await expect(dialog.getByRole("alert")).toHaveText("Project unavailable.");
  await expect(dialog.getByText("Your place · Revision 4")).toHaveCount(0);
  await expect(dialog.getByText("Your place is saved through revision 4.")).toHaveCount(0);
});

test("the activity link survives sign-in, dismisses once, and preserves entry navigation", async ({ page }) => {
  const project = "44444444-4444-4444-8444-444444444444";
  const target = "/projects/?id=" + project + "#activity";
  const { entries } = await fixture(page, "conflict");
  let signedIn = false;
  const writes: string[] = [];
  await page.route("**/api/auth/session", route =>
    route.fulfill({ json: { user: signedIn ? { id: "user", username: "ada" } : null } }));
  await page.route("**/api/projects/" + project, route => route.fulfill({ json: {
    project: { id: project, title: projectTitle, owner, role: "editor", revision: 4, updatedAt: date }, entries, members: [],
  } }));
  await page.route("**/api/projects/" + project + "/catchup", route => route.fulfill({ json: {
    projectId: project, reviewedThrough: 2, projectRevision: 4, throughRevision: 4,
    historyStartsAt: 1, completeFromRequestedRevision: true, changes: [editedDecision], nextCursor: null, reviewToken: "unused",
  } }));
  page.on("request", request => { if (request.method() === "POST") writes.push(request.url()); });
  await page.goto(target);
  const login = page.getByRole("link", { name: "Sign in", exact: true });
  await expect(login).toHaveAttribute("href", "/login/?next=" + encodeURIComponent(target));
  await login.click();
  await expect(page).toHaveURL(/\/login\/\?next=/);
  signedIn = true;
  await page.goto(target);
  const dialog = page.getByRole("dialog", { name: "Since your last review" });
  await expect(dialog.getByText("@mina edited a decision")).toBeVisible();
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(page).toHaveURL(new RegExp("id=" + project + "$"));
  await page.reload();
  await expect(page.getByRole("heading", { name: projectTitle })).toBeVisible();
  await expect(dialog).toHaveCount(0);
  await page.evaluate(() => { location.hash = "activity"; });
  await closeActivityAndSettle(page, "Read current entry");
  await expect(page).toHaveURL(/#entry-d$/);
  await expect(page.getByRole("article", { name: "Cited decision" })).toBeFocused();
  await expect(dialog).toHaveCount(0);
  expect(writes).toEqual([]);
});

test("closing Activity restores its opener and selecting a source focuses the same entry or its unavailable notice", async ({ page }) => {
  await fixture(page, "editor");
  let source = "d";
  await page.route("**/api/projects/harbor/catchup", route => route.fulfill({ json: {
    projectId: "harbor", reviewedThrough: 2, projectRevision: 4, throughRevision: 4, historyStartsAt: 1,
    completeFromRequestedRevision: true, changes: [{ ...editedDecision, entryId: source, currentEntryUrl: "#entry-" + source }],
    nextCursor: null, reviewToken: "unused",
  } }));
  await page.goto("/projects/?id=harbor#entry-d");
  const entry = page.getByRole("article", { name: "Cited decision" });
  await expect(entry).toBeFocused();
  const activity = page.getByRole("button", { name: "Activity", exact: true });
  await activity.focus();
  await activity.press("Enter");
  await closeActivityAndSettle(page, "Close");
  await expect(activity).toBeFocused();
  await activity.press("Enter");
  await closeActivityAndSettle(page, "Read current entry");
  await expect(entry).toBeFocused();
  source = "removed-before-opening";
  await activity.click();
  await closeActivityAndSettle(page, "Read current entry");
  await expect(page).toHaveURL(/#entry-removed-before-opening$/);
  await expect(page.getByRole("status").filter({ hasText: "This entry is unavailable in this project." })).toBeFocused();
});

test("a late review page from a different project never replaces the open review", async ({ page }) => {
  const { entries } = await fixture(page, "conflict");
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  const first = page.waitForRequest("**/api/projects/harbor/catchup");
  await page.route("**/api/projects/harbor/catchup", async route => {
    await hold;
    return route.fulfill({ json: {
      projectId: "harbor", reviewedThrough: 1, projectRevision: 4, throughRevision: 4,
      historyStartsAt: 1, completeFromRequestedRevision: true, changes: [editedDecision], nextCursor: null, reviewToken: "previous",
    } });
  });
  await page.route("**/api/projects/river", route => route.fulfill({ json: {
    project: { id: "river", title: "River pilot", role: "viewer", owner, revision: 8, updatedAt: date }, entries, members: [],
  } }));
  await page.route("**/api/projects/river/catchup", route => route.fulfill({ json: {
    projectId: "river", reviewedThrough: 8, projectRevision: 8, throughRevision: 8,
    historyStartsAt: 1, completeFromRequestedRevision: true, changes: [], nextCursor: null, reviewToken: "current",
  } }));
  await page.goto("/projects/?id=harbor#activity");
  await first;
  await page.evaluate(() => { history.pushState(null, "", "/projects/?id=river#activity"); });
  const dialog = page.getByRole("dialog", { name: "Since your last review" });
  await expect(dialog.getByText("You’re caught up through revision 8.")).toBeVisible();
  const late = page.waitForResponse("**/api/projects/harbor/catchup");
  release();
  await late;
  await expect(dialog.getByText("@mina edited a decision")).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: /Save my place/ })).toHaveCount(0);
  await expect(dialog.getByText("Your place · Revision 8")).toBeVisible();
});
