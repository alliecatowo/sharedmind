import {
  test,
  expect,
  type Page,
} from "../../web/node_modules/@playwright/test";
import AxeBuilder from "../../web/node_modules/@axe-core/playwright";
import { readFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { join, resolve } from "node:path";

async function launch(page: Page, editing: boolean, reconciliation = false, showAppleMethods = false) {
  const root = resolve(__dirname, "..");
  const child = spawn(
    join(root, ".venv", "bin", "python"),
    ["tests/launch_review_viewer.py", ...(editing ? ["--review"] : []),
      ...(reconciliation ? ["--reconciliation"] : [])],
    { cwd: root, env: { ...process.env, PYTHONPATH: root } },
  );
  const url = await new Promise<string>((resolve, reject) => {
    let output = "";
    const timer = setTimeout(
      () => reject(new Error("Synthetic curation viewer did not start.")),
      15000,
    );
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
      reject(new Error("Synthetic curation viewer exited early."));
    });
  });
  const origin = new URL(url).origin,
    errors: string[] = [],
    external: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("request", (request) => {
    if (new URL(request.url()).origin !== origin) external.push(request.url());
  });
  if (showAppleMethods) {
    await page.route("**/api/capabilities", async (route) => {
      const response = await route.fetch();
      await route.fulfill({ response, json: { ...await response.json(), appleBankAsk: true } });
    });
  }
  await page.goto(url);
  await expect(page.getByRole("status")).toContainText("Local vault ready");
  await page
    .getByLabel("Account label", { exact: true })
    .selectOption("Review account");
  await expect(page.locator("#results")).toContainText(
    reconciliation ? "Synthetic reconciliation notebook" : "Multilingual exact source",
  );
  return { child, origin, errors, external };
}

test("semantic bank lookup identifies its method, explains abstention and opens reviewed evidence", async ({ page }) => {
  const { child, origin, errors, external } = await launch(page, false, false, true);
  let allowResponse = () => {};
  const firstResponse = new Promise<void>((resolve) => { allowResponse = resolve; });
  try {
    const lookup = await page.request.post(origin + "/api/bank-ask", {
      headers: { Origin: origin },
      data: { account: "Review account", name: "Large bank", question: "green tea", engine: "lookup" },
    });
    expect(lookup.ok()).toBe(true);
    const [selected] = (await lookup.json()).memories;
    let count = 0;
    await page.route("**/api/bank-ask", async (route) => {
      expect(route.request().postDataJSON()).toMatchObject({
        account: "Review account", name: "Large bank", engine: "apple-semantic",
      });
      const first = ++count === 1;
      if (first) await firstResponse;
      await route.fulfill({ json: {
        status: first ? "no_semantic_candidates" : "selected",
        engine: "apple-semantic", memories: first ? [] : [selected],
      } });
    });
    await page.getByRole("button", { name: "Review and banks", exact: true }).click();
    await page.getByLabel("Inspect a named bank", { exact: true }).selectOption("Large bank");
    const method = page.getByLabel("Local method", { exact: true });
    const question = page.getByLabel("Question for this bank", { exact: true });
    const submit = page.getByRole("button", { name: "Ask this bank", exact: true });
    const status = page.locator("#bank-ask-status");
    await expect(method).toHaveValue("lookup");
    await expect(method).toContainText("English paraphrase matching (Apple Intelligence)");
    await method.selectOption("apple-semantic");
    await question.fill("How should the exhibit be presented?");
    await submit.click();
    await expect(status).toContainText("Matching English paraphrases inside Large bank");
    await expect(submit).toBeDisabled();
    allowResponse();
    await expect(status).toContainText("found no options in this bank");
    await expect(submit).toBeEnabled();
    await question.fill("What warm drink do I like?");
    await submit.click();
    await expect(status).toContainText("Check that it answers your question");
    await page.getByRole("button", { name: "Inspect reviewed source", exact: true }).click();
    await expect(page.locator("#candidate-detail")).toContainText("I prefer green tea.");
    expect(errors).toEqual([]);
    expect(external).toEqual([]);
  } finally {
    allowResponse();
    child.kill("SIGINT");
  }
});

