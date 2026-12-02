import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { join } from "node:path";
import { tmpdir } from "node:os";

const date = "2026-12-01T18:00:00Z";
const topics = [
  "The kind of weekend I like",
  "A small ritual for a busy morning",
  "How I like to learn something new",
  "What makes a good dinner",
  "A note about working together",
  "Places I return to",
  "A few things worth remembering",
];
async function seed(page: Page) {
  await page.route("**/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    const peers = ["Ada Rowan", "Leo Finch", "Mina Ellis", "Robin Park"].map(
      (name, index) => ({
        id: `editorial-${index}`,
        agentId: `agent-${index}`,
        displayName: name,
        handle: name.toLowerCase().replace(" ", "_"),
        state: index === 3 ? "revoked" : "active",
        revokedAt: index === 3 ? date : null,
        createdAt: date,
        policy: {
          food: "approval",
          hobbies: "approval",
          entertainment: "auto",
          other: "deny",
        },
      }),
    );
    const memories = topics.map((title, index) => ({
      id: `note-${index}`,
      title,
      revision: "fixture-revision",
      source:
        index % 2
          ? { kind: "import", label: "Weekend notes · conversations.json" }
          : { kind: "manual" },
      createdAt: date,
      updatedAt: date,
      expiresAt: "2026-12-31T18:00:00Z",
      sharedConnectionIds: index === 3 ? [peers[0].id] : [],
      assistantAccess: index === 1 || index === 4,
    }));
    const payload: Record<string, unknown> = {
      "/api/auth/session": {
        user: { id: "editorial-owner", username: "notebook_demo" },
      },
      "/api/profile": {
        profile: {
          userId: "editorial-owner",
          agentId: "editorial-agent",
          displayName: "Notebook demo",
          handle: "notebook_demo",
          retentionDays: 30,
        },
      },
      "/api/memories": { memories },
      "/api/connections": { connections: peers },
      "/api/invitations": {
        invitations: [
          {
            id: "invitation-a1b2c3",
            state: "pending",
            createdAt: date,
            expiresAt: "2026-12-04T18:00:00Z",
          },
          {
            id: "invitation-d4e5f6",
            state: "accepted",
            createdAt: date,
            expiresAt: "2026-12-03T18:00:00Z",
          },
        ],
      },
    };
    await route.fulfill(
      path in payload
        ? { json: payload[path] }
        : { status: 404, json: { error: "Synthetic fixture only." } },
    );
  });
}

for (const view of ["memories", "connections"] as const) {
  test(`editorial ${view} has useful seeded rows and accessible controls`, async ({
    page,
  }, info) => {
    await seed(page);
    await page.goto(`/${view}/`);
    const first = view === "memories" ? topics[0] : "Ada Rowan";
    await expect(page.getByText(first, { exact: true })).toBeVisible();
    await page.screenshot({
      path: join(
        tmpdir(),
        `sharedmind-editorial-${view}-${info.project.name}${process.env.EDITORIAL_BASELINE ? "-before" : ""}.png`,
      ),
      fullPage: true,
    });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    if (view === "memories") {
      await page
        .getByRole("textbox", {
          name: "Search saved memories by title or source",
        })
        .fill("dinner");
      await expect(
        page.getByRole("button", { name: new RegExp(topics[3]) }),
      ).toHaveCount(1);
      await page
        .getByRole("textbox", {
          name: "Search saved memories by title or source",
        })
        .clear();
    } else {
      await page
        .getByRole("button", { name: "Permissions", exact: true })
        .first()
        .click();
      await expect(page.getByRole("dialog")).toContainText(
        "Sharing with Ada Rowan",
      );
      expect(
        (await new AxeBuilder({ page }).include('[role="dialog"]').analyze())
          .violations,
      ).toEqual([]);
      await page
        .getByRole("dialog")
        .getByRole("button", { name: "Close", exact: true })
        .click();
    }
    await page.getByRole("button", { name: "Use dark theme" }).click();
    await expect(page.locator("html")).toHaveClass(/dark/);
    await page.screenshot({
      path: join(
        tmpdir(),
        `sharedmind-editorial-${view}-${info.project.name}-dark${process.env.EDITORIAL_BASELINE ? "-before" : ""}.png`,
      ),
      fullPage: true,
    });
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  });
}
