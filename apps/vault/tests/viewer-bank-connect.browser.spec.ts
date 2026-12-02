import {
  test,
  expect,
  type Page,
} from "../../web/node_modules/@playwright/test";
import AxeBuilder from "../../web/node_modules/@axe-core/playwright";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";

const root = resolve(__dirname, "..");
async function launch(page: Page, review: boolean) {
  const process = spawn(
    join(root, ".venv/bin/python"),
    ["tests/launch_review_viewer.py", ...(review ? ["--review"] : [])],
    { cwd: root, env: { ...global.process.env, PYTHONPATH: root } },
  );
  const link = await new Promise<string>((resolve, reject) => {
    let output = "";
    const timer = setTimeout(
      () => reject(new Error("Synthetic bank viewer did not start.")),
      15000,
    );
    process.stdout.on("data", (chunk) => {
      output += String(chunk);
      const match = output.match(/http:\/\/127\.0\.0\.1:\d+\/#[A-Za-z0-9_-]+/);
      if (match) {
        clearTimeout(timer);
        resolve(match[0]);
      }
    });
    process.on("exit", () => {
      clearTimeout(timer);
      reject(new Error("Synthetic bank viewer exited."));
    });
  });
  await page.goto(link);
  await expect(page.locator("#status")).toContainText("Local vault ready");
  await page
    .getByRole("button", { name: "Review and banks", exact: true })
    .click();
  await page
    .getByLabel("Inspect a named bank", { exact: true })
    .selectOption("Large bank");
  return { process, origin: new URL(link).origin };
}
function line(
  child: ChildProcessWithoutNullStreams,
  predicate: (value: string) => boolean,
) {
  return new Promise<string>((resolve, reject) => {
    let output = "";
    const timer = setTimeout(
      () => reject(new Error("Synthetic stdio host did not respond.")),
      10000,
    );
    const listener = (chunk: Buffer) => {
      output += String(chunk);
      if (predicate(output)) {
        clearTimeout(timer);
        child.stdout.off("data", listener);
        resolve(output);
      }
    };
    child.stdout.on("data", listener);
  });
}

test("read-only workspace cannot open a provider grant", async ({ page }) => {
  const { process, origin } = await launch(page, false);
  try {
    await expect(page.locator("#bank-connect")).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Open one-use connection" }),
    ).toBeDisabled();
    expect(
      (
        await page.request.post(`${origin}/api/bank-link/start`, {
          headers: { Origin: origin },
          data: {
            account: "Review account",
            name: "Large bank",
            client: "claude",
          },
        })
      ).status(),
    ).toBe(405);
  } finally {
    process.kill("SIGINT");
  }
});

