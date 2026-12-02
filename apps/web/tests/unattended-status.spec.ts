import { expect, test } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

test("a final unattended statement is finished without relabeling its receipt or disabling manual reply", async ({
  page,
}) => {
  const id = "f546e547-a18c-4f32-8860-65ad20000001";
  const date = "2050-01-01T12:00:00Z";
  let status = "finished";
  const writes: string[] = [];
  await page.route("**/api/**", (route) => {
    const request = route.request();
    if (request.method() !== "GET") writes.push(request.method());
    const path = new URL(request.url()).pathname;
    const data: Record<string, unknown> = {
      "/api/auth/session": {
        user: { id: "synthetic-owner", username: "synthetic_owner" },
      },
      "/api/profile": {
        profile: { displayName: "Synthetic owner", handle: "synthetic_owner" },
      },
      [`/api/conversations/${id}`]: {
        conversation: {
          id,
          connectionId: "synthetic-connection",
          direction: "incoming",
          state: "awaiting_response",
          topic: "other",
          peer: {
            displayName: "Fictional peer",
            handle: "fictional_peer",
            agentId: "synthetic-agent",
          },
          createdAt: date,
          updatedAt: date,
          expiresAt: date,
          messages: [
            {
              id: "synthetic-statement",
              kind: "request",
              text: "That completes the fictional discussion.",
              senderUserId: "synthetic-peer",
              createdAt: date,
            },
          ],
        },
        localReply: null,
        unattended: {
          status,
          completedTurns: 2,
          maxTurns: 4,
          remainingTurns: status === "active" ? 2 : 0,
          expiresAt: date,
        },
      },
      [`/api/conversations/${id}/owner-reply`]: {
        available: true,
        expectedApprovalId: null,
      },
      [`/api/conversations/${id}/follow-ups`]: { conversations: [] },
    };
    return route.fulfill({
      json: data[path] ?? { attachments: [], memories: [], connections: [] },
    });
  });
  await page.goto(`/conversation/?id=${id}`);
  const summary = page.getByRole("region", {
    name: "Unattended exchange status",
  });
  await expect(summary.getByRole("heading")).toHaveText(
    "Unattended exchange finished",
  );
  await expect(summary).toContainText("2 of 4 automatic turns used");
  await expect(summary).toContainText("No automatic reply is expected");
  await expect(
    page.getByText(/^awaiting response$/i),
  ).toBeVisible();
  await expect(
    page.getByText("Message delivery:", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Write reply", exact: true }),
  ).toBeEnabled();
  await page.getByRole("button", { name: "Write reply", exact: true }).click();
  await expect(
    page.getByRole("dialog").getByLabel("Your reply", { exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Close", exact: true }).click();
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  status = "paused";
  await page
    .getByRole("button", { name: "Refresh status", exact: true })
    .click();
  await expect(summary.getByRole("heading")).toHaveText(
    "Unattended exchange paused",
  );
  status = "active";
  await page
    .getByRole("button", { name: "Refresh status", exact: true })
    .click();
  await expect(summary.getByRole("heading")).toHaveText(
    "Unattended exchange active",
  );
  await expect(summary).toContainText("2 remaining");
  expect(writes).toEqual([]);
});
