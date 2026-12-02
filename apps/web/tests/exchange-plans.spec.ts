import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { formatReviewedTime, localPlanTimes, type PlanTime } from "../lib/plan-time";

test.use({ timezoneId: "America/New_York" });

test("wall times distinguish clock gaps and both occurrences, including a half-hour shift", () => {
  expect(localPlanTimes("2027-03-14T02:30", "America/New_York")).toEqual([]);
  expect(localPlanTimes("2027-04-31T12:00", "America/New_York")).toEqual([]);
  expect(localPlanTimes("2027-11-07T01:30", "America/New_York").map(choice => choice.startsAt)).toEqual([
    "2027-11-07T05:30:00.000Z", "2027-11-07T06:30:00.000Z",
  ]);
  expect(localPlanTimes("2027-04-04T01:45", "Australia/Lord_Howe").map(choice => choice.startsAt)).toEqual([
    "2027-04-03T14:45:00.000Z", "2027-04-03T15:15:00.000Z",
  ]);
  expect(localPlanTimes("2027-12-20T15:20", "UTC")).toEqual([{
    startsAt: "2027-12-20T15:20:00.000Z", timeZone: "UTC", localDateTime: "2027-12-20T15:20", utcOffsetSeconds: 0,
  }]);
  const exact = localPlanTimes("2027-11-07T01:30", "America/New_York")[1]!;
  expect(formatReviewedTime(exact)).toContain("1:30 AM UTC−05:00");
  expect(formatReviewedTime({ ...exact, timeZone: "Retired/Example_Zone" })).toBe(formatReviewedTime(exact));
});

type Content = { title: string; wording: string; timing: PlanTime | null };
type PlanFixture = Content & { revision: string; state: string; owner: string; last: string };

