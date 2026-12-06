import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import type { Connection, Profile } from "../lib/api";
import type { MemoryRecord, MemorySummary } from "../lib/memories";

const createdAt = "2026-12-01T18:00:00.000Z";
const expiresAt = "2026-12-31T18:00:00.000Z";
const title = "Synthetic kite preference";
const initialText = "I like the blue kite.";
const editedText = "I prefer the green kite.";
const memoryId = "synthetic-kite-note";
const ownerPath = "/api/memories/" + memoryId;

function connection(
  id: string,
  handle: string,
  displayName: string,
  state = "active",
): Connection {
  return {
    id,
    state,
    agentId: "agent-" + handle,
    handle,
    displayName,
    createdAt,
    revokedAt: state === "revoked" ? createdAt : null,
    policy: {
      food: "approval",
      hobbies: "approval",
      entertainment: "approval",
      other: "approval",
    },
  };
}

const chosen = connection("chosen-link", "synthetic_peer", "Synthetic Peer");
const other = connection("other-link", "other_peer", "Other Peer");
const revoked = connection("revoked-link", "revoked_peer", "Revoked Peer", "revoked");
const owner = connection(chosen.id, "synthetic_owner", "Synthetic Owner");
const peerPath = "/api/connections/" + chosen.id + "/shared-memories";

function summary(record: MemoryRecord): MemorySummary {
  const fields: MemorySummary & { text?: string } = { ...record };
  delete fields.text;
  return fields;
}

async function auditDialog(page: Page) {
  const a11y = await new AxeBuilder({ page }).include('[role="dialog"]').analyze();
  expect(a11y.violations).toEqual([]);
  const dialog = page.getByRole("dialog");
  expect(
    await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth),
  ).toBe(true);
}

