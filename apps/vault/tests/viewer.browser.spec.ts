import { test, expect } from "../../web/node_modules/@playwright/test";
import AxeBuilder from "../../web/node_modules/@axe-core/playwright";
import { spawn } from "node:child_process";
import { join, resolve } from "node:path";

test("local encrypted archive is browsable, source-safe, and offline", async ({
  page,
}, testInfo) => {
  const vaultRoot = resolve(__dirname, "..");
  const child = spawn(
    join(vaultRoot, ".venv", "bin", "python"),
    ["tests/launch_viewer.py"],
    { cwd: vaultRoot, env: { ...process.env, PYTHONPATH: vaultRoot } },
  );
  try {
    const link = await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error("Synthetic local viewer did not start.")),
        15000,
      );
      let output = "";
      child.stdout.on("data", (chunk) => {
        output += String(chunk);
        const match = output.match(
          /http:\/\/127\.0\.0\.1:\d+\/#[A-Za-z0-9_-]+/,
        );
        if (match) {
          clearTimeout(timer);
          resolve(match[0]);
        }
      });
      child.on("exit", () => {
        clearTimeout(timer);
        reject(new Error("Synthetic local viewer exited before it was ready."));
      });
    });
    const origin = new URL(link).origin;
    const outbound: string[] = [];
    page.on("request", (request) => {
      if (new URL(request.url()).origin !== origin)
        outbound.push(request.url());
    });
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(link);
    await expect(page.getByRole("status")).toContainText("Local vault ready");
    expect(page.url()).toBe(`${origin}/`);
    const cookie = (await page.context().cookies()).find((c) =>
      c.name.startsWith("sm_local_vault_"),
    );
    expect(cookie?.httpOnly).toBe(true);
    expect(cookie?.sameSite).toBe("Strict");
    await page
      .getByRole("button", { name: /Unicode 🌿 and every branch/ })
      .click();
    await page.getByRole("button", { name: "Inspect turn · assistant · active", exact: true }).click();
    await expect(page.locator(".turn-text")).toContainText("First part.");
    await expect(page.locator(".turn-text")).toContainText(
      "<script>window.__sourceExecuted=true</script>",
    );
    expect(
      await page.evaluate(() =>
        Boolean(
          (window as unknown as Record<string, unknown>).__sourceExecuted,
        ),
      ),
    ).toBe(false);
    await expect(page.getByLabel("Stable local source reference")).toHaveValue(
      /^smvault:v1\/Synthetic%20account\/[a-f0-9]{64}\/active$/,
    );
    await page
      .getByRole("button", { name: "Copy reference", exact: true })
      .click();
    await expect(page.getByRole("status")).toHaveText(
      /Source reference copied|Select and copy the source reference/,
    );
    await page
      .getByText("Original mapping node (plain JSON)", { exact: true })
      .click();
    await expect(page.locator(".raw pre")).toContainText('"m-active"');
    await page.getByText("Search filters", { exact: true }).click();
    await page.getByLabel("Include alternate branches").check();
    await page.getByLabel("Include hidden / system turns").check();
    await expect(page.locator("#transcript-count")).toContainText("6 / 6 turns");
    await page.getByRole("button", { name: "Inspect turn · assistant · alternate", exact: true }).click();
    await expect(page.locator(".turn-text")).toContainText(
      "Alternate answer must be indexed too.",
    );
    await page.getByRole("button", { name: "Back to transcript" }).click();
    await expect(page.getByRole("button", { name: "Inspect turn · assistant · alternate" })).toBeFocused();
    await page.getByRole("button", { name: "Recent", exact: true }).click();
    await expect(page.locator("#evidence")).not.toContainText("Alternate answer");
    await expect(page.locator("#evidence-title")).toHaveText("Choose a source");
    await page.getByRole("button", { name: "Clear filters" }).click();
    await expect(page.getByLabel("Include alternate branches")).not.toBeChecked();
    await expect(page.getByLabel("Include hidden / system turns")).not.toBeChecked();
    await page.getByLabel("Search conversation text").fill("lentils");
    await page
      .getByRole("button", { name: "Search locally", exact: true })
      .click();
    await expect(page.locator("#list-title")).toHaveText("Search results");
    await expect(page.locator("#results")).toContainText(
      "I enjoy cooking [lentils].",
    );
    await page.locator("#results .result").click();
    await expect(page.locator(".turn-text")).toContainText(
      "I enjoy cooking lentils.",
    );
    await page.getByText("Snapshot coverage", { exact: false }).click();
    await expect(page.locator("#snapshots")).toContainText("synthetic.json");
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    await page.screenshot({
      path: testInfo.outputPath("viewer-light.png"),
      fullPage: true,
    });
    await page
      .getByRole("button", { name: "Change theme", exact: true })
      .click();
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    await page.screenshot({
      path: testInfo.outputPath("viewer-dark.png"),
      fullPage: true,
    });
    expect(outbound).toEqual([]);
    expect(errors).toEqual([]);
    const unauth = await page.request.get(`${origin}/api/snapshots`, {
      headers: { Cookie: "" },
    });
    expect(unauth.status()).toBe(401);
  } finally {
    child.kill("SIGINT");
  }
});
