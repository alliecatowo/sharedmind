import { test, expect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { join } from "node:path";
import { tmpdir } from "node:os";

test("reviewer can play a captioned walkthrough with honest host provenance and no sign-in", async ({
  page,
  isMobile,
}, info) => {
  if (isMobile) await page.setViewportSize({ width: 320, height: 667 });
  const external: string[] = [],
    writes: string[] = [],
    errors: string[] = [];
  page.on("request", (request) => {
    if (
      new URL(request.url()).origin !==
      new URL(page.url() === "about:blank" ? request.url() : page.url()).origin
    )
      external.push(request.url());
    if (["POST", "PUT", "PATCH", "DELETE"].includes(request.method()))
      writes.push(request.url());
  });
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/review/walkthrough/");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    "The project workspace",
  );
  const nativeProject = page.getByRole("region", { name: "The update arrived in an idle chat." });
  await expect(nativeProject).toContainText("Native ChatGPT Work · Staging");
  await expect(nativeProject).toContainText("one signed callback acknowledgment");
  await expect(nativeProject).toContainText("Without another prompt");
  await expect(nativeProject.getByRole("link", { name: "Read the verification record" })).toHaveAttribute(
    "href", "https://github.com/alliecatowo/sharedmind/blob/main/docs/VERIFICATION.md#following-a-project-in-release-09",
  );
  const project = page.getByRole("region", { name: "Project workspace walkthrough" });
  await expect(project).toContainText("sandboxed Chromium test host");
  await expect(project.getByRole("img")).toHaveCount(3);
  await expect(page.getByRole("link", { name: "Try the public field guide" })).toHaveAttribute("href", "/sample-project/");
  for (const image of await project.getByRole("img").all()) {
    await image.scrollIntoViewIfNeeded();
    await expect.poll(() => image.evaluate(el => (el as HTMLImageElement).naturalWidth)).toBe(1016);
  }
  await expect(page.locator("#recording-context")).toContainText(
    "scripted MCP client",
  );
  await expect(page.locator("#recording-context")).toContainText(
    "release tester",
  );
  await expect(
    page.getByRole("heading", { name: "An actual ChatGPT review card." }),
  ).toBeVisible();
  await expect(
    page.getByText(/The release tester chose “Keep private” for this example/),
  ).toBeVisible();
  const video = page.locator("#walkthrough-video");
  await expect(video).toHaveAttribute("controls", "");
  await expect(video).not.toHaveAttribute("autoplay");
  await expect(video.locator("track")).toHaveAttribute("kind", "captions");
  await expect(video.locator("track")).toHaveAttribute("srclang", "en");
  await expect
    .poll(() =>
      video.evaluate(
        (element: HTMLVideoElement) =>
          Number.isFinite(element.duration) && element.duration > 100,
      ),
    )
    .toBe(true);
  expect(
    await video.evaluate((element: HTMLVideoElement) => element.paused),
  ).toBe(true);
  await video.evaluate(async (element: HTMLVideoElement) => {
    await element.play();
  });
  await expect
    .poll(() =>
      video.evaluate((element: HTMLVideoElement) => element.currentTime),
    )
    .toBeGreaterThan(0);
  await video.evaluate((element: HTMLVideoElement) => {
    element.pause();
    element.currentTime = 100;
  });
  await expect
    .poll(() =>
      video.evaluate((element: HTMLVideoElement) => element.readyState),
    )
    .toBeGreaterThanOrEqual(2);
  await page
    .getByRole("link", { name: "Read transcript", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "Transcript", exact: true }),
  ).toBeInViewport();
  await expect(
    page.getByRole("heading", {
      name: "16. Native ChatGPT: exact-wording review",
    }),
  ).toBeVisible();
  await video.evaluate(async (element: HTMLVideoElement) => {
    element.src = "/review/media/sharedmind-messaging.webm";
    element.load();
    await element.play();
  });
  await expect
    .poll(() =>
      video.evaluate((element: HTMLVideoElement) => element.currentTime),
    )
    .toBeGreaterThan(0);
  await video.evaluate((element: HTMLVideoElement) => element.pause());
  const response = await page.request.get(
    "/review/media/sharedmind-messaging-receipts.json",
  );
  expect(response.ok()).toBe(true);
  const receipt = await response.json();
  expect(receipt.checks.outgoingMcpReceipt).toEqual({
    tool: "send_message",
    state: "pending",
  });
  expect(receipt.checks.privateIncomingDraft.receipt.state).toBe(
    "awaiting_approval",
  );
  expect(
    receipt.checks.privateIncomingDraft.senderSawMessagesBeforeApproval,
  ).toBe(1);
  expect(receipt.checks.releasedReply.state).toBe("responded");
  expect(receipt.checks.oneSidedOptIn.active).toBe(false);
  expect(receipt.checks.boundedTurns.retryReturnedSameReceipt).toBe(true);
  expect(receipt.checks.finishedRunRejection).toBe("channel_inactive");
  expect(receipt.checks.paused).toEqual({ enabled: false, active: false });
  expect(receipt.persistedChecks.remoteCallbacksExecuted).toBe(false);
  expect(receipt.renderedMediaChecks.verifiedBrowserChapterHolds).toBe(14);
  expect(
    receipt.renderedMediaChecks.maximumMeanGrayscaleError,
  ).toBeLessThanOrEqual(1);
  expect(receipt.persistedChecks.unattendedSteps).toEqual([
    { sequence: 0, finished: false },
    { sequence: 1, finished: false },
    { sequence: 2, finished: true },
  ]);
  expect(JSON.stringify(receipt)).not.toMatch(
    /[a-f0-9]{8}-[a-f0-9]{4}-|Bearer |__Host-sharedmind|127\.0\.0\.1|oauth_token|token_hash/i,
  );
  const captions = await page.request.get(
    "/review/media/sharedmind-messaging.vtt",
  );
  expect(captions.ok()).toBe(true);
  expect(await captions.text()).toContain("WEBVTT");
  expect(await captions.text()).toContain("not a reconstruction");
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  await page.evaluate(() => scrollTo(0, 0));
  await page.screenshot({
    path: join(
      tmpdir(),
      `sharedmind-reviewer-${info.project.name}-viewport.png`,
    ),
  });
  await page.screenshot({
    path: join(tmpdir(), `sharedmind-reviewer-${info.project.name}.png`),
    fullPage: true,
  });
  await page.getByRole("button", { name: "Use dark theme" }).click();
  await expect(page.locator("html")).toHaveClass(/dark/);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  await page.screenshot({
    path: join(tmpdir(), `sharedmind-reviewer-${info.project.name}-dark.png`),
    fullPage: true,
  });
  expect(external).toEqual([]);
  expect(writes).toEqual([]);
  expect(errors).toEqual([]);
});