test("historical search combines import, UTC date, speaker and word filters", async ({ page }) => {
  const { child, errors, external } = await launch(page, false, true);
  try {
    await page.getByText("Search filters", { exact: true }).click();
    const field = page.getByLabel("Search conversation text");
    const apply = page.getByRole("button", { name: "Apply filters" });
    const rows = page.locator("#results .result");
    await field.fill("tasting event");
    await page.getByLabel("Match words").selectOption("phrase");
    await page.getByLabel("Turn role").selectOption("user");
    await page.getByLabel("Source provider").selectOption("chatgpt");
    await page.getByLabel("Message date from (UTC)").fill("2023-04-04");
    await page.getByLabel("Message date through (UTC)").fill("2023-04-04");
    await apply.click();
    await expect(rows).toHaveCount(1);
    await rows.click();
    await expect(page.locator("#evidence")).toContainText("New tasting event.");
    await page.getByLabel("Archive as of import").selectOption("1");
    await apply.click();
    await expect(page.locator("#list-note")).toContainText("as of import #1");
    await expect(rows).toHaveCount(0);
    await page.getByLabel("Message date from (UTC)").fill("2023-04-02");
    await page.getByLabel("Message date through (UTC)").fill("2023-04-02");
    await field.fill("prefer jasmine");
    await apply.click();
    await expect(rows).toHaveCount(1);
    await rows.click();
    await expect(page.locator("#evidence .source-list")).toContainText("Snapshot 1");
    await field.fill("tasting event");
    await page.getByRole("button", { name: "Clear filters" }).click();
    await expect(page.locator("#list-note")).toContainText("latest versions");
    await expect(rows).toHaveCount(1);
    await page.getByLabel("Turn role").selectOption("assistant");
    await apply.click();
    await expect(rows).toHaveCount(0);
    await expect(page.locator("#results")).toContainText("No matching indexed text");
    await page.getByLabel("Match words").selectOption("any");
    await field.fill("tasting saved");
    await apply.click();
    await expect(rows).toHaveCount(1);
    await rows.click();
    await expect(page.locator("#evidence")).toContainText("Saved for the day.");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    expect(errors).toEqual([]);
    expect(external).toEqual([]);
  } finally {
    child.kill("SIGINT");
  }
});

test("a later search wins and switching accounts clears the search and import selection", async ({ page }) => {
  const { child, errors, external } = await launch(page, false);
  let release = () => {};
  const blocked = new Promise<void>((resolve) => { release = resolve; });
  try {
    await page.getByText("Search filters", { exact: true }).click();
    const field = page.getByLabel("Search conversation text");
    const submit = page.getByRole("button", { name: "Apply filters" });
    const snapshot = page.getByLabel("Archive as of import");
    const seen = page.waitForRequest((r) => r.url().includes("/api/search?") && new URL(r.url()).searchParams.get("q") === "green");
    await page.route("**/api/search?**", async (route) => {
      if (new URL(route.request().url()).searchParams.get("q") === "green") await blocked;
      await route.continue();
    });
    await snapshot.selectOption({index: 1});
    await field.fill("green");
    await submit.click();
    await seen;
    await field.fill("noindexedhit");
    await submit.click();
    await expect(page.locator("#results")).toContainText("No matching indexed text");
    const finished = page.waitForResponse((r) => r.url().includes("/api/search?") && new URL(r.url()).searchParams.get("q") === "green");
    release();
    await (await finished).finished();
    await expect(page.locator("#results")).toContainText("No matching indexed text");
    await page.getByLabel("Account label", {exact: true}).selectOption("Other account");
    await expect(page.locator("#results")).toContainText("Other account private source");
    await expect(field).toHaveValue("");
    await expect(snapshot).toHaveValue("");
    await expect(snapshot).not.toContainText("multilingual.json");
    expect(errors).toEqual([]);
    expect(external).toEqual([]);
  } finally {
    release();
    child.kill("SIGINT");
  }
});

