import { expect, test } from "@playwright/test";
import type { MemoryBank, MemoryRecord } from "../lib/memories";

test("create a default bank, save a note there, and pin it to the bulletin board", async ({ page }) => {
  const banks: MemoryBank[] = [];
  let memory: MemoryRecord | undefined;
  await page.route("**/api/**", async route => {
    const path = new URL(route.request().url()).pathname;
    const method = route.request().method();
    const data = route.request().postDataJSON();
    if (path === "/api/auth/session") return route.fulfill({ json: { user: { id: "owner", username: "owner" } } });
    if (path === "/api/profile") return route.fulfill({ json: { profile: { userId: "owner", handle: "owner", displayName: "Owner" } } });
    if (path === "/api/connections") return route.fulfill({ json: { connections: [] } });
    if (path === "/api/memory-banks") {
      if (method === "POST") {
        const id = crypto.randomUUID();
        banks.push({ id, name: data.name, isDefault: false, assistantVisible: false });
        return route.fulfill({ status: 201, json: { id } });
      }
      return route.fulfill({ json: { banks } });
    }
    if (path === "/api/memory-banks/default") {
      banks.forEach(b => { b.isDefault = b.id === data.bankId; });
      return route.fulfill({ json: { ok: true } });
    }
    if (path.endsWith("/visibility")) {
      banks[0].assistantVisible = data.assistantVisible;
      return route.fulfill({ json: { ok: true } });
    }
    if (path === "/api/memories") {
      if (method === "POST") {
        expect(data.bankId).toBe(banks[0].id);
        memory = { ...data, id: crypto.randomUUID(), pinned: false, assistantAccess: false, sharedConnectionIds: [], revision: crypto.randomUUID(),
          createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), expiresAt: new Date().toISOString() };
        return route.fulfill({ status: 201, json: { memory } });
      }
      return route.fulfill({ json: { memories: memory ? [memory] : [] } });
    }
    if (memory && path === "/api/memories/" + memory.id + "/pin") {
      expect(data.revision).toBe(memory.revision);
      memory = { ...memory, pinned: data.pinned, revision: crypto.randomUUID() };
      return route.fulfill({ json: { ok: true } });
    }
    if (memory && path === "/api/memories/" + memory.id) return route.fulfill({ json: { memory } });
    if (path === "/api/memory-board") return route.fulfill({ json: { memories: memory?.pinned ? [{ id: memory.id, title: memory.title }] : [] } });
    return route.fulfill({ status: 404, json: { error: "Missing fixture." } });
  });
  await page.goto("/memories/");
  await page.getByRole("tab", { name: "Banks", exact: true }).click();
  await page.getByRole("button", { name: "New bank" }).click();
  await page.getByLabel("Bank name", { exact: true }).fill("Garden plans");
  await page.getByRole("button", { name: "Create bank" }).click();
  await expect(page.getByRole("heading", { name: "Garden plans" })).toBeVisible();
  await page.getByRole("button", { name: "Use as default for new notes" }).click();
  await page.getByLabel("Show this bank’s name in ChatGPT").click();
  await expect(page.getByLabel("Show this bank’s name in ChatGPT")).toBeChecked();
  await page.getByRole("button", { name: "Add note here" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByLabel("Save in bank")).toHaveValue(banks[0].id);
  await dialog.getByLabel("Title", { exact: true }).fill("Plant list");
  await dialog.getByLabel("Memory", { exact: true }).fill("Save two rows for herbs.");
  await dialog.getByRole("button", { name: "Save private memory" }).click();
  await page.getByRole("button", { name: /Plant list/ }).click();
  await dialog.getByRole("button", { name: "Pin to board" }).click();
  await expect(dialog.getByRole("button", { name: "Unpin from board" })).toBeVisible();
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await page.getByRole("navigation", { name: "Account navigation" }).getByRole("link", { name: "Bulletin board" }).click();
  await page.getByRole("button", { name: "Plant list" }).click();
  await expect(dialog.getByText("Save two rows for herbs.")).toBeVisible();
  await dialog.getByRole("button", { name: "Unpin from board" }).click();
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await expect(page.getByText("Pin your first note", { exact: true })).toBeVisible();
});
