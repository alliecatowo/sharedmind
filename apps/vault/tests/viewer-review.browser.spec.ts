import {
  test,
  expect,
  type Page,
} from "../../web/node_modules/@playwright/test";
import AxeBuilder from "../../web/node_modules/@axe-core/playwright";
import { spawn } from "node:child_process";
import { join, resolve } from "node:path";

async function fixture(page: Page, editing: boolean) {
  const root = resolve(__dirname, "..");
  const child = spawn(
    join(root, ".venv", "bin", "python"),
    ["tests/launch_review_viewer.py", ...(editing ? ["--review"] : [])],
    { cwd: root, env: { ...process.env, PYTHONPATH: root } },
  );
  const url = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error("Synthetic review viewer did not start.")),
      15000,
    );
    let output = "";
    child.stdout.on("data", (chunk) => {
      output += String(chunk);
      const match = output.match(/http:\/\/127\.0\.0\.1:\d+\/#[A-Za-z0-9_-]+/);
      if (match) {
        clearTimeout(timer);
        resolve(match[0]);
      }
    });
    child.on("exit", () => {
      clearTimeout(timer);
      reject(new Error("Synthetic review viewer exited early."));
    });
  });
  const origin = new URL(url).origin,
    outbound: string[] = [],
    errors: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).origin !== origin) outbound.push(request.url());
  });
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(url);
  await expect(page.getByRole("status")).toContainText("Local vault ready");
  await page
    .getByLabel("Account label", { exact: true })
    .selectOption("Review account");
  await expect(page.locator("#results")).toContainText(
    "Review source conversation",
  );
  return { child, origin, outbound, errors };
}

test("read-only viewer previews and pages large candidate and bank sets without enabling writes", async ({
  page,
}) => {
  const { child, origin, outbound, errors } = await fixture(page, false);
  try {
    await page
      .getByRole("button", { name: "Review and banks", exact: true })
      .click();
    await expect(page.locator("#candidates .result")).toHaveCount(30);
    await expect(page.locator("#review-mode-note")).toContainText(
      "Read-only session",
    );
    await expect(
      page.getByRole("button", { name: /Enable editing for/ }),
    ).not.toBeVisible();
    await page.locator("#candidates .result").first().click();
    await expect(
      page.getByLabel("Reviewed memory wording", { exact: true }),
    ).toBeDisabled();
    await expect(
      page.getByRole("button", { name: "Keep this wording", exact: true }),
    ).toBeDisabled();
    await page
      .getByRole("button", { name: "Next candidates", exact: true })
      .click();
    await expect(page.locator("#candidate-page-note")).toHaveText(
      "31–60 · pending",
    );
    await page
      .getByRole("button", { name: "Next candidates", exact: true })
      .click();
    await expect(page.locator("#candidate-page-note")).toHaveText(
      "61–65 · pending",
    );
    await expect(page.locator("#candidates .result")).toHaveCount(5);
    await page
      .getByRole("button", { name: "Previous candidates", exact: true })
      .focus();
    await page.keyboard.press("Enter");
    await expect(page.locator("#candidate-page-note")).toHaveText(
      "31–60 · pending",
    );
    await page
      .getByLabel("Inspect a named bank", { exact: true })
      .selectOption("Large bank");
    await expect(page.locator("#bank-items article")).toHaveCount(30);
    await page
      .getByRole("button", { name: "Next bank entries", exact: true })
      .click();
    await expect(page.locator("#bank-note")).toContainText("entries 31–60");
    await page
      .getByRole("button", { name: "Next bank entries", exact: true })
      .click();
    await expect(page.locator("#bank-items article")).toHaveCount(1);
    await expect(page.locator("#bank-note")).toContainText("entries 61–61");
    await expect(
      page.getByRole("button", { name: "Remove from this bank", exact: true }),
    ).toBeDisabled();
    for (const path of [
      "/api/review/confirm",
      "/api/review/compile",
      "/api/review/decide",
      "/api/banks/create",
      "/api/banks/add",
      "/api/banks/remove",
    ]) {
      const response = await page.request.post(origin + path, {
        headers: { Origin: origin, "X-SharedMind-Review": "forged" },
        data: {
          account: "Review account",
          confirmation: "Review account",
          version: 1,
          name: "Intrusion",
        },
      });
      expect(response.status()).toBe(405);
    }
    await page
      .getByLabel("Account label", { exact: true })
      .selectOption("Other account");
    await expect(page.locator("#candidates .result")).toHaveCount(1);
    await expect(page.locator("#candidates")).toContainText(
      "espresso in the other account",
    );
    await expect(page.locator("#candidate-detail")).not.toContainText(
      "green tea",
    );
    await expect(page.locator("#bank-items")).toBeEmpty();
    await expect(
      page.getByLabel("Inspect a named bank", { exact: true }),
    ).not.toContainText("Large bank");
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    expect(outbound).toEqual([]);
    expect(errors).toEqual([]);
  } finally {
    child.kill("SIGINT");
  }
});

