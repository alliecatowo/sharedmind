import { installOrigin } from "./fixtures/web-target";
import { expect, test } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { tmpdir } from "node:os";
import { join } from "node:path";

const id = "821a8b36-fd6a-41dd-bdbf-d33300100001";
const original =
  "Fictional source request that must never be copied into a link or prompt.";
const date = "2050-01-01T12:00:00Z";
const handoffPrompt = `Handle only the pending request ${id} with get_message, only if allowed by my current disclosure rules. Use propose_response for a free-text draft. Stop if already handled.`;

test("only the receiving owner can explicitly prepare and copy an ID-only ChatGPT handoff", async ({
  page,
  context,
}, info) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  let direction = "incoming",
    state = "queued",
    available = true,
    refused = false;
  const calls: { method: string; body: unknown }[] = [];
  const conversation = () => ({
    id,
    connectionId: "synthetic-connection",
    direction,
    state,
    requestFormat: "custom",
    topic: "food",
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
        id: "synthetic-request",
        kind: "request",
        senderUserId: "synthetic-peer",
        text: original,
        createdAt: date,
      },
    ],
  });
  await page.route("**/api/**", (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path.endsWith("/recovery")) {
      calls.push({ method: request.method(), body: request.postDataJSON() });
      if (request.method() === "POST" && refused)
        return route.fulfill({
          status: 409,
          json: {
            error: {
              message:
                "This request is no longer eligible. Refresh its status.",
            },
          },
        });
      return route.fulfill({
        json:
          request.method() === "GET"
            ? { available }
            : {
                recovery: {
                  prompt: handoffPrompt,
                  chatUrl: "https://chatgpt.com/",
                  expiresAt: date,
                },
              },
      });
    }
    const data: Record<string, unknown> = {
      "/api/auth/session": {
        user: { id: "synthetic-owner", username: "synthetic_owner" },
      },
      "/api/profile": {
        profile: {
          userId: "synthetic-owner",
          displayName: "Synthetic owner",
          handle: "synthetic_owner",
          agentId: "synthetic-owner-agent",
          retentionDays: 30,
        },
      },
      "/api/conversations": { conversations: [conversation()] },
      [`/api/conversations/${id}`]: {
        conversation: conversation(),
        localReply: null,
      },
    };
    return route.fulfill({
      json: data[path] ?? { attachments: [], memories: [], connections: [] },
    });
  });
  await page.goto("/conversations/");
  await expect(
    page.getByText(/Open an incoming queued exchange/),
  ).toBeVisible();
  await page.getByRole("link", { name: /Fictional peer/ }).click();
  await expect(page.getByText(original, { exact: true })).toBeVisible();
  const prepare = page.getByRole("button", {
    name: "Prepare ChatGPT handoff",
    exact: true,
  });
  await expect(prepare).toBeVisible();
  expect(calls.map((call) => call.method)).toEqual(["GET"]);
  await prepare.click();
  await page
    .getByRole("button", { name: "Copy request handoff prompt", exact: true })
    .click();
  const clipboard = await page.evaluate(() => navigator.clipboard.readText());
  expect(clipboard).toBe(handoffPrompt);
  expect(clipboard).not.toContain(original);
  await expect(
    page.getByRole("link", { name: "Open ChatGPT", exact: true }),
  ).toHaveAttribute("href", "https://chatgpt.com/");
  expect(calls).toEqual([
    { method: "GET", body: null },
    { method: "POST", body: {} },
  ]);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page.screenshot({
    path: join(
      tmpdir(),
      `sharedmind-request-recovery-${info.project.name}.png`,
    ),
    fullPage: true,
    animations: "disabled",
  });
  refused = true;
  await prepare.click();
  await expect(
    page.getByText("This request is no longer eligible. Refresh its status."),
  ).toBeVisible();
  await expect(
    page.getByRole("button", {
      name: "Copy request handoff prompt",
      exact: true,
    }),
  ).toHaveCount(0);
  direction = "outgoing";
  calls.length = 0;
  await page.reload();
  await expect(page.getByText(original, { exact: true })).toBeVisible();
  await expect(prepare).toHaveCount(0);
  expect(calls).toEqual([]);
  direction = "incoming";
  state = "responded";
  await page.reload();
  await expect(page.getByText(original, { exact: true })).toBeVisible();
  await expect(prepare).toHaveCount(0);
  expect(calls).toEqual([]);
  state = "queued";
  available = false;
  await page.reload();
  await expect(page.getByText(original, { exact: true })).toBeVisible();
  await expect(prepare).toHaveCount(0);
});

test("setup asks for one read-only catch-up check and leaves older requests to owner choice", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.route("**/api/**", (route) =>
    route.fulfill({
      json: route.request().url().endsWith("/auth/session")
        ? { user: { id: "synthetic-owner", username: "synthetic_owner" } }
        : route.request().url().endsWith("/profile")
          ? {
              profile: {
                displayName: "Synthetic owner",
                handle: "synthetic_owner",
              },
            }
          : { status: {} },
    }),
  );
  await page.goto("/setup/");
  await page
    .getByRole("button", { name: "Copy setup prompt", exact: true })
    .click();
  const prompt = await page.evaluate(() => navigator.clipboard.readText());
  expect(prompt).toContain("make one read-only list_inbox call");
  expect(prompt).toContain("explicitly choose whether to handle it");
  expect(prompt).toContain("Do not process these older requests");
  expect(prompt).toContain("Do not repeat this inbox check or poll");
  expect(prompt).toContain(
    installOrigin + "/conversation/?id=CONVERSATION_ID",
  );
});
