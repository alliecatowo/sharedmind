import { expect, test, type Page } from "../../web/node_modules/@playwright/test";
import AxeBuilder from "../../web/node_modules/@axe-core/playwright";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const packaged = Boolean(process.env.SHAREDMIND_COMPILER_PACKAGED_ENGINE);

async function launch(page: Page, fixture: string) {
  const root = resolve(__dirname, "..");
  const child = spawn(join(root, ".venv", "bin", "python"),
    ["tests/launch_compiler_pass.py", fixture],
    { cwd: root, env: { ...process.env, PYTHONPATH: root } });
  if (packaged) child.stdin.end("synthetic compiler pass only\n");
  try {
    const url = await new Promise<string>((success, reject) => {
      const timer = setTimeout(() => reject(new Error("Synthetic compiler viewer timed out")), 10000);
      let diagnostics = "";
      child.stderr.on("data", (chunk) => { diagnostics = (diagnostics + chunk).slice(-1500); });
      child.once("close", () => {
        clearTimeout(timer);
        reject(new Error(`Synthetic compiler viewer exited. ${diagnostics.trim()}`));
      });
      let output = "";
      child.stdout.on("data", (chunk) => {
        output += chunk;
        const match = output.match(/http:\/\/127\.0\.0\.1:\d+\/#[A-Za-z0-9_-]+/);
        if (match) {
          clearTimeout(timer);
          success(match[0]);
        }
      });
    });
    await page.goto(url);
    await expect(page.locator("#status")).toContainText("Local vault ready");
    return child;
  } catch (error) {
    await stop(child);
    throw error;
  }
}

async function stop(child: ChildProcess) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, "exit");
  child.kill("SIGINT");
  await exited;
}

async function review(page: Page, account: string) {
  await page.getByRole("button", { name: "Review and banks", exact: true }).click();
  const enable = page.getByRole("button", { name: `Enable editing for ${account}`, exact: true });
  await expect(enable).toBeEnabled();
  await enable.click();
  await expect(page.locator("#review-grant-note")).toContainText(`Editing ${account}`);
  const panel = page.locator("#compiler-pass-panel");
  if ((await panel.getAttribute("open")) === null)
    await page.getByRole("button", { name: "Find passages across conversations", exact: true }).click();
  await expect(panel.locator(":scope > summary")).toBeVisible();
  return panel;
}

async function holdFirstBatch(page: Page) {
  const endpoint = "**/api/review/compiler-pass";
  let arrived = () => {}, release = () => {}, batches = 0;
  const waiting = new Promise<void>((resolve) => { release = resolve; });
  const ready = new Promise<void>((resolve) => { arrived = resolve; });
  await page.route(endpoint, async (route) => {
    const body = route.request().postDataJSON();
    if (body.action !== "batch" || ++batches !== 1) return route.continue();
    expect(Object.keys(body).sort()).toEqual(["account", "action", "id", "revision"]);
    const response = await route.fetch();
    arrived();
    await waiting;
    await route.fulfill({ response });
  });
  return { ready, release, requests: () => batches, reset: () => page.unroute(endpoint) };
}