test("owner explicitly connects one bank with exact commands, real stdio reads and visible revocation", async ({
  page,
}, testInfo) => {
  const { process, origin } = await launch(page, true);
  let host: ChildProcessWithoutNullStreams | undefined;
  try {
    const outbound: string[] = [],
      errors: string[] = [];
    page.on("request", (request) => {
      if (new URL(request.url()).origin !== origin)
        outbound.push(request.url());
    });
    page.on("pageerror", (error) => errors.push(error.message));
    await expect(
      page.getByRole("button", { name: "Open one-use connection" }),
    ).toBeDisabled();
    expect(
      (
        await page.request.post(`${origin}/api/bank-link/start`, {
          headers: { Origin: origin, "X-SharedMind-Review": "forged" },
          data: {
            account: "Review account",
            name: "Large bank",
            client: "claude",
          },
        })
      ).status(),
    ).toBe(403);
    await page
      .getByRole("button", {
        name: "Enable editing for Review account",
        exact: true,
      })
      .click();
    await page
      .getByRole("button", { name: "Open one-use connection", exact: true })
      .click();
    const registration = page.getByLabel("Register in this project", {
      exact: true,
    });
    await expect(registration).toHaveValue(
      /^claude mcp add --scope local --transport stdio sharedmind-bank-/,
    );
    const value = await registration.inputValue();
    for (const privateValue of [
      "synthetic review fixture only",
      "--vault",
      "Large bank",
      "Review account",
      "--unlock-fd",
      "--passphrase",
    ])
      expect(value).not.toContain(privateValue);
    await expect(page.locator("#bank-connect")).toContainText(
      "may send wording it retrieves",
    );
    const data = (
      await (
        await page.request.get(
          `${origin}/api/bank-link?account=Review+account&name=Large+bank`,
        )
      ).json()
    ).connection;
    expect(
      (
        await (
          await page.request.get(
            `${origin}/api/bank-link?account=Other+account&name=Large+bank`,
          )
        ).json()
      ).connection,
    ).toBeNull();
    expect(
      (
        await page.request.post(`${origin}/api/bank-link/revoke`, {
          headers: { Origin: "https://external.invalid" },
          data: { account: data.account, name: data.name, id: data.id },
        })
      ).status(),
    ).toBe(403);
    expect(
      (
        await page.request.post(`${origin}/api/bank-link/revoke`, {
          headers: { Origin: origin },
          data: { account: "Other account", name: data.name, id: data.id },
        })
      ).status(),
    ).toBe(400);
    await page.getByText("Manual stdio command", { exact: true }).click();
    const attach = await page
      .getByLabel("Attach to this one-use reader", { exact: true })
      .inputValue();
    await page
      .locator("#bank-connect")
      .screenshot({
        path: join(
          tmpdir(),
          `sharedmind-bank-registration-${testInfo.project.name}.png`,
        ),
      });
    host = spawn(
      join(root, ".venv/bin/python"),
      ["tests/connect_bank_client.py", attach],
      { cwd: root, env: { ...global.process.env, PYTHONPATH: root } },
    );
    const ready = await line(host, (value) =>
      value.includes('"readSucceeded"'),
    );
    expect(ready).toContain('"readSucceeded": true');
    expect(ready).toContain("read_memory");
    expect(ready).toContain("search_memories");
    await expect(page.locator(".bank-link-status")).toContainText("connected");
    await page.screenshot({
      path: join(
        tmpdir(),
        `sharedmind-bank-connect-${testInfo.project.name}.png`,
      ),
      fullPage: true,
    });
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    await page
      .getByRole("button", { name: "Change theme", exact: true })
      .click();
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    await page
      .getByRole("button", { name: "Revoke bank connection", exact: true })
      .click();
    await expect(page.locator(".bank-link-status")).toContainText("revoked");
    const closed = line(host, (value) => value.includes('"closed"'));
    host.stdin.write("check\n");
    expect(await closed).toContain('"closed": true');
    // A lost response must recover the already-created grant, never silently
    // leave an invisible reader or open a second one on retry.
    await page.route(
      "**/api/bank-link/start",
      async (route) => {
        await route.fetch();
        await route.abort("failed");
      },
      { times: 1 },
    );
    await page
      .getByRole("button", { name: "Open one-use connection", exact: true })
      .click();
    await expect(page.locator(".bank-link-status")).toContainText("waiting");
    await expect(
      page.getByRole("button", { name: "Revoke bank connection", exact: true }),
    ).toBeVisible();
    await page
      .getByRole("button", { name: "Revoke bank connection", exact: true })
      .click();
    await expect(page.locator(".bank-link-status")).toContainText("revoked");
    await page
      .getByLabel("Local client", { exact: true })
      .selectOption("gemini");
    await page
      .getByRole("button", { name: "Open one-use connection", exact: true })
      .click();
    await expect(registration).toHaveValue(
      /^gemini mcp add --scope project --transport stdio sharedmind-bank-/,
    );
    const second = (
      await (
        await page.request.get(
          `${origin}/api/bank-link?account=Review+account&name=Large+bank`,
        )
      ).json()
    ).connection;
    await page
      .getByLabel("Account label", { exact: true })
      .selectOption("Other account");
    await expect
      .poll(
        async () =>
          (
            await (
              await page.request.get(
                `${origin}/api/bank-link?account=Review+account&name=Large+bank`,
              )
            ).json()
          ).connection.state,
      )
      .toBe("revoked");
    expect(second.id).not.toBe(data.id);
    await expect(
      page.getByLabel("Register in this project", { exact: true }),
    ).toHaveCount(0);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    expect(errors).toEqual([]);
    expect(outbound).toEqual([]);
  } finally {
    host?.kill("SIGTERM");
    process.kill("SIGINT");
  }
});