test("both owners review the same plan and may confirm, decline, and withdraw", async ({ page, browser }, info) => {
  const now = "2026-12-01T16:00:00.000Z";
  const expiry = "2027-01-01T16:00:00.000Z";
  const plans = new Map<string, PlanFixture>();
  const changes: Array<{ user: string; id: string; path: string; input: unknown }> = [];
  const project = info.project.use;
  const peerContext = await browser.newContext({
    viewport: project.viewport,
    hasTouch: project.hasTouch,
    isMobile: project.isMobile,
    userAgent: project.userAgent,
    deviceScaleFactor: project.deviceScaleFactor,
    timezoneId: "Europe/London",
  });
  const peer = await peerContext.newPage();

  async function mockSite(tab: Page, user: "Alice" | "Bob") {
    const other = user === "Alice" ? "Bob" : "Alice";
    await tab.route("**/api/**", async route => {
      const path = new URL(route.request().url()).pathname;
      const parts = path.match(/^\/api\/conversations\/([^/]+)(.*)$/);
      if (parts) {
        const id = parts[1]!;
        const suffix = parts[2];
        if (!suffix) {
          return route.fulfill({ json: { conversation: {
            id, connectionId: "fixture-link", state: id === "open" ? "awaiting_response" : "responded", direction: user === "Alice" ? "outgoing" : "incoming",
            topic: "hobbies", peer: { agentId: other, handle: other.toLowerCase(), displayName: other },
            createdAt: now, updatedAt: now, expiresAt: expiry,
            messages: [
              { id: "request", kind: "request", text: "Do you like walking?", createdAt: now, senderUserId: "Alice" },
              { id: "response", kind: "response", text: "I like walking.", createdAt: now, senderUserId: "Bob" },
            ],
          } } });
        }
        if (suffix === "/memory-attachments") return route.fulfill({ json: { attachments: [] } });
        if (suffix === "/plan" || suffix === "/plan/action") {
          let stored = plans.get(id);
          if (route.request().method() === "POST") {
            const input = route.request().postDataJSON();
            changes.push({ user, id, path: suffix, input });
            if (suffix === "/plan") {
              stored = { ...input, revision: id + "-revision", state: "proposed", owner: user, last: user };
              plans.set(id, stored!);
            } else if (stored) {
              const states: Record<string, string> = { confirm: "confirmed", decline: "declined", withdraw: "withdrawn" };
              stored.state = states[input.action]!;
              stored.last = user;
            }
          }
          return route.fulfill({ json: {
            plan: stored ? { ...stored, mine: stored.owner === user, lastActionByMe: stored.last === user, stateAt: now } : null,
            expiresAt: expiry,
          } });
        }
      }
      const profile = { userId: user, agentId: user, handle: user.toLowerCase(), displayName: user, retentionDays: 30 };
      if (path === "/api/auth/session") return route.fulfill({ json: { user: { id: user, username: user.toLowerCase() } } });
      if (path === "/api/profile") return route.fulfill({ json: { profile } });
      return route.fulfill({ status: 404, json: { error: "No fictional record." } });
    });
  }

  try {
    await mockSite(page, "Alice");
    await mockSite(peer, "Bob");
    const card = page.getByRole("region", { name: "Plan for this exchange" });
    const received = peer.getByRole("region", { name: "Plan for this exchange" });
    const link = (id: string) => "/conversation/?id=" + id;

    await page.goto(link("open"));
    await expect(page.getByRole("heading", { name: "Exchange with Bob" })).toBeVisible();
    await expect(card).toHaveCount(0);

    await page.goto(link("dated"));
    await card.getByRole("button", { name: "Propose a plan" }).click();
    await card.getByLabel("Plan title").fill("Meet at the trailhead");
    await card.getByLabel("Plan wording").fill("Bring a notebook.\nUse the northeast entrance.");
    await card.getByLabel("Date and time (optional)").fill("2027-03-14T02:30");
    await card.getByRole("button", { name: "Review plan", exact: true }).click();
    await expect(card.getByText(/That local time is unavailable/)).toBeVisible();
    expect(changes).toEqual([]);

    await card.getByLabel("Date and time (optional)").fill("2027-11-07T01:30");
    await card.getByRole("button", { name: "Review plan", exact: true }).click();
    await expect(card.getByRole("heading", { name: "Review before sharing with Bob" })).toBeFocused();
    await expect(card.getByRole("heading", { name: "Meet at the trailhead" })).toBeVisible();
    await expect(card.getByText(/Bring a notebook/)).toBeVisible();
    const share = card.getByRole("button", { name: "Share reviewed plan" });
    await expect(share).toBeDisabled();
    await card.getByRole("radio", { name: /1:30 AM EST/ }).check();
    const instant = "2027-11-07T06:30:00.000Z";
    await expect(card.locator("time[datetime='" + instant + "']")).toBeVisible();
    await expect(card.getByText(/6:30 AM UTC/).last()).toBeVisible();
    expect(changes).toEqual([]);
    await peer.goto(link("dated"));
    await expect(received.getByRole("button", { name: "Propose a plan" })).toBeVisible();
    await expect(received.getByText("Meet at the trailhead")).toHaveCount(0);

    await share.click();
    await expect(card.getByText("Waiting for Bob to confirm")).toBeVisible();
    expect(changes[0]).toEqual({ user: "Alice", id: "dated", path: "/plan", input: {
      title: "Meet at the trailhead", wording: "Bring a notebook.\nUse the northeast entrance.",
      timing: { startsAt: instant, timeZone: "America/New_York", localDateTime: "2027-11-07T01:30", utcOffsetSeconds: -18_000 }, idempotencyKey: expect.any(String),
    } });
    await expect(card.getByRole("button", { name: "Confirm exact plan" })).toHaveCount(0);
    await peer.getByRole("button", { name: "Refresh status" }).click();
    await expect(received.locator("time[datetime='" + instant + "']")).toBeVisible();
    await expect(received.getByText(/1:30 AM UTC−05:00/)).toBeVisible();
    await received.getByRole("button", { name: "Confirm exact plan" }).click();
    await expect(received.getByText("Confirmed by you")).toBeVisible();
    expect(changes[1]).toEqual({ user: "Bob", id: "dated", path: "/plan/action", input: { action: "confirm", revision: "dated-revision" } });
    await page.getByRole("button", { name: "Refresh status" }).click();
    await expect(card.getByText("Confirmed by Bob")).toBeVisible();
    await card.getByRole("button", { name: "Withdraw plan" }).click();
    await expect(card.getByText("Withdrawn by you")).toBeVisible();
    await expect(card.getByRole("button", { name: "Withdraw plan" })).toHaveCount(0);
    await peer.getByRole("button", { name: "Refresh status" }).click();
    await expect(received.getByText("Withdrawn by Alice")).toBeVisible();

    await peer.goto(link("undated"));
    await received.getByRole("button", { name: "Propose a plan" }).click();
    await received.getByLabel("Plan title").fill("Bring watercolor paper");
    await received.getByLabel("Plan wording").fill("One pack is enough.");
    await received.getByRole("button", { name: "Review plan", exact: true }).click();
    await expect(received.getByText("No time set.")).toBeVisible();
    await received.getByRole("button", { name: "Share reviewed plan" }).click();
    await expect(received.getByText("Waiting for Alice to confirm")).toBeVisible();
    await page.goto(link("undated"));
    await card.getByRole("button", { name: "Decline plan" }).click();
    await expect(card.getByText("Declined by you")).toBeVisible();
    await expect(card.getByRole("button", { name: "Confirm exact plan" })).toHaveCount(0);
    expect(await card.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
    expect((await new AxeBuilder({ page }).include('[aria-label="Plan for this exchange"]').analyze()).violations).toEqual([]);
  } finally {
    await peerContext.close();
  }
});