test("an owner previews a selected pass, pauses, restarts and safely resumes it", async ({ page }) => {
  const fixture = await mkdtemp(join(tmpdir(), "sharedmind-compiler-pass-test-"));
  const children: ChildProcess[] = [];
  try {
    children.push(await launch(page, fixture));
    const account = page.getByLabel("Account label", { exact: true });
    await account.selectOption("Pass owner");
    await page.getByRole("button", { name: /North bank journal/ }).click();
    const panel = await review(page, "Pass owner");
    await panel.getByRole("button", { name: "Add open conversation" }).click();
    await panel.getByText("Choose from current conversations", { exact: true }).click();
    await panel.getByRole("checkbox", { name: "South bank journal", exact: true }).check();
    await expect(panel.getByRole("list", { name: "Selected conversations" }).getByRole("listitem")).toHaveCount(2);
    await panel.getByLabel("Owner turn limit").fill("8");
    await panel.getByRole("button", { name: "Preview suggestion pass" }).click();
    await expect(panel.locator("#compiler-pass-plan-count")).toContainText("8 turns in 2 conversations planned");
    await expect(panel.getByRole("progressbar")).toBeHidden();

    const first = await holdFirstBatch(page);
    await panel.getByRole("button", { name: "Start this pass" }).click();
    await first.ready;
    await panel.getByRole("button", { name: "Pause after this batch" }).click();
    first.release();
    await expect(panel.locator("#compiler-pass-status")).toContainText("Pass paused");
    await expect(panel.locator("#compiler-pass-count")).toContainText("5 of 8 turns checked");
    expect(first.requests()).toBe(1);
    await first.reset();
    await stop(children[0]);

    children.push(await launch(page, fixture));
    await account.selectOption("Other account");
    await review(page, "Other account");
    await expect(panel.getByRole("progressbar")).toBeHidden();
    await expect(panel.getByRole("button", { name: "Resume saved pass" })).toBeHidden();
    await account.selectOption("Pass owner");
    await review(page, "Pass owner");
    await expect(panel.locator("#compiler-pass-count")).toContainText("5 of 8 turns checked");
    await panel.getByRole("button", { name: "Resume saved pass" }).click();
    await expect(panel.getByRole("heading", { name: "Pass complete" })).toBeVisible();
    await expect(panel.locator("#compiler-pass-count")).toContainText("8 of 8 turns checked");
    const results = panel.getByRole("list", { name: "Pass results" });
    await expect(results).toContainText(packaged ? /Pending suggestions · [1-8]\b/ : "Pending suggestions · 8");
    if (packaged) console.log("Packaged synthetic pass outcomes", await results.innerText());
    await expect(page.locator("#candidates")).not.toContainText("Outside the selected journals");
    await expect(page.locator("#candidates")).not.toContainText("Other account’s journal");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect((await new AxeBuilder({ page }).include("#compiler-pass-panel").analyze()).violations).toEqual([]);
  } finally {
    for (const child of children) await stop(child);
    await rm(fixture, { recursive: true, force: true });
  }
});

test("switching accounts stops further batches and the owner can cancel the saved remainder", async ({ page }) => {
  const fixture = await mkdtemp(join(tmpdir(), "sharedmind-compiler-cancel-test-"));
  let child: ChildProcess | undefined;
  try {
    child = await launch(page, fixture);
    const account = page.getByLabel("Account label", { exact: true });
    await account.selectOption("Pass owner");
    const origin = new URL(page.url()).origin;
    const locked = await page.request.post(origin + "/api/review/compiler-pass", {
      headers: { Origin: origin },
      data: { account: "Pass owner", action: "list" },
    });
    expect(locked.status()).toBe(403);
    const panel = await review(page, "Pass owner");
    await panel.getByLabel("Conversations to check").selectOption("account");
    await panel.getByLabel("Owner turn limit").fill("8");
    await panel.getByRole("button", { name: "Preview suggestion pass" }).click();
    await expect(panel.locator("#compiler-pass-plan-count")).toContainText("8 turns in 3 conversations planned");
    const first = await holdFirstBatch(page);
    await panel.getByRole("button", { name: "Start this pass" }).click();
    await first.ready;
    await account.selectOption("Other account");
    await expect(panel.getByRole("progressbar")).toBeHidden();
    first.release();
    await review(page, "Other account");
    await expect(panel.getByRole("progressbar")).toBeHidden();
    await account.selectOption("Pass owner");
    await review(page, "Pass owner");
    await expect(panel.locator("#compiler-pass-count")).toContainText("5 of 8 turns checked");
    expect(first.requests()).toBe(1);
    page.once("dialog", (dialog) => dialog.accept());
    await panel.getByRole("button", { name: "Cancel remaining turns" }).click();
    await expect(panel.getByRole("heading", { name: "Pass cancelled" })).toBeVisible();
    await expect(panel.getByRole("button", { name: "Resume saved pass" })).toBeHidden();
    await expect(panel.getByRole("list", { name: "Pass results" }))
      .toContainText(packaged ? /Pending suggestions · [1-5]\b/ : "Pending suggestions · 5");
  } finally {
    if (child) await stop(child);
    await rm(fixture, { recursive: true, force: true });
  }
});