test("the project handoff film plays its captured revision and exposes its captions and transcript", async ({ page }) => {
  await page.goto("/review/walkthrough/#project-handoff");
  const section = page.getByRole("region", { name: "Where do the proofs go?" });
  const video = section.locator("video");
  await expect(section).toContainText("separate Codex sessions");
  await expect(video).toHaveAttribute("controls", "");
  await expect(video).not.toHaveAttribute("autoplay");
  await expect(video.locator("track")).toHaveAttribute("kind", "captions");
  await expect.poll(() => video.evaluate((el: HTMLVideoElement) => el.duration)).toBeCloseTo(48, 1);
  const size = await video.evaluate((el: HTMLVideoElement) => [el.videoWidth, el.videoHeight]);
  expect(size).toEqual([1280, 720]);
  await video.evaluate(async (el: HTMLVideoElement) => {
    el.textTracks[0].mode = "showing";
    el.playbackRate = 12;
    await el.play();
  });
  // Stream through the edit. The local static server also supports clients without range requests.
  await page.waitForFunction(() => (document.querySelector("#project-handoff-video") as HTMLVideoElement).currentTime >= 31,
    undefined, { timeout: 15000 });
  await video.evaluate((el: HTMLVideoElement) => el.pause());
  await expect.poll(() => video.evaluate((el: HTMLVideoElement) =>
    Array.from(el.textTracks[0].activeCues ?? []).map(cue => (cue as VTTCue).text).join(" ")
  )).toContain("Cedar Lane");
  await section.getByText("Read the project film transcript").click();
  await expect(section.getByText(/Maya revokes the key/)).toBeVisible();
  await expect(section.getByRole("link", { name: "Download the film" })).toHaveAttribute("href", "/review/media/project-handoff.mp4");
});

test("public legal contact points to live intake without provisional launch claims", async ({
  page,
}) => {
  for (const route of ["privacy", "terms"]) {
    await page.goto(`/${route}/`);
    await expect(page.locator("main")).toContainText(
      "invitation-based early access",
    );
    await expect(page.locator("main")).not.toContainText("finalized before");
    await expect(page.locator("main")).not.toContainText("final legal review");
    await expect(
      page.getByRole("link", { name: "Support page contact form" }),
    ).toHaveAttribute("href", "/support/");
  }
  await page.getByRole("link", { name: "Support page contact form" }).click();
  await expect(
    page.getByRole("textbox", { name: "How can we help?" }),
  ).toBeVisible();
});
