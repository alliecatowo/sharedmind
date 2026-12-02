import { expect, test } from "@playwright/test";

test("renders only the valid local Vault action for an incoming exchange", async ({ page }) => {
  const id = "fictional-recipient-exchange";
  const now = "2026-12-01T18:00:00.000Z";
  const profile = { userId: "fictional-owner", agentId: "fixture-agent", handle: "owner", displayName: "Owner", retentionDays: 30 };
  let state = "awaiting_response";
  let localReply: "start" | "manage" | null = "start";
  await page.route("**/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    const files = {
      "/api/auth/session": { user: { id: profile.userId, username: profile.handle } },
      "/api/profile": { profile },
      ["/api/conversations/" + id]: {
        localReply,
        conversation: {
          id, state, connectionId: "fictional-connection", direction: "incoming", topic: "hobbies",
          createdAt: now, updatedAt: now, expiresAt: "2026-12-02T18:00:00.000Z",
          peer: { agentId: "fictional-sender", displayName: "Fictional Sender", handle: "sender" },
          messages: [{ id: "fictional-request", kind: "request", senderUserId: "fictional-peer", createdAt: now, text: "Which paper should we use?" }],
        },
      },
      ["/api/conversations/" + id + "/memory-attachments"]: { attachments: [] },
    };
    return route.fulfill(path in files ? { json: files[path as keyof typeof files] } : { status: 404, json: { error: "No fixture for this route." } });
  });

  const open = () => page.goto("/conversation/?id=" + id);
  const reply = page.getByRole("link", { name: "Reply from a Vault on this computer" });
  const manage = page.getByRole("link", { name: "Manage local Vault draft" });
  const approvals = page.getByRole("link", { name: "Review proposed response" });
  const setupPath = "/local-reply?exchange=" + id;

  await open();
  await expect(reply).toHaveAttribute("href", setupPath);
  await expect(manage).toHaveCount(0);

  state = "awaiting_approval";
  localReply = null;
  await open();
  await expect(approvals).toBeVisible();
  await expect(reply).toHaveCount(0);
  await expect(manage).toHaveCount(0);

  localReply = "manage";
  await open();
  await expect(manage).toHaveAttribute("href", setupPath);
  await expect(reply).toHaveCount(0);
});
