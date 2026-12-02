import { createRequire } from "node:module";
import { readFile, readdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { expect, test } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import type { Connection } from "../lib/api";

const web = resolve(__dirname, "..");
const fromApi = createRequire(join(web, "../api/package.json"));
const fromVitest = createRequire(fromApi.resolve("vitest/package.json"));
const fromVite = createRequire(fromVitest.resolve("vite/package.json"));
const { build } = fromVite("esbuild") as {
  build: (
    options: Record<string, unknown>,
  ) => Promise<{ outputFiles: { text: string }[] }>;
};
let bundle: string;
let css: string;
const first: Connection = {
  id: "synthetic-connection-one",
  state: "active",
  agentId: "synthetic-agent",
  displayName: "Fictional peer",
  handle: "fictional_peer",
  createdAt: "2026-12-01T12:00:00Z",
  revokedAt: null,
  policy: {
    food: "approval",
    hobbies: "approval",
    entertainment: "approval",
    other: "deny",
  },
};

// Render the owned component directly, without adding a shipped test route or
// changing the connection editor which mounts it in the integration branch.
test.beforeAll(async () => {
  const result = await build({
    stdin: {
      contents: `import React from 'react'; import {createRoot} from 'react-dom/client'; import {UnattendedChannel} from './components/unattended-channel'; const root=createRoot(document.getElementById('root')); window.renderChannel=(connection)=>root.render(React.createElement(UnattendedChannel,{connection}));`,
      resolveDir: web,
      loader: "tsx",
    },
    bundle: true,
    write: false,
    format: "iife",
    platform: "browser",
    jsx: "automatic",
    define: { "process.env.NODE_ENV": '"production"' },
    tsconfig: join(web, "tsconfig.json"),
  });
  bundle = result.outputFiles[0].text;
  const directory = join(web, "out/_next/static/chunks");
  css = (
    await Promise.all(
      (await readdir(directory))
        .filter((file) => file.endsWith(".css"))
        .map((file) => readFile(join(directory, file), "utf8")),
    )
  ).join("\n");
});

test("owner enables only one side with bounded choices and can pause without resuming an old run", async ({
  page,
}, info) => {
  if (info.project.name === "mobile")
    await page.setViewportSize({ width: 320, height: 780 });
  let channel = {
    enabled: false,
    peerEnabled: true,
    active: false,
    maxTurns: 4,
    expiresAt: null as string | null,
  };
  let refuse = false;
  const writes: unknown[] = [];
  const paths: string[] = [];
  await page.route("**/api/connections/*/unattended", (route) => {
    paths.push(new URL(route.request().url()).pathname);
    if (route.request().method() === "PUT") {
      const body = route.request().postDataJSON();
      writes.push(body);
      if (refuse)
        return route.fulfill({
          status: 403,
          json: { error: { message: "Access ended." } },
        });
      channel = body.enabled
        ? {
            enabled: true,
            peerEnabled: true,
            active: true,
            maxTurns: body.maxTurns,
            expiresAt:
              body.durationHours === null ? null : "2050-01-02T12:00:00Z",
          }
        : { ...channel, enabled: false, active: false, expiresAt: null };
    }
    return route.fulfill({ json: { channel } });
  });
  await page.route("**/unattended-component-test", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width, initial-scale=1"><title>Connection permissions</title><style>${css}</style></head><body><main style="max-width:600px;margin:auto;padding:16px"><h1>Connection permissions</h1><h2>Fictional peer</h2><div id="root"></div></main></body></html>`,
    }),
  );
  await page.goto("/unattended-component-test");
  await page.addScriptTag({ content: bundle });
  const render = (connection: Connection) =>
    page.evaluate(
      (connection) => Reflect.get(window, "renderChannel")(connection),
      connection,
    );
  await render(first);
  const enable = page.getByRole("button", {
    name: "Enable my side",
    exact: true,
  });
  const consent = page.getByRole("checkbox", { name: /I trust this peer/ });
  await expect(enable).toBeDisabled();
  await expect(page.getByLabel("Run limit")).toHaveValue("4");
  await expect(page.getByLabel("My opt-in lasts")).toHaveValue("1");
  expect(
    await page
      .getByLabel("Run limit")
      .locator("option")
      .evaluateAll((options) =>
        options.map((option) => (option as HTMLOptionElement).value),
      ),
  ).toEqual(["4", "8", "12"]);
  expect(
    await page
      .getByLabel("My opt-in lasts")
      .locator("option")
      .evaluateAll((options) =>
        options.map((option) => (option as HTMLOptionElement).value),
      ),
  ).toEqual(["1", "8", "24", "until-pause"]);
  await page.getByLabel("Run limit").selectOption("12");
  await page.getByLabel("My opt-in lasts").selectOption("24");
  await consent.check();
  await enable.click();
  await expect(page.getByText("Both opted in", { exact: true })).toBeVisible();
  expect(writes).toEqual([{ enabled: true, maxTurns: 12, durationHours: 24 }]);
  await expect(consent).not.toBeChecked();
  await expect(
    page.getByRole("button", { name: "Update my opt-in", exact: true }),
  ).toBeDisabled();
  await page.getByLabel("My opt-in lasts").selectOption("until-pause");
  await consent.check();
  await page
    .getByRole("button", { name: "Update my opt-in", exact: true })
    .click();
  expect(writes[1]).toEqual({
    enabled: true,
    maxTurns: 12,
    durationHours: null,
  });
  await expect(
    page.getByText("Until you pause", { exact: true }),
  ).toBeVisible();
  await expect(consent).not.toBeChecked();
  await expect(
    page.getByText(/Changing or renewing these settings closes older runs/),
  ).toBeVisible();
  await expect(page.getByText(/independent native chat context/)).toBeVisible();
  await expect(
    page.getByText(/Filters and instructions can fail/),
  ).toBeVisible();
  await page.screenshot({
    path: join(
      tmpdir(),
      `sharedmind-unattended-channel-${info.project.name}.png`,
    ),
    fullPage: true,
    animations: "disabled",
  });
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page
    .getByRole("button", { name: "Pause my side now", exact: true })
    .click();
  await expect(
    page.getByText("Your side is paused. A previous run cannot resume.", {
      exact: true,
    }),
  ).toBeVisible();
  expect(writes[2]).toEqual({ enabled: false });
  await consent.check();
  refuse = true;
  await enable.click();
  await expect(page.getByRole("alert")).toContainText(
    "Could not confirm the channel change. Access ended.",
  );
  refuse = false;
  await render({
    ...first,
    id: "synthetic-connection-two",
    handle: "other_fictional_peer",
  });
  await expect(consent).not.toBeChecked();
  await expect(enable).toBeDisabled();
  expect(paths).toContain(
    "/api/connections/synthetic-connection-two/unattended",
  );
  const count = paths.length;
  await render({ ...first, id: "synthetic-revoked", state: "revoked" });
  await expect(
    page.getByText("This requires an active accepted connection."),
  ).toBeVisible();
  expect(paths).toHaveLength(count);
  await expect(enable).toHaveCount(0);
});