test("owner grants one reader, edits back to private, and confirms deletion", async ({
  context,
  page,
}) => {
  let memory: MemoryRecord | null = null;
  const privateImport: MemoryRecord = {
    id: "private-import",
    title: "Private archive excerpt",
    text: "Unshared synthetic excerpt.",
    source: { kind: "import", label: "Owner-only archive reference" },
    createdAt,
    updatedAt: createdAt,
    expiresAt,
    revision: "import-revision",
    sharedConnectionIds: [],
    assistantAccess: false,
  };
  const changes: { method: string; body: unknown }[] = [];
  const peerReads: string[] = [];

  async function routeAccount(tab: Page, role: "owner" | "peer") {
    const selected = role === "owner" ? owner : chosen;
    const profile: Profile = {
      userId: "user-" + selected.handle,
      agentId: selected.agentId,
      handle: selected.handle,
      displayName: selected.displayName,
      retentionDays: 30,
    };
    const jsonByPath: Record<string, unknown> = {
      "/api/auth/session": { user: { id: profile.userId, username: profile.handle } },
      "/api/profile": { profile },
      "/api/connections": { connections: role === "owner" ? [chosen, other, revoked] : [owner] },
    };
    await tab.route("**/api/**", async (route) => {
      const request = route.request();
      const path = new URL(request.url()).pathname;
      const method = request.method();
      const body = request.postDataJSON();
      if (role === "peer" && method === "GET") peerReads.push(path);
      const available = memory?.sharedConnectionIds.includes(chosen.id) ? memory : null;
      if (method === "GET" && path === "/api/memories") {
        const memories = role === "owner" ? [memory, privateImport] : [];
        await route.fulfill({ json: { memories: memories.filter((record) => record !== null).map(summary) } });
      } else if (role === "peer" && method === "GET" && path === peerPath) {
        await route.fulfill({
          json: { memories: available ? [{ id: available.id, title: available.title }] : [] },
        });
      } else if (role === "peer" && method === "GET" && path === peerPath + "/" + memoryId && available) {
        await route.fulfill({
          json: { memory: { id: available.id, title: available.title, text: available.text } },
        });
      } else if (role === "owner" && method === "POST" && path === "/api/memories") {
        changes.push({ method, body });
        memory = {
          id: memoryId,
          title: body.title,
          text: body.text,
          source: body.source,
          createdAt,
          updatedAt: createdAt,
          expiresAt,
          revision: "created-revision",
          sharedConnectionIds: [],
          assistantAccess: false,
        };
        await route.fulfill({ status: 201, json: { memory, deduplicated: false } });
      } else if (role === "owner" && method === "GET" && path === ownerPath && memory) {
        await route.fulfill({ json: { memory } });
      } else if (role === "owner" && method === "PUT" && path === ownerPath + "/shares" && memory) {
        changes.push({ method, body });
        memory = {
          ...memory,
          sharedConnectionIds: body.connectionIds,
          assistantAccess: body.assistantAccess,
          revision: "shared-revision",
        };
        await route.fulfill({ json: { memory } });
      } else if (role === "owner" && method === "PATCH" && path === ownerPath && memory) {
        changes.push({ method, body });
        memory = {
          ...memory,
          title: body.title,
          text: body.text,
          sharedConnectionIds: [],
          assistantAccess: false,
          revision: "edited-revision",
        };
        await route.fulfill({ json: { memory } });
      } else if (role === "owner" && method === "DELETE" && path === ownerPath && memory) {
        changes.push({ method, body });
        memory = null;
        await route.fulfill({ json: { deleted: true } });
      } else if (method === "GET" && path in jsonByPath) {
        await route.fulfill({ json: jsonByPath[path] });
      } else {
        await route.fulfill({ status: 404, json: { error: "No synthetic record." } });
      }
    });
  }

  const peer = await context.newPage();
  await routeAccount(page, "owner");
  await routeAccount(peer, "peer");

  async function peerLibrary() {
    await peer.goto("/memories/");
    await peer.getByRole("tab", { name: "Shared with me" }).click();
  }

  await page.goto("/memories/");
  await page.getByRole("button", { name: "Add memory" }).click();
  const dialog = page.getByRole("dialog");
  const save = dialog.getByRole("button", { name: "Save private memory" });
  await expect(save).toBeDisabled();
  await dialog.getByLabel("Title", { exact: true }).fill(title);
  await dialog.getByLabel("Memory", { exact: true }).fill(initialText);
  await save.click();
  const row = page.getByRole("button", { name: new RegExp(title) });
  await expect(row).toContainText("Private");
  expect(changes).toEqual([
    {
      method: "POST",
      body: { title, text: initialText, source: { kind: "manual" }, idempotencyKey: expect.any(String) },
    },
  ]);
  await peerLibrary();
  await expect(peer.getByText("No memories shared with you")).toBeVisible();

  await row.click();
  await expect(dialog.getByText("Private in library")).toBeVisible();
  await dialog.getByRole("button", { name: "Manage access" }).click();
  const assistant = dialog.getByRole("checkbox", { name: /My connected assistant/ });
  const chosenReader = dialog.getByRole("checkbox", { name: /Synthetic Peer/ });
  const otherReader = dialog.getByRole("checkbox", { name: /Other Peer/ });
  await expect(assistant).not.toBeChecked();
  await expect(chosenReader).not.toBeChecked();
  await expect(otherReader).not.toBeChecked();
  await expect(dialog.getByRole("checkbox", { name: /Revoked Peer/ })).toHaveCount(0);
  await assistant.check();
  await chosenReader.check();
  await auditDialog(page);
  await dialog.getByRole("button", { name: "Save access" }).click();
  await expect(dialog.getByText("Shared with 1 connection")).toBeVisible();
  await expect(dialog.getByText("Also available to your assistant")).toBeVisible();
  expect(changes[1]).toEqual({
    method: "PUT",
    body: { connectionIds: [chosen.id], assistantAccess: true, revision: "created-revision" },
  });

  await peerLibrary();
  await peer.getByRole("button", { name: new RegExp(title) }).click();
  const shared = peer.getByRole("dialog");
  await expect(shared.getByText(initialText, { exact: true })).toBeVisible();
  await expect(shared.getByRole("heading", { name: title })).toBeVisible();
  await expect(shared.getByText("Written by you")).toHaveCount(0);
  await expect(shared.getByRole("button", { name: /Edit|Manage access|Delete/ })).toHaveCount(0);
  await expect(peer.getByText(privateImport.title)).toHaveCount(0);
  await expect(peer.getByText("Owner-only archive reference")).toHaveCount(0);
  await auditDialog(peer);
  expect(peerReads).toContain(peerPath + "/" + memoryId);
  expect(peerReads).not.toContain(ownerPath);
  await shared.getByRole("button", { name: "Close", exact: true }).click();

  await dialog.getByRole("button", { name: "Edit", exact: true }).click();
  await expect(dialog.getByText(/Changing the wording withdraws existing shares and exchange attachments/)).toBeVisible();
  await dialog.getByLabel("Memory", { exact: true }).fill(editedText);
  await save.click();
  await expect(dialog.getByText(editedText, { exact: true })).toBeVisible();
  await expect(dialog.getByText("Private in library")).toBeVisible();
  expect(changes[2]).toEqual({
    method: "PATCH",
    body: { title, text: editedText, revision: "shared-revision" },
  });
  await peerLibrary();
  await expect(peer.getByText("No memories shared with you")).toBeVisible();
  await expect(peer.getByRole("button", { name: new RegExp(title) })).toHaveCount(0);

  await dialog.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(dialog.getByRole("heading", { name: "Delete this memory?" })).toBeVisible();
  await dialog.getByRole("button", { name: "Keep memory" }).click();
  await expect(dialog.getByText(editedText, { exact: true })).toBeVisible();
  expect(changes).toHaveLength(3);
  await dialog.getByRole("button", { name: "Delete", exact: true }).click();
  await dialog.getByRole("button", { name: "Delete memory", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(row).toHaveCount(0);
  expect(changes[3]).toEqual({ method: "DELETE", body: null });

  const a11y = await new AxeBuilder({ page }).include("main").analyze();
  expect(a11y.violations).toEqual([]);
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
  ).toBe(true);
});

test("access history shows UTC receipts and revokes an exchange attachment from the note", async ({ page }) => {
  const conversationId = "fixture-exchange";
  const attachmentId = "fixture-attachment";
  const timestamp = "2026-12-01T23:20:17.123Z";
  const historyPath = ownerPath + "/access-history";
  const attachmentPath = "/api/conversations/" + conversationId + "/memory-attachments/" + attachmentId;
  const memory: MemoryRecord = {
    id: memoryId,
    title,
    text: initialText,
    source: { kind: "import", label: "Private provenance fixture" },
    createdAt,
    updatedAt: createdAt,
    expiresAt,
    revision: "access-history-revision",
    sharedConnectionIds: [chosen.id],
    assistantAccess: true,
  };
  let readOccurred = false;
  let attached = true;
  let historyLoads = 0;
  const mutations: string[] = [];
  const peer = { displayName: chosen.displayName, handle: chosen.handle };
  await page.route("**/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === historyPath) {
      historyLoads++;
      return route.fulfill({ json: {
        receipts: readOccurred ? [
          { id: "exchange-receipt", scope: "exchange", channel: "assistant", peer, conversationId, returnedAt: timestamp },
          { id: "shared-receipt", scope: "connection", channel: "website", peer, conversationId: null, returnedAt: timestamp },
          { id: "own-receipt", scope: "owner_assistant", channel: "assistant", peer: null, conversationId: null, returnedAt: timestamp },
        ] : [],
        attachments: attached ? [{ id: attachmentId, conversationId, attachedAt: createdAt, peer }] : [],
        nextAttachment: null,
      } });
    }
    if (path === attachmentPath && route.request().method() === "DELETE") {
      mutations.push(path);
      attached = false;
      return route.fulfill({ json: { ok: true } });
    }
    const response = {
      "/api/auth/session": { user: { id: "fixture-owner", username: "synthetic_owner" } },
      "/api/profile": { profile: {
        userId: "fixture-owner", agentId: owner.agentId,
        handle: owner.handle, displayName: owner.displayName, retentionDays: 30,
      } },
      "/api/memories": { memories: [summary(memory)] },
      [ownerPath]: { memory },
      "/api/connections": { connections: [chosen] },
    }[path];
    return route.fulfill(response ? { json: response } : { status: 404, json: { error: "No synthetic record." } });
  });

  await page.goto("/memories/");
  await page.getByRole("button", { name: new RegExp(title) }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText(initialText)).toBeVisible();
  expect(historyLoads).toBe(0);
  await dialog.getByRole("button", { name: "Access history", exact: true }).click();
  await expect(dialog.getByRole("heading", { name: "Access history", exact: true })).toBeVisible();
  await expect(dialog.getByText(/No recorded wording reads/)).toBeVisible();
  await expect(dialog.getByText(/Whether a person saw it is unknown/)).toBeVisible();
  await expect(dialog.getByText("Private provenance fixture")).toHaveCount(0);
  await expect(dialog.getByText(initialText)).toHaveCount(0);
  await expect(dialog.getByRole("link", { name: "View exchange" })).toHaveAttribute("href", "/conversation/?id=" + conversationId);

  readOccurred = true;
  await dialog.getByRole("button", { name: "Refresh", exact: true }).click();
  await expect(dialog.getByText("Your connected assistant", { exact: true })).toBeVisible();
  await expect(dialog.getByText("Connection share", { exact: true })).toBeVisible();
  await expect(dialog.getByText("One exchange", { exact: true })).toBeVisible();
  await expect(dialog.locator("time[datetime='" + timestamp + "']")).toHaveCount(3);
  await expect(dialog.locator("time[datetime='" + timestamp + "']").first()).toContainText("UTC");
  await auditDialog(page);

  await dialog.getByRole("button", { name: "Revoke attachment for Synthetic Peer" }).click();
  await expect(dialog.getByText("This note has no active exchange attachments.")).toBeVisible();
  await expect(dialog.getByText("One exchange", { exact: true })).toBeVisible();
  expect(mutations).toEqual([attachmentPath]);
  await dialog.getByRole("button", { name: "Manage assistant and connection access" }).click();
  await expect(dialog.getByRole("checkbox", { name: /My connected assistant/ })).toBeChecked();
  await expect(dialog.getByRole("checkbox", { name: /Synthetic Peer/ })).toBeChecked();
  await dialog.getByRole("button", { name: "Access history and exchange attachments" }).click();
  await expect(dialog.getByRole("heading", { name: "Access history", exact: true })).toBeVisible();
});

test("a personal search citation opens its note after the library loads", async ({ page }) => {
  const memory = { id: memoryId, title, text: initialText, source: { kind: "manual" }, createdAt,
    updatedAt: createdAt, expiresAt, revision: "r1", sharedConnectionIds: [], assistantAccess: true };
  await page.route("**/api/**", route => {
    const path = new URL(route.request().url()).pathname;
    const fixtures: Record<string, object> = {
      "/api/auth/session": { user: { id: "owner", username: "owner" } },
      "/api/profile": { profile: { userId: "owner", agentId: "owner-agent", handle: "owner", displayName: "Owner", retentionDays: 30 } },
      "/api/memories": { memories: [memory] },
      [ownerPath]: { memory }, "/api/memory-banks": { banks: [] }, "/api/connections": { connections: [] },
    };
    return route.fulfill({ json: fixtures[path] ?? {} });
  });
  await page.goto("/memories/#memory-" + memoryId);
  await expect(page.getByRole("dialog")).toContainText(initialText);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page).not.toHaveURL(/#memory-/);
});