test("import comparison previews both versions and requires explicit local review before carrying wording", async ({ page }) => {
  const { child, errors, external } = await launch(page, true, true);
  try {
    await page.getByRole("button", { name: /Synthetic reconciliation notebook/ }).click();
    const compare = page.getByRole("button", { name: "Compare imports", exact: true });
    const preview = page.getByRole("button", { name: /Preview owner excerpt/ });
    const confirm = page.getByRole("button", { name: "Carry reviewed wording forward" });
    await compare.click();
    await expect(page.locator("#evidence")).toContainText("1 added · 1 changed · 0 removed");
    await preview.click();
    await expect(page.locator("#evidence")).toContainText("Jasmine tea is my preference.");
    await expect(confirm).toHaveCount(0);
    await page.getByRole("button", { name: "Enable editing in Review and banks" }).click();
    await page.getByRole("button", { name: "Enable editing for Review account" }).click();
    await expect(page.getByRole("status")).toContainText("Local review enabled");
    await page.getByRole("button", { name: "Source archive", exact: true }).click();
    await expect(confirm).toBeVisible();
    await expect(page.getByRole("heading", { name: "Earlier evidence" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Current turn at the same offsets" })).toBeVisible();
    const report = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
    expect(report.violations).toEqual([]);
    await confirm.click();
    await expect(page.locator("#evidence")).toContainText("Saved as a kept review in this version.");
    await page.getByRole("button", { name: "Open the kept review" }).click();
    await expect(page.getByLabel("Reviewed memory wording", { exact: true })).toHaveValue("Jasmine tea is my preference.");
    expect(errors).toEqual([]);
    expect(external).toEqual([]);
  } finally {
    child.kill("SIGINT");
  }
});
async function source(page: Page) {
  await page
    .getByRole("button", { name: "Source archive", exact: true })
    .click();
  await page.getByRole("button", { name: "Recent", exact: true }).click();
  await page.getByRole("button", { name: /Multilingual exact source/ }).click();
  await page.getByRole("button", { name: "Inspect turn · assistant · visible", exact: true }).click();
  await page.getByText("Propose an exact passage", { exact: true }).click();
  const field = page.getByLabel("Select text in this original turn", {
    exact: true,
  });
  await field.evaluate((node: HTMLTextAreaElement) => {
    node.focus();
    node.setSelectionRange(2, node.value.indexOf("。") + 1);
    node.dispatchEvent(new Event("select"));
  });
  return field;
}

test("curation preserves Unicode source offsets and speaker, fences stale edits, and records paged linked corrections", async ({
  page,
}, testInfo) => {
  const { child, origin, errors, external } = await launch(page, true);
  let token = "";
  try {
    page.on("response", async (response) => {
      if (
        new URL(response.url()).pathname === "/api/review/confirm" &&
        response.ok()
      )
        token = (await response.json()).reviewToken;
    });
    await page
      .getByRole("button", { name: "Review and banks", exact: true })
      .click();
    await page
      .getByRole("button", {
        name: "Enable editing for Review account",
        exact: true,
      })
      .click();
    await expect(page.getByRole("status")).toContainText(
      "Local review enabled",
    );
    await page.getByLabel("Review state", { exact: true }).selectOption("kept");
    await expect(page.locator("#candidate-detail .pill").first()).toContainText(
      "revision 36",
    );
    await page
      .getByText("Review history · revision 36", { exact: true })
      .click();
    await expect(page.locator(".history-entry")).toHaveCount(30);
    await page
      .getByRole("button", { name: "Next history", exact: true })
      .click();
    await expect(page.locator(".history-entry")).toHaveCount(6);
    const field = await source(page);
    const original = "🙂🌿\r\n引用: 私は緑茶が好きです。大阪で会いましょう。";
    const quote = original.slice(2, original.indexOf("。") + 1);
    await expect(page.locator(".selected-quote")).toHaveText(quote);
    await page
      .locator(".passage-selector")
      .screenshot({ path: testInfo.outputPath("exact-passage.png") });
    const selected = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/api/review/select-excerpt",
    );
    await page
      .getByRole("button", { name: "Propose selected passage", exact: true })
      .click();
    const selectedResponse = await selected;
    expect(selectedResponse.ok()).toBe(true);
    const receipt = (await selectedResponse.json()).selection;
    const posted = selectedResponse.request().postDataJSON();
    expect(posted.start).toBe(1);
    expect(posted.end).toBe(
      Array.from(original.slice(0, original.indexOf("。") + 1)).length,
    );
    expect(posted).not.toHaveProperty("text");
    expect(posted).not.toHaveProperty("quote");
    await expect(page.getByRole("status")).toContainText(
      "Passage proposed for review",
    );
    await expect(page.locator("#candidate-detail .pill").first()).toContainText(
      "assistant · revision 0",
    );
    const getCandidate = async (id: string, account = "Review account") =>
      (
        await page.request.get(
          origin + "/api/candidate?" + new URLSearchParams({ account, id }),
        )
      ).json();
    let candidate = (await getCandidate(receipt.id)).candidate;
    expect(candidate.quote).toBe(quote);
    expect(candidate.source.role).toBe("assistant");
    expect(candidate.review).toBe("pending");
    await source(page);
    await page
      .getByRole("button", { name: "Propose selected passage", exact: true })
      .click();
    await expect(page.getByRole("status")).toContainText(
      "already has a candidate",
    );
    await page
      .getByLabel("Reviewed memory title", { exact: true })
      .fill("😀".repeat(100));
    await page
      .getByLabel("Reviewed memory wording", { exact: true })
      .fill("😀".repeat(4000));
    await expect(
      page.getByRole("button", { name: "Keep this wording", exact: true }),
    ).toBeEnabled();
    await page
      .getByLabel("Reviewed memory wording", { exact: true })
      .evaluate((node: HTMLTextAreaElement) => {
        node.value = "😀".repeat(4001);
        node.dispatchEvent(new Event("input"));
      });
    await expect(
      page.getByRole("button", { name: "Keep this wording", exact: true }),
    ).toBeDisabled();
    await page
      .getByLabel("Reviewed memory title", { exact: true })
      .fill("Japanese quotation");
    await page
      .getByLabel("Reviewed memory wording", { exact: true })
      .fill("日本語の引用です。");
    await page
      .getByRole("button", { name: "Keep this wording", exact: true })
      .click();
    await expect(page.getByRole("status")).toContainText("Candidate kept");
    await page
      .getByLabel("Choose a bank for this candidate", { exact: true })
      .selectOption("Everyday");
    await page
      .getByRole("button", { name: "Add kept wording to bank", exact: true })
      .click();
    await expect(page.getByRole("status")).toContainText("added to Everyday");
    const headers = { Origin: origin, "X-SharedMind-Review": token };
    candidate = (await getCandidate(receipt.id)).candidate;
    const concurrent = await page.request.post(origin + "/api/review/decide", {
      headers,
      data: {
        account: "Review account",
        candidate: receipt.id,
        decision: "kept",
        title: "Current quotation",
        text: "Current saved wording from another tab.",
        expected_revision: candidate.revision,
      },
    });
    expect(concurrent.status()).toBe(200);
    await page
      .getByLabel("Reviewed memory wording", { exact: true })
      .fill("Stale draft must not overwrite current wording.");
    await page
      .getByRole("button", { name: "Save reviewed wording", exact: true })
      .click();
    await expect(
      page.getByRole("button", { name: "Reload latest review", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByLabel("Reviewed memory wording", { exact: true }),
    ).toHaveValue("Stale draft must not overwrite current wording.");
    expect(
      (
        await page.request.post(origin + "/api/banks/add", {
          headers,
          data: {
            account: "Review account",
            name: "Everyday",
            candidate: receipt.id,
            expected_revision: candidate.revision,
          },
        })
      ).status(),
    ).toBe(409);
    await page
      .getByRole("button", { name: "Reload latest review", exact: true })
      .click();
    await expect(
      page.getByLabel("Reviewed memory wording", { exact: true }),
    ).toHaveValue("Current saved wording from another tab.");
    await page
      .getByText("Use this kept wording as a correction", { exact: true })
      .click();
    const previous = page.getByLabel("Previous kept wording to retire", {
      exact: true,
    });
    await expect(previous.locator("option")).not.toHaveCount(1);
    const previousId = (await previous
      .locator("option")
      .nth(1)
      .getAttribute("value"))!;
    await previous.selectOption(previousId);
    await expect(page.locator(".correction-pair")).toContainText(
      "For topic 0, I prefer green tea.",
    );
    await expect(page.locator(".correction-pair")).toContainText(
      "Current saved wording from another tab.",
    );
    const prior = (await getCandidate(previousId)).candidate;
    candidate = (await getCandidate(receipt.id)).candidate;
    const correction = {
      account: "Review account",
      previous: previousId,
      replacement: receipt.id,
      previous_revision: prior.revision,
      replacement_revision: candidate.revision,
    };
    expect(
      (
        await page.request.post(origin + "/api/review/correct", {
          headers,
          data: { ...correction, previous_revision: prior.revision - 1 },
        })
      ).status(),
    ).toBe(409);
    expect(
      (
        await page.request.post(origin + "/api/review/correct", {
          headers,
          data: { ...correction, effective_on: "2999-01-01" },
        })
      ).status(),
    ).toBe(400);
    await page
      .locator(".correction-flow")
      .screenshot({ path: testInfo.outputPath("correction-preview.png") });
    await page
      .getByRole("button", { name: "Record this correction", exact: true })
      .click();
    await expect(page.getByRole("status")).toContainText("Correction recorded");
    expect((await getCandidate(previousId)).candidate.review).toBe("dismissed");
    expect((await getCandidate(receipt.id)).candidate.revision).toBe(3);
    await page
      .getByText("Review history · revision 3", { exact: true })
      .click();
    await expect(page.locator(".history-entry").first()).toContainText(
      "correction",
    );
    await page
      .getByRole("button", { name: "Open linked review", exact: true })
      .click();
    await expect(page.locator("#candidate-detail .pill").first()).toContainText(
      "dismissed",
    );
    await page
      .getByLabel("Inspect a named bank", { exact: true })
      .selectOption("Large bank");
    await expect(
      page.getByLabel("Inspect a named bank", { exact: true }),
    ).toContainText("Large bank (60)");
    await page
      .getByLabel("Question for this bank", { exact: true })
      .fill("green tea");
    await page
      .getByRole("button", { name: "Ask this bank", exact: true })
      .click();
    await expect(page.locator("#bank-ask-status")).toContainText(
      "matching saved notes",
    );
    await expect(
      page.locator("#bank-answer .history-wording").first(),
    ).toContainText("I prefer green tea.");
    await page
      .locator("#bank-ask")
      .screenshot({ path: testInfo.outputPath("ask-bank.png") });
    await page
      .getByLabel("Question for this bank", { exact: true })
      .fill("nonexistentword12345");
    await page
      .getByRole("button", { name: "Ask this bank", exact: true })
      .click();
    await expect(page.locator("#bank-ask-status")).toContainText(
      "No approved wording",
    );
    const other = (
      await (
        await page.request.get(
          origin + "/api/candidates?account=Other%20account",
        )
      ).json()
    ).candidates[0];
    const badSelections = [
      {
        account: "Other account",
        ref: other.source.ref,
        start: 0,
        end: 1,
        quote_sha256: "0".repeat(64),
      },
      {
        account: "Review account",
        ref: other.source.ref,
        start: 0,
        end: 1,
        quote_sha256: "0".repeat(64),
      },
      {
        account: "Review account",
        ref: receipt.source.ref,
        start: 1,
        end: 4,
        quote_sha256: "0".repeat(64),
      },
    ];
    for (const [i, data] of badSelections.entries())
      expect(
        (
          await page.request.post(origin + "/api/review/select-excerpt", {
            headers,
            data,
          })
        ).status(),
      ).toBe(i === 0 ? 403 : 400);
    for (const suffix of ["alternate", "hidden"]) {
      const ref = receipt.source.ref.replace(/\/visible$/, "/" + suffix);
      expect(
        (
          await page.request.post(origin + "/api/review/select-excerpt", {
            headers,
            data: {
              account: "Review account",
              ref,
              start: 0,
              end: 1,
              quote_sha256: "0".repeat(64),
            },
          })
        ).status(),
      ).toBe(400);
    }
    expect(
      (
        await page.request.get(
          origin +
            "/api/review/history?" +
            new URLSearchParams({ account: "Other account", id: receipt.id }),
        )
      ).status(),
    ).toBe(400);
    expect(
      (
        await page.request.post(origin + "/api/bank-ask", {
          headers: { Origin: origin, Cookie: "" },
          data: {
            account: "Review account",
            name: "Large bank",
            question: "tea",
            engine: "lookup",
          },
        })
      ).status(),
    ).toBe(401);
    expect(
      (
        await page.request.post(origin + "/api/bank-ask", {
          headers: { Origin: "https://evil.example" },
          data: {
            account: "Review account",
            name: "Large bank",
            question: "tea",
            engine: "lookup",
          },
        })
      ).status(),
    ).toBe(403);
    expect(
      (
        await page.request.post(origin + "/api/bank-ask", {
          headers: { Origin: origin },
          data: {
            account: "Other account",
            name: "Large bank",
            question: "tea",
            engine: "lookup",
          },
        })
      ).status(),
    ).toBe(400);
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    await page.screenshot({
      path: testInfo.outputPath("curation-review.png"),
      fullPage: true,
    });
    await page
      .getByRole("button", { name: "Source archive", exact: true })
      .click();
    await page.getByText("Index and review coverage", { exact: true }).click();
    await expect(page.locator("#coverage-summary")).toContainText(
      "current source versions",
    );
    await expect(page.locator("#coverage-items")).toContainText(
      "Multilingual exact source",
    );
    expect(external).toEqual([]);
    expect(errors).toEqual([]);
  } finally {
    child.kill("SIGINT");
  }
});

test("read-only owner can ask one bank but cannot propose or correct passages", async ({
  page,
}) => {
  const { child, origin, errors, external } = await launch(page, false);
  try {
    const selectionField = await source(page);
    await selectionField.press("ControlOrMeta+a");
    await selectionField.press("ArrowLeft");
    await selectionField.press("Shift+ArrowRight");
    await expect(page.locator(".selected-quote")).toHaveText("🙂");
    await expect(
      page.getByRole("button", {
        name: "Propose selected passage",
        exact: true,
      }),
    ).toBeDisabled();
    for (const path of ["/api/review/select-excerpt", "/api/review/correct"])
      expect(
        (
          await page.request.post(origin + path, {
            headers: { Origin: origin },
            data: { account: "Review account" },
          })
        ).status(),
      ).toBe(405);
    await page
      .getByRole("button", { name: "Review and banks", exact: true })
      .click();
    await page
      .getByLabel("Inspect a named bank", { exact: true })
      .selectOption("Large bank");
    await page
      .getByLabel("Question for this bank", { exact: true })
      .fill("tea");
    await page
      .getByRole("button", { name: "Ask this bank", exact: true })
      .click();
    await expect(page.locator("#bank-answer .bank-item")).toHaveCount(5);
    expect(
      (
        await page.request.post(origin + "/api/bank-ask", {
          headers: { Origin: origin },
          data: {
            account: "Review account",
            name: "Large bank",
            question: "x".repeat(801),
            engine: "lookup",
          },
        })
      ).status(),
    ).toBe(400);
    expect(external).toEqual([]);
    expect(errors).toEqual([]);
  } finally {
    child.kill("SIGINT");
  }
});

test("an owner builds a blinded source interview, compares responses and clears it on switching accounts", async ({
  page,
}) => {
  const { child, origin, errors, external } = await launch(page, false);
  try {
    await source(page);
    await page
      .getByRole("button", { name: "Use selection in a recall question" })
      .click();
    const q = page.getByLabel("Interview question", { exact: true });
    await q.fill("Which tea preference did the archived speaker mention?");
    await page
      .getByLabel("Accepted short answers, one per line")
      .fill("私は緑茶が好きです");
    await page
      .getByRole("button", { name: "Add question", exact: true })
      .click();
    await expect(page.locator("#interview-questions li")).toHaveCount(1);
    await q.fill("Which bag did the speaker bring?");
    await page
      .getByRole("button", { name: "Add question", exact: true })
      .click();
    await expect(page.locator("#interview-questions li")).toHaveCount(2);
    async function download(name: string) {
      const wait = page.waitForEvent("download");
      await page.getByRole("button", { name, exact: true }).click();
      const dl = await wait;
      return JSON.parse(await readFile((await dl.path())!, "utf8"));
    }
    const packet = await download("Download questions only");
    expect(packet.questions).toHaveLength(2);
    expect(Object.keys(packet.questions[0]).sort()).toEqual(["id", "question"]);
    expect(JSON.stringify(packet)).not.toContain("緑茶");
    const key = await download("Save private answer key");
    expect(key.questions[0].sources[0].quote).toContain("緑茶");
    const wrongScope = await page.request.post(origin + "/api/interview", {
      headers: { Origin: origin },
      data: { account: "Other account", action: "verify", study: key },
    });
    expect(wrongScope.status()).toBe(400);
    const bankRequests: Record<string, unknown>[] = [];
    page.on("request", (r) => {
      if (new URL(r.url()).pathname === "/api/interview-answer")
        bankRequests.push(r.postDataJSON());
    });
    await page.getByText("Compare answers", { exact: true }).click();
    await page.getByLabel("Completed response files").setInputFiles({
      name: "invalid.json",
      mimeType: "application/json",
      buffer: Buffer.concat([
        Buffer.from(
          '{"arm":"A1","answers":[{"id":"' +
            packet.questions[0].id +
            '","answer":"',
        ),
        Buffer.from([0xff]),
        Buffer.from('"}]}'),
      ]),
    });
    await page
      .getByRole("button", { name: "Score against source passages" })
      .click();
    await expect(page.locator("#interview-status")).toContainText(
      "The selected file is not readable JSON.",
    );
    await expect(page.locator("#interview-results section")).toHaveCount(0);
    const response = (arm: string, correct: boolean) => ({
      name: arm + ".json",
      mimeType: "application/json",
      buffer: Buffer.from(
        JSON.stringify({
          arm,
          answers: [
            {
              id: packet.questions[0].id,
              answer: correct ? "私は緑茶が好きです" : "coffee",
              citations: [key.questions[0].sources[0].ref],
            },
            { id: packet.questions[1].id, answer: correct ? null : "canvas" },
          ],
        }),
      ),
    });
    await page
      .getByLabel("Completed response files")
      .setInputFiles([response("B2", false), response("A1", true)]);
    await page
      .getByRole("button", { name: "Score against source passages" })
      .click();
    await expect(page.locator("#interview-results section")).toHaveCount(2);
    await expect(
      page.locator("#interview-results section").first(),
    ).toContainText("1 correct · 0 incorrect · 1 expected abstention");
    await expect(
      page.locator("#interview-results section").last(),
    ).toContainText("1 unsupported answer");
    await page.getByLabel("Include answers from a local memory bank").check();
    await page.getByLabel("Bank to interview").selectOption("Large bank");
    await page
      .getByRole("button", { name: "Score against source passages" })
      .click();
    await expect(page.locator("#interview-results section")).toHaveCount(3);
    const local = page.locator("#interview-results section").last();
    await expect(local).toContainText("Assistant L1");
    await expect(local).toContainText("First keyword match");
    await local.getByText("Show wording scored", { exact: true }).click();
    await expect(local.locator("blockquote")).toContainText("I prefer green tea.");
    await expect(local).toContainText("The local lookup returned no note.");
    const a11y = await new AxeBuilder({ page }).include("#interview-panel").analyze();
    expect(a11y.violations).toEqual([]);
    expect(bankRequests).toHaveLength(2);
    for (const sent of bankRequests) {
      expect(Object.keys(sent).sort()).toEqual([
        "account",
        "engine",
        "name",
        "question",
        "questionId",
      ]);
      expect(JSON.stringify(sent)).not.toContain("緑茶");
    }
    expect(bankRequests.map(({ questionId }) => questionId)).toEqual(
      packet.questions.map(({ id }: { id: string }) => id),
    );
    await page
      .getByLabel("Account label", { exact: true })
      .selectOption("Other account");
    await expect(page.locator("#interview-questions li")).toHaveCount(0);
    await expect(page.locator("#interview-results section")).toHaveCount(0);
    expect(external).toEqual([]);
    expect(errors).toEqual([]);
  } finally {
    child.kill("SIGINT");
  }
});