test("opted-in review edits exact wording, manages explicit bank membership, and rejects account/CSRF bypasses", async ({
  page,
}, testInfo) => {
  if (testInfo.project.name === "desktop")
    await page.setViewportSize({ width: 1190, height: 840 });
  const { child, origin, outbound, errors } = await fixture(page, true);
  let token = "";
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/review/compile")
      token = request.headers()["x-sharedmind-review"] || token;
  });
  try {
    await page
      .getByRole("button", { name: /Review source conversation/ })
      .click();
    await page
      .getByRole("button", { name: "Review and banks", exact: true })
      .click();
    await expect(page.locator("#candidates .result")).toHaveCount(30);
    const wordingBox = await page
      .getByLabel("Reviewed memory wording", { exact: true })
      .boundingBox();
    await page.screenshot({ path: testInfo.outputPath("review-entry.png") });
    expect(wordingBox).not.toBeNull();
    expect(wordingBox!.y + 80).toBeLessThan(page.viewportSize()!.height);
    await expect(
      page.getByRole("button", {
        name: "Compile selected conversation",
        exact: true,
      }),
    ).toBeDisabled();
    const noGrant = await page.request.post(origin + "/api/review/compile", {
      headers: { Origin: origin },
      data: { account: "Review account", version: 1 },
    });
    expect(noGrant.status()).toBe(403);
    await page
      .getByRole("button", {
        name: "Enable editing for Review account",
        exact: true,
      })
      .click();
    await expect(page.getByRole("status")).toContainText(
      "Local review enabled for Review account",
    );
    await page
      .getByRole("button", {
        name: "Compile selected conversation",
        exact: true,
      })
      .click();
    await expect(page.getByRole("status")).toContainText(
      "Compiled 126 candidate previews",
    );
    expect(token).not.toBe("");
    await page.locator("#candidates .result").first().click();
    let releaseOld!: () => void, oldSeen!: () => void, oldDone!: () => void;
    const release = new Promise<void>((resolve) => {
      releaseOld = resolve;
    });
    const seen = new Promise<void>((resolve) => {
      oldSeen = resolve;
    });
    const done = new Promise<void>((resolve) => {
      oldDone = resolve;
    });
    let intercepted = false;
    await page.route("**/api/evidence?**", async (route) => {
      if (intercepted) {
        await route.continue();
        return;
      }
      intercepted = true;
      const response = await route.fetch();
      oldSeen();
      await release;
      await route.fulfill({ response });
      oldDone();
    });
    await page
      .getByText("Inspect exact source evidence", { exact: true })
      .click();
    await seen;
    await page
      .getByRole("button", { name: "Next preview", exact: true })
      .focus();
    await page.keyboard.press("Enter");
    await page
      .getByText("Inspect exact source evidence", { exact: true })
      .click();
    await expect(
      page.locator("#candidate-source-evidence .turn-text"),
    ).toContainText("For topic 62, I prefer green tea.");
    releaseOld();
    await done;
    await expect(
      page.locator("#candidate-source-evidence .turn-text"),
    ).toContainText("For topic 62, I prefer green tea.");
    await page.unroute("**/api/evidence?**");
    await page
      .getByRole("button", { name: "Previous preview", exact: true })
      .click();
    await page
      .getByText("Inspect exact source evidence", { exact: true })
      .click();
    await expect(
      page.locator("#candidate-source-evidence .turn-text"),
    ).toContainText("For topic 61, I prefer green tea.");
    await expect(
      page
        .locator("#candidate-source-evidence")
        .getByLabel("Stable local source reference"),
    ).toHaveValue(/\/turn-61$/);
    await page
      .getByLabel("Reviewed memory title", { exact: true })
      .fill("Uncommitted draft");
    await page
      .getByRole("button", { name: "Next preview", exact: true })
      .click();
    await page
      .getByRole("button", { name: "Previous preview", exact: true })
      .click();
    await expect(
      page.getByLabel("Reviewed memory title", { exact: true }),
    ).toHaveValue("Uncommitted draft");
    await page
      .getByLabel("Reviewed memory title", { exact: true })
      .fill("Reviewed tea");
    await page
      .getByLabel("Reviewed memory wording", { exact: true })
      .fill(
        "I prefer green tea when relaxing.\n<script>window.__reviewExecuted=true</script>",
      );
    await page
      .getByRole("button", { name: "Keep this wording", exact: true })
      .focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("status")).toContainText("Candidate kept");
    await expect(
      page.getByRole("button", {
        name: "Add kept wording to bank",
        exact: true,
      }),
    ).toBeDisabled();
    await page
      .getByLabel("Choose a bank for this candidate", { exact: true })
      .selectOption("Everyday");
    await page
      .getByRole("button", { name: "Add kept wording to bank", exact: true })
      .click();
    await expect(page.getByRole("status")).toContainText("added to Everyday");
    await page
      .getByLabel("Inspect a named bank", { exact: true })
      .selectOption("Everyday");
    await expect(page.locator("#bank-items article")).toHaveCount(1);
    await expect(page.locator("#bank-items")).toContainText(
      "<script>window.__reviewExecuted=true</script>",
    );
    expect(
      await page.evaluate(() =>
        Boolean(
          (window as unknown as Record<string, unknown>).__reviewExecuted,
        ),
      ),
    ).toBe(false);
    await page
      .getByLabel("Reviewed memory wording", { exact: true })
      .fill("I prefer peppermint tea at night.");
    await expect(
      page.getByRole("button", {
        name: "Add kept wording to bank",
        exact: true,
      }),
    ).toBeDisabled();
    await page
      .getByRole("button", { name: "Save reviewed wording", exact: true })
      .click();
    await expect(page.locator("#bank-items article")).toHaveCount(0);
    await page
      .getByLabel("Choose a bank for this candidate", { exact: true })
      .selectOption("Everyday");
    await page
      .getByRole("button", { name: "Add kept wording to bank", exact: true })
      .click();
    await expect(page.locator("#bank-items")).toContainText(
      "I prefer peppermint tea at night.",
    );
    await page
      .getByRole("button", { name: "Remove from this bank", exact: true })
      .click();
    await expect(page.locator("#bank-items article")).toHaveCount(0);
    await page
      .getByRole("button", { name: "Dismiss candidate", exact: true })
      .click();
    await expect(page.getByRole("status")).toContainText("Candidate dismissed");
    await expect(
      page.getByLabel("Reviewed memory wording", { exact: true }),
    ).toBeDisabled();
    await page
      .getByRole("button", { name: "Reopen review", exact: true })
      .click();
    await expect(page.getByRole("status")).toContainText("reopened for review");
    await page
      .getByLabel("Create an empty bank", { exact: true })
      .fill("Travel notes");
    await page
      .getByRole("button", { name: "Create bank", exact: true })
      .click();
    await expect(page.getByRole("status")).toContainText(
      "Created empty bank Travel notes",
    );
    await expect(page.locator("#bank-items article")).toHaveCount(0);
    await page
      .getByLabel("Reviewed memory title", { exact: true })
      .fill("Travel tea");
    await page
      .getByLabel("Reviewed memory wording", { exact: true })
      .fill("I prefer tea while travelling.");
    await page
      .getByRole("button", { name: "Keep this wording", exact: true })
      .click();
    await expect(page.getByRole("status")).toContainText("Candidate kept");
    await page
      .getByLabel("Choose a bank for this candidate", { exact: true })
      .selectOption("Travel notes");
    await page
      .getByRole("button", { name: "Add kept wording to bank", exact: true })
      .click();
    await expect(page.locator("#bank-items article")).toHaveCount(1);
    const headers = { Origin: origin, "X-SharedMind-Review": token };
    const other = await (
      await page.request.get(origin + "/api/candidates?account=Other%20account")
    ).json();
    const otherCandidate = other.candidates[0];
    const otherConversation = await (
      await page.request.get(
        origin + "/api/conversations?account=Other%20account",
      )
    ).json();
    const cases: [
      string,
      Record<string, unknown>,
      Record<string, string>,
      number,
    ][] = [
      [
        "/api/review/decide",
        {
          account: "Other account",
          candidate: otherCandidate.id,
          decision: "dismissed",
        },
        headers,
        403,
      ],
      [
        "/api/review/decide",
        {
          account: "Review account",
          candidate: otherCandidate.id,
          decision: "dismissed",
        },
        headers,
        400,
      ],
      [
        "/api/review/compile",
        {
          account: "Review account",
          version: otherConversation.conversations[0].version,
        },
        headers,
        400,
      ],
      [
        "/api/banks/add",
        {
          account: "Review account",
          name: "Travel notes",
          candidate: otherCandidate.id,
        },
        headers,
        400,
      ],
      [
        "/api/banks/create",
        { account: "Review account", name: "Wrong origin" },
        { ...headers, Origin: "https://evil.example" },
        403,
      ],
      [
        "/api/banks/create",
        { account: "Review account", name: "Missing token" },
        { Origin: origin },
        403,
      ],
      [
        "/api/banks/create",
        { account: "Review account", name: "No session" },
        { ...headers, Cookie: "" },
        401,
      ],
    ];
    for (const [path, data, requestHeaders, code] of cases) {
      const response = await page.request.post(origin + path, {
        headers: requestHeaders,
        data,
      });
      expect(response.status()).toBe(code);
      expect(await response.text()).not.toContain("espresso");
    }
    const badEvidence = await page.request.get(
      origin +
        "/api/evidence?" +
        new URLSearchParams({
          account: "Review account",
          ref: otherCandidate.source.ref,
        }),
    );
    expect(badEvidence.status()).toBe(400);
    expect(await badEvidence.text()).not.toContain("espresso");
    const otherAfter = await (
      await page.request.get(origin + "/api/candidates?account=Other%20account")
    ).json();
    expect(otherAfter.candidates).toHaveLength(1);
    expect(otherAfter.candidates[0].review).toBe("pending");
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    await page.screenshot({
      path: testInfo.outputPath("review-light.png"),
      fullPage: true,
    });
    await page
      .getByRole("button", { name: "Change theme", exact: true })
      .click();
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    await page.screenshot({
      path: testInfo.outputPath("review-dark.png"),
      fullPage: true,
    });
    await page
      .getByRole("button", { name: "Lock local review", exact: true })
      .click();
    await expect(page.getByRole("status")).toContainText("Local review locked");
    await expect(
      page.getByRole("button", { name: "Save reviewed wording", exact: true }),
    ).toBeDisabled();
    const replay = await page.request.post(origin + "/api/banks/create", {
      headers,
      data: { account: "Review account", name: "Replay" },
    });
    expect(replay.status()).toBe(403);
    await page
      .getByLabel("Account label", { exact: true })
      .selectOption("Other account");
    await expect(page.locator("#candidates .result")).toHaveCount(1);
    await expect(
      page.getByRole("button", {
        name: "Enable editing for Other account",
        exact: true,
      }),
    ).toBeVisible();
    await expect(page.locator("#candidate-detail")).not.toContainText(
      "Travel tea",
    );
    expect(outbound).toEqual([]);
    expect(errors).toEqual([]);
  } finally {
    child.kill("SIGINT");
  }
});
