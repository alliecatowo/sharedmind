import { test, expect } from "../../web/node_modules/@playwright/test";
import AxeBuilder from "../../web/node_modules/@axe-core/playwright";
import { spawn } from "node:child_process";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";

test("selected local image OCR is useful, source-bound, ephemeral and offline", async ({
  page,
  playwright,
}, testInfo) => {
  test.setTimeout(90000);
  const root = resolve(__dirname, "..");
  const child = spawn(
    join(root, ".venv", "bin", "python"),
    ["tests/launch_ocr_viewer.py"],
    { cwd: root, env: { ...process.env, PYTHONPATH: root } },
  );
  try {
    const link = await new Promise<string>((resolve, reject) => {
      let output = "";
      const timer = setTimeout(
        () => reject(new Error("Synthetic OCR viewer did not start.")),
        60000,
      );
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
        reject(new Error("Synthetic OCR viewer exited."));
      });
    });
    const origin = new URL(link).origin;
    const anonymous = await playwright.request.newContext();
    expect(
      (
        await anonymous.get(
          `${origin}/api/attachment-image?account=Image+account&snapshot=1&member=images%2Freceipt.png`,
        )
      ).status(),
    ).toBe(401);
    expect(
      (
        await anonymous.post(`${origin}/api/attachment-ocr`, {
          data: {
            account: "Image account",
            snapshot: 1,
            member: "images/receipt.png",
          },
          headers: { Origin: origin },
        })
      ).status(),
    ).toBe(401);
    await anonymous.dispose();
    const outbound: string[] = [],
      errors: string[] = [];
    page.on("request", (request) => {
      if (new URL(request.url()).origin !== origin)
        outbound.push(request.url());
    });
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(link);
    await expect(page.locator("#status")).toContainText("Local vault ready");
    await page.getByLabel("Account label").selectOption("Image account");
    await page
      .getByText("Archive attachments · inspect image text", { exact: true })
      .click();
    await page.getByLabel("Source snapshot", { exact: true }).selectOption("1");
    await page
      .getByRole("button", { name: "List members", exact: true })
      .click();
    await expect(page.locator("#attachment-status")).toContainText(
      "38 matching members",
    );
    await page
      .getByRole("button", { name: "Next members", exact: true })
      .click();
    await expect(page.locator("#attachment-status")).toContainText("31–38");
    await expect(
      page.getByRole("button", { name: /unsupported.svg/ }),
    ).toBeDisabled();
    await page
      .getByRole("button", { name: "Previous members", exact: true })
      .click();
    await page
      .getByRole("button", { name: /<script>window.__imageExecuted=true/ })
      .click();
    expect(
      await page.evaluate(() =>
        Boolean((window as unknown as Record<string, unknown>).__imageExecuted),
      ),
    ).toBe(false);
    await page.getByRole("button", { name: /images\/receipt.png/ }).click();
    await expect(page.locator(".attachment-image")).toBeVisible();
    await expect
      .poll(() =>
        page
          .locator(".attachment-image")
          .evaluate((node) => (node as HTMLImageElement).naturalWidth),
      )
      .toBe(process.platform === "darwin" ? 1200 : 4);
    if (process.platform === "darwin") {
      await page
        .getByRole("button", {
          name: "Recognize text on this Mac",
          exact: true,
        })
        .click();
      await expect(
        page.getByLabel("Temporary recognized attachment text"),
      ).toHaveValue(/4827/, { timeout: 60000 });
      await expect(
        page.getByLabel("Temporary recognized attachment text"),
      ).toHaveValue(/green tea/);
      await page
        .getByText("Source proof and recognition metadata", { exact: true })
        .click();
      await expect(page.locator("#attachment-detail pre")).toContainText(
        '"account": "Image account"',
      );
      await expect(page.locator("#attachment-detail pre")).toContainText(
        '"member": "images/receipt.png"',
      );
      await expect(page.locator("#attachment-detail pre")).toContainText(
        '"snapshot": 1',
      );
      await expect(page.locator("#attachment-detail pre")).toContainText(
        '"persisted": false',
      );
      await page.getByText(/recognized lines · confidence and boxes/).click();
      await expect(page.locator(".ocr-lines")).toContainText(
        "confidence · box",
      );
      const noMemories = await page.request.get(
        `${origin}/api/candidates?account=Image+account`,
      );
      expect((await noMemories.json()).candidates).toEqual([]);
    } else
      await expect(
        page.getByRole("button", { name: "Text recognition requires a Mac" }),
      ).toBeDisabled();
    const scope = {
      account: "Image account",
      snapshot: 1,
      member: "images/receipt.png",
    };
    expect(
      (
        await page.request.post(`${origin}/api/attachment-ocr`, {
          data: scope,
          headers: { Origin: "https://external.invalid" },
        })
      ).status(),
    ).toBe(403);
    expect(
      (
        await page.request.post(`${origin}/api/attachment-ocr`, { data: scope })
      ).status(),
    ).toBe(403);
    expect(
      (
        await page.request.post(`${origin}/api/attachment-ocr`, {
          data: { ...scope, account: "Other account" },
          headers: { Origin: origin },
        })
      ).status(),
    ).toBe(400);
    expect(
      (
        await page.request.get(
          `${origin}/api/attachment-image?account=Other+account&snapshot=1&member=images%2Freceipt.png`,
        )
      ).status(),
    ).toBe(400);
    expect(
      (
        await page.request.get(
          `${origin}/api/attachment-image?account=Image+account&snapshot=1&member=..%2Freceipt.png`,
        )
      ).status(),
    ).toBe(400);
    expect(
      (
        await page.request.post(`${origin}/api/review/decide`, {
          data: {},
          headers: { Origin: origin },
        })
      ).status(),
    ).toBe(405);
    await page.screenshot({
      path: join(tmpdir(), `sharedmind-ocr-${testInfo.project.name}.png`),
      fullPage: true,
    });
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    await page.getByRole("button", { name: "Change theme" }).click();
    await page.screenshot({
      path: join(tmpdir(), `sharedmind-ocr-${testInfo.project.name}-dark.png`),
      fullPage: true,
    });
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await page
      .getByRole("button", {
        name: "Clear image and transcription",
        exact: true,
      })
      .click();
    await expect(
      page.getByLabel("Temporary recognized attachment text"),
    ).toHaveCount(0);
    await page.getByRole("button", { name: /images\/receipt.png/ }).click();
    await page.getByLabel("Account label").selectOption("Other account");
    await expect(page.locator("#attachment-members")).toBeEmpty();
    await expect(page.locator(".attachment-image")).toHaveCount(0);
    await page
      .getByRole("button", { name: "List members", exact: true })
      .click();
    await expect(page.locator("#attachment-members")).toContainText(
      "other-private.png",
    );
    await expect(page.locator("#attachment-members")).not.toContainText(
      "receipt.png",
    );
    expect(outbound).toEqual([]);
    expect(errors).toEqual([]);
  } finally {
    child.kill("SIGTERM");
  }
});
