import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

test("previews outgoing grants from an accepted connection and revokes only the selected share", async ({ page }) => {
  const connectionId = "fixture-link";
  const conversationId = "fixture-exchange";
  const path = "/api/connections/" + connectionId + "/outgoing-memories";
  const checkedAt = "2026-12-01T18:00:00.000Z";
  const expiresAt = "2026-12-02T20:00:00.000Z";
  const attachPath = "/api/conversations/" + conversationId + "/memory-attachments/attachment";
  const first = { id: "note-a", title: "Kite design", text: "I prefer the green kite.", conversationId: null, expiresAt };
  const second = { ...first, id: "note-b", title: "Park preference", text: "Meet by the fountain." };
  const attachment = { ...first, id: "attachment", title: "Exchange-only route", text: "Use the east path.", conversationId };
  const fixtureProfile = { userId: "fixture-owner", agentId: "fixture-agent", handle: "owner", displayName: "Owner", retentionDays: 30 };
  const changes: string[] = [];
  const reads: string[] = [];
  let shareActive = true;
  let attachmentActive = true;
  const titles = ({ id, title, conversationId, expiresAt }: typeof first | typeof attachment) => ({ id, title, conversationId, expiresAt });

  await page.route("**/api/**", async (route) => {
    const url = new URL(route.request().url());
    const pathname = url.pathname;
    const verb = route.request().method();
    if (verb === "DELETE") {
      changes.push(pathname);
      if (pathname === path + "/connection/" + first.id) shareActive = false;
      else if (pathname === attachPath) attachmentActive = false;
      else return route.fulfill({ status: 404, json: { error: "Fixture not found." } });
      return route.fulfill({ json: { ok: true } });
    }
    const list = (disclosures: unknown[], next: string | null = null) =>
      route.fulfill({ json: { disclosures, next, checkedAt } });
    if (pathname === path + "/connection") {
      return url.searchParams.has("after") ? list([titles(second)]) : list(shareActive ? [titles(first)] : [], first.id);
    }
    if (pathname === path + "/exchange") return list(attachmentActive ? [titles(attachment)] : []);
    if (pathname === path + "/connection/" + first.id || pathname === path + "/exchange/" + attachment.id) {
      reads.push(pathname);
      const disclosure = pathname.endsWith(first.id) ? first : attachment;
      return route.fulfill({ json: { disclosure, checkedAt } });
    }
    const json: Record<string, unknown> = {
      "/api/auth/session": { user: { id: fixtureProfile.userId, username: fixtureProfile.handle } },
      "/api/profile": { profile: fixtureProfile },
      "/api/invitations": { invitations: [] },
      "/api/connections": { connections: [
        { id: connectionId, agentId: "peer-agent", handle: "peer", displayName: "Synthetic Peer", state: "active", createdAt: checkedAt, revokedAt: null, policy: {} },
        { id: "past-link", agentId: "past-peer", handle: "past", displayName: "Revoked Peer", state: "revoked", createdAt: checkedAt, revokedAt: checkedAt, policy: {} },
      ] },
    };
    return route.fulfill(pathname in json ? { json: json[pathname] } : { status: 404, json: { error: "Fixture not found." } });
  });

  await page.goto("/connections/");
  const trigger = page.getByRole("button", { name: "Preview shares" });
  await expect(trigger).toHaveCount(1);
  await trigger.click();
  const dialog = page.getByRole("dialog", { name: "What Synthetic Peer can read" });
  await expect(dialog.getByText(first.title)).toBeVisible();
  await expect(dialog.getByText(/Expires in 1 day/)).toBeVisible();
  await expect(dialog.getByText(first.text)).toHaveCount(0);
  expect(reads).toEqual([]);
  await dialog.getByRole("button", { name: "Next page" }).click();
  await expect(dialog.getByText(second.title)).toBeVisible();
  await dialog.getByRole("button", { name: "Previous page" }).click();
  await dialog.getByRole("button", { name: "Open wording for " + first.title }).click();
  await expect(dialog.getByText(first.text)).toBeVisible();
  await dialog.getByRole("button", { name: "Revoke this connection share" }).click();
  await expect(dialog.getByText("Access revoked for this share.")).toBeVisible();
  await expect(dialog.getByText(first.title)).toHaveCount(0);

  await dialog.getByRole("button", { name: "Exchange attachments" }).click();
  await expect(dialog.getByText(attachment.title)).toBeVisible();
  await expect(dialog.getByText("Only this exchange")).toBeVisible();
  await expect(dialog.getByRole("link", { name: "View exchange" })).toHaveAttribute("href", "/conversation/?id=" + conversationId);
  await expect(dialog.locator("time")).toHaveAttribute("datetime", expiresAt);
  await expect(dialog.getByText(attachment.text)).toHaveCount(0);
  expect(reads).toEqual([path + "/connection/" + first.id]);
  await dialog.getByRole("button", { name: "Open wording for " + attachment.title }).click();
  await expect(dialog.getByText(attachment.text)).toBeVisible();
  expect((await new AxeBuilder({ page }).include('[role="dialog"]').analyze()).violations).toEqual([]);
  expect(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  await dialog.getByRole("button", { name: "Revoke this attachment" }).click();
  await expect(dialog.getByText("There are no active shares on this page.")).toBeVisible();
  expect(changes).toEqual([path + "/connection/" + first.id, attachPath]);
});
