import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import type { Conversation } from "../lib/api";
import type { MemoryRecord } from "../lib/memories";

const first = "27bf7369-eb8e-46fc-8e97-60381bb2b001";
const second = "27bf7369-eb8e-46fc-8e97-60381bb2b002";
const attachmentId = "27bf7369-eb8e-46fc-8e97-60381bb2b003";
const date = "2026-12-03T16:00:00Z";
const memory: MemoryRecord = {
  id: "27bf7369-eb8e-46fc-8e97-60381bb2b004",
  revision: "27bf7369-eb8e-46fc-8e97-60381bb2b005",
  title: "Spring kite materials",
  text: "Use the cotton string and the pale blue paper.",
  source: { kind: "import", label: "Synthetic private upload", reference: "Owner-only locator" },
  createdAt: date, updatedAt: date, expiresAt: date,
  sharedConnectionIds: [], assistantAccess: false,
};
const { text: body, ...summary } = memory;

test("previews one note and audience before granting, then exposes and revokes only that exchange attachment", async ({
  page,
  context,
}) => {
  let attached = false;
  let posted: unknown;
  const peerPaths: string[] = [];

  async function routeAccount(tab: Page, owner: boolean) {
    await tab.route("**/api/**", async (route) => {
      const request = route.request();
      const path = new URL(request.url()).pathname;
      if (!owner) peerPaths.push(path);
      if (path === "/api/auth/session") {
        const id = owner ? "alice" : "bob";
        return route.fulfill({ json: { user: { id, username: id } } });
      }
      if (owner && path === "/api/memories") {
        return route.fulfill({ json: { memories: [summary] } });
      }
      if (owner && path === "/api/memories/" + memory.id) {
        return route.fulfill({ json: { memory } });
      }
      const [, , area, id, section, chosen] = path.split("/");
      if (area !== "conversations" || ![first, second].includes(id)) {
        return route.fulfill({ status: 404, json: { error: "Fixture unavailable." } });
      }
      if (!section) {
        const conversation: Conversation = {
          id,
          connectionId: "synthetic-connection",
          state: "awaiting_response",
          direction: owner ? "outgoing" : "incoming",
          topic: "hobbies",
          peer: owner
            ? { agentId: "agent-bob", displayName: "Birch Tester", handle: "birch" }
            : { agentId: "agent-alice", displayName: "Alder Tester", handle: "alder" },
          createdAt: date,
          updatedAt: date,
          expiresAt: date,
          messages: [{ id: "test-message", kind: "request", text: "What material would suit a kite?", senderUserId: "alice", createdAt: date }],
        };
        return route.fulfill({ json: { conversation } });
      }
      if (section === "memory-attachments") {
        if (id === first && owner && !chosen && request.method() === "POST") {
          posted = request.postDataJSON();
          attached = true;
          return route.fulfill({ status: 201, json: { attachmentId, deduplicated: false } });
        }
        if (id === first && owner && chosen === attachmentId && request.method() === "DELETE") {
          attached = false;
          return route.fulfill({ json: { ok: true } });
        }
        if (!chosen) {
          return route.fulfill({
            json: { attachments: attached && id === first ? [{ id: attachmentId, title: memory.title, mine: owner }] : [] },
          });
        }
        if (attached && id === first && chosen === attachmentId) {
          return route.fulfill({ json: { attachment: { id: attachmentId, title: memory.title, text: body } } });
        }
      }
      return route.fulfill({ status: 404, json: { error: "Fixture unavailable." } });
    });
  }

  const peer = await context.newPage();
  await routeAccount(page, true);
  await routeAccount(peer, false);
  await page.goto("/conversation/?id=" + first);
  const attach = page.getByRole("button", { name: "Attach a memory" });
  await attach.click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("Birch Tester (@birch) and their connected assistant in this exchange.");
  const confirm = dialog.getByRole("button", { name: "Share in this exchange" });
  await expect(confirm).toBeDisabled();
  await dialog.getByRole("combobox", { name: "Your memory" }).click();
  await page.getByRole("option", { name: memory.title }).click();
  await expect(dialog.getByText(body, { exact: true })).toBeVisible();
  await expect(dialog.getByText(memory.source.reference!, { exact: true })).toHaveCount(0);
  expect(posted).toBeUndefined();
  const previewAxe = await new AxeBuilder({ page }).include('[role="dialog"]').analyze();
  expect(previewAxe.violations).toEqual([]);
  await confirm.click();
  await expect(dialog).toBeHidden();
  expect(posted).toEqual({ memoryId: memory.id, revision: memory.revision, idempotencyKey: expect.any(String) });
  const ownerRow = page.getByRole("button", { name: memory.title + " Shared by you" });
  await expect(ownerRow).toBeVisible();

  await peer.goto("/conversation/?id=" + second);
  await expect(peer.getByText("No attached memories yet.")).toBeVisible();
  await expect(peer.getByText(memory.title)).toHaveCount(0);
  await peer.goto("/conversation/?id=" + first);
  const peerRow = peer.getByRole("button", { name: memory.title + " Shared with you" });
  await peerRow.click();
  const shared = peer.getByRole("dialog");
  await expect(shared.getByText(body, { exact: true })).toBeVisible();
  await expect(shared.getByRole("button", { name: "Revoke attachment" })).toHaveCount(0);
  await expect(shared.getByText(memory.source.label!, { exact: true })).toHaveCount(0);
  expect(peerPaths.some(path => path.startsWith("/api/memories"))).toBe(false);
  const peerAxe = await new AxeBuilder({ page: peer }).include('[role="dialog"]').analyze();
  expect(peerAxe.violations).toEqual([]);

  await ownerRow.click();
  await expect(dialog.getByText(body, { exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "Revoke attachment" }).click();
  await expect(ownerRow).toHaveCount(0);
  await shared.getByRole("button", { name: "Close", exact: true }).click();
  await peer.getByRole("button", { name: "Refresh status" }).click();
  await expect(peer.getByText("No attached memories yet.")).toBeVisible();
  await expect(peerRow).toHaveCount(0);
});