test("a refused settings read removes cached settings and leaves no opt-in control", async ({
  page,
}) => {
  let denied = false;
  await page.route("**/api/connections/*/unattended", (route) =>
    route.fulfill(
      denied
        ? { status: 401, json: { error: { message: "Sign in again." } } }
        : {
            json: {
              channel: {
                enabled: true,
                peerEnabled: false,
                active: false,
                maxTurns: 8,
                expiresAt: "2050-01-02T12:00:00Z",
              },
            },
          },
    ),
  );
  await page.route("**/unattended-component-test", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width, initial-scale=1"><title>Channel fixture</title></head><body><main><div id="root"></div></main></body></html>`,
    }),
  );
  await page.goto("/unattended-component-test");
  await page.addScriptTag({ content: bundle });
  await page.evaluate(
    (connection) => Reflect.get(window, "renderChannel")(connection),
    first,
  );
  await expect(
    page.getByRole("button", { name: "Pause my side now", exact: true }),
  ).toBeVisible();
  denied = true;
  await page
    .getByRole("button", { name: "Refresh channel settings", exact: true })
    .click();
  await expect(page.getByRole("alert")).toHaveText("Sign in again.");
  await expect(
    page.getByRole("button", { name: "Pause my side now", exact: true }),
  ).toHaveCount(0);
  await expect(page.getByRole("checkbox")).toHaveCount(0);
});
