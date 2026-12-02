// Run after installing the workspace's existing Playwright browser dependency.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../../");
const webRequire = createRequire(join(root, "apps/web/package.json"));
const { chromium, devices, expect } = webRequire("@playwright/test");
const passphrase = "synthetic picker browser test passphrase";
const command = [
  "run",
  "--offline",
  "--locked",
  "--project",
  "apps/vault",
  "sharedmind-vault",
];

function cli(vault, ...args) {
  const result = spawnSync(
    "uv",
    [...command, "--vault", vault, "--passphrase-stdin", ...args],
    {
      cwd: root,
      input: passphrase + "\n",
      encoding: "utf8",
      timeout: 20000,
    },
  );
  assert.equal(result.status, 0, result.stderr || result.error?.message);
  return JSON.parse(result.stdout);
}

function start(vault, mode = "import-ui") {
  const child = spawn(
    "uv",
    [
      ...command,
      "--vault",
      vault,
      "--passphrase-stdin",
      mode,
      "--no-open",
      ...(mode === "import-ui" ? ["--account", "browser-test"] : ["--review"]),
    ],
    {
      cwd: root,
      stdio: ["pipe", "pipe", "pipe"],
    },
  );
  child.stdin.end(passphrase + "\n");
  const link = new Promise((resolveLink, reject) => {
    let output = "";
    const timeout = setTimeout(
      () => reject(new Error("Local import window did not start.")),
      15000,
    );
    child.stdout.on("data", (data) => {
      output += data.toString();
      const match = output.match(/^http:\/\/127\.0\.0\.1:\d+\/#[-\w]+\r?$/m);
      if (match) {
        clearTimeout(timeout);
        resolveLink(match[0].trim());
      }
    });
    child.on("exit", (status) => {
      clearTimeout(timeout);
      reject(new Error(`Local import process exited with status ${status}.`));
    });
    child.on("error", (error) => {
      clearTimeout(timeout);
      reject(error);
    });
  });
  return { child, link };
}

async function fixture(t, profile) {
  const directory = mkdtempSync(join(tmpdir(), "sharedmind-picker-browser-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const vault = join(directory, "vault.smvault");
  cli(vault, "init");
  const { child, link } = start(vault);
  t.after(async () => {
    if (child.exitCode !== null) return;
    const exit = once(child, "exit");
    child.kill("SIGINT");
    const force = setTimeout(() => child.kill("SIGKILL"), 5000);
    try {
      await exit;
    } finally {
      clearTimeout(force);
    }
  });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ ...profile, acceptDownloads: false });
  const address = await link;
  const origin = new URL(address).origin;
  const requests = [];
  page.on("request", (request) => requests.push(request.url()));
  await page.goto(address);
  await expect(
    page.getByRole("heading", { name: "Import local sources" }),
  ).toBeVisible();
  await expect(page.getByText("browser-test", { exact: true })).toBeVisible();
  assert.equal(new URL(page.url()).hash, "");
  return { directory, vault, page, requests, origin };
}

async function choose(page, paths) {
  const waiting = page.waitForEvent("filechooser");
  await page.getByLabel("Source files").click();
  const chooser = await waiting;
  assert.equal(chooser.isMultiple(), true);
  await chooser.setFiles(paths);
}

function conversation(id) {
  return [
    {
      id,
      title: `Synthetic conversation ${id}`,
      current_node: "turn",
      mapping: {
        turn: {
          parent: null,
          children: [],
          message: {
            author: { role: "user" },
            content: { parts: ["A fictional browser upload."] },
          },
        },
      },
    },
  ];
}

test("desktop file chooser confirms two files and reports exact duplicates", async (t) => {
  const { directory, vault, page, requests, origin } = await fixture(t, {
    viewport: { width: 1260, height: 830 },
  });
  const paths = ["one", "two"].map((id) => {
    const path = join(directory, `conversation-${id}.json`);
    writeFileSync(path, JSON.stringify(conversation(id)));
    return path;
  });
  await expect(
    page.getByRole("button", { name: "Import files" }),
  ).toBeDisabled();
  await choose(page, paths);
  await expect(
    page.getByText("conversation-one.json", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Import 2 files" }),
  ).toBeDisabled();
  await page.getByLabel("Source type").selectOption("chatgpt");
  assert.deepEqual(cli(vault, "snapshots"), []);
  await page.getByRole("button", { name: "Import 2 files" }).click();
  await expect(
    page.getByText("2 of 2 files are saved in this Vault."),
  ).toBeVisible();
  await expect(page.getByText(/Saved to Vault\. Snapshot/)).toHaveCount(2);
  await page.getByText("Index coverage", { exact: true }).first().click();
  await expect(
    page.getByText("1 files fully parsed of 1 captured").first(),
  ).toBeVisible();
  assert.equal(cli(vault, "snapshots").length, 2);
  assert.ok(
    !readFileSync(vault)
      .subarray(0, 16)
      .equals(Buffer.from("SQLite format 3\0")),
  );
  await page.getByRole("button", { name: "Import 2 files" }).click();
  await expect(page.getByText(/Already imported\. Snapshot/)).toHaveCount(2);
  assert.equal(cli(vault, "snapshots").length, 2);
  assert.ok(requests.every((url) => new URL(url).origin === origin));
});

for (const [profileName, profile] of [
  ["desktop", { viewport: { width: 1260, height: 830 } }],
  ["mobile", devices["Pixel 7"]],
])
  test(`${profileName} explicitly chooses Markdown sources and reviews a note without user attribution`, async (t) => {
    const { directory, vault, page, requests, origin } = await fixture(
      t,
      profile,
    );
    const note = join(directory, "chosen.md"),
      archive = join(directory, "notes.zip");
    writeFileSync(note, "# Browser note\nI prefer barley tea.\n");
    const packed = spawnSync(
      "uv",
      [
        ...command.slice(0, -1),
        "python",
        "-c",
        `
from zipfile import ZipFile
import sys
with ZipFile(sys.argv[1], "w") as output:
    output.writestr("Notes/packaged.md", "# Packaged note\\nA source quotation only.\\n![[assets/picture.png]]")
    output.writestr("assets/picture.png", b"synthetic attachment")
    output.writestr(".obsidian/config.json", "synthetic configuration")
`,
        archive,
      ],
      { cwd: root, encoding: "utf8", timeout: 20000 },
    );
    assert.equal(packed.status, 0, packed.stderr);
    await page.getByLabel("Source type").selectOption("markdown");
    assert.match(
      await page.getByLabel("Source files").getAttribute("accept"),
      /\.md/,
    );
    assert.equal(
      await page.getByLabel("Source files").getAttribute("webkitdirectory"),
      null,
    );
    await expect(page.getByText(/Notes keep a note role/)).toBeVisible();
    await choose(page, [note, archive]);
    assert.deepEqual(cli(vault, "snapshots"), []);
    await page
      .getByRole("button", { name: "Import 2 files", exact: true })
      .click();
    await expect(
      page.getByText("2 of 2 files are saved in this Vault."),
    ).toBeVisible();
    await expect(page.getByText(/1 notes, 1 source records/)).toHaveCount(2);
    const snapshots = cli(vault, "snapshots");
    assert.equal(snapshots.length, 2);
    assert.ok(snapshots.every((s) => s.provider === "markdown"));
    const [hit] = cli(
      vault,
      "search",
      "barley",
      "--account",
      "browser-test",
      "--role",
      "note",
      "--provider",
      "markdown",
    );
    assert.equal(hit.role, "note");
    assert.equal(cli(vault, "show", hit.ref).raw.logical_path, "chosen.md");
    assert.ok(requests.every((url) => new URL(url).origin === origin));
    const browsing = start(vault, "browse");
    t.after(() => browsing.child.kill("SIGINT"));
    const browserOrigin = new URL(await browsing.link).origin;
    await page.goto(await browsing.link);
    await expect(page.getByRole("status")).toContainText("Local vault ready");
    await page
      .getByRole("button", { name: "Review and banks", exact: true })
      .click();
    await page
      .getByRole("button", {
        name: "Enable editing for browser-test",
        exact: true,
      })
      .click();
    await expect(page.getByRole("status")).toContainText(
      "Local review enabled",
    );
    await page
      .getByRole("button", { name: "Source archive", exact: true })
      .click();
    await page.getByRole("button", { name: /Browser note/ }).click();
    await page.getByRole("button", { name: "Inspect turn · note · note", exact: true }).click();
    await page.getByText("Propose an exact passage", { exact: true }).click();
    await expect(page.getByText(/Source speaker: note/)).toBeVisible();
    const field = page.getByLabel("Select text in this original turn", {
      exact: true,
    });
    await field.evaluate((node) => {
      const start = node.value.indexOf("I prefer");
      node.setSelectionRange(start, node.value.indexOf(".", start) + 1);
      node.dispatchEvent(new Event("select"));
    });
    await page
      .getByRole("button", { name: "Propose selected passage", exact: true })
      .click();
    await expect(page.getByRole("status")).toContainText(
      "Passage proposed for review",
    );
    await expect(page.locator("#candidate-detail .pill").first()).toContainText(
      "note · revision 0",
    );
    await expect(page.locator("#candidate-detail .pill").first()).toContainText(
      "pending",
    );
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    assert.ok(
      requests.every((url) =>
        [origin, browserOrigin].includes(new URL(url).origin),
      ),
    );
  });

test("mobile file chooser requires explicit consent for a mixed Takeout", async (t) => {
  const { directory, vault, page, requests, origin } = await fixture(
    t,
    devices["Pixel 7"],
  );
  const path = join(directory, "mixed-takeout.zip");
  const fixturePath = join(
    root,
    "apps/vault/tests/fixtures/gemini-activity-v1.json",
  );
  const packed = spawnSync(
    "uv",
    [
      "run",
      "--offline",
      "--locked",
      "--project",
      "apps/vault",
      "python",
      "-c",
      `
from pathlib import Path
from zipfile import ZipFile
import sys
with ZipFile(sys.argv[1], "w") as export:
    export.writestr("Takeout/My Activity/Gemini Apps/MyActivity.json", Path(sys.argv[2]).read_bytes())
    export.writestr("Takeout/Other product/example.json", "Fictional unrelated product fixture")
`,
      path,
      fixturePath,
    ],
    { cwd: root, encoding: "utf8", timeout: 20000 },
  );
  assert.equal(packed.status, 0, packed.stderr);
  await page.getByLabel("Source type").selectOption("gemini");
  await choose(page, [path]);
  const consent = page.getByRole("checkbox", {
    name: "Allow the full mixed Google Takeout ZIP",
  });
  await expect(consent).toBeVisible();
  await expect(consent).not.toBeChecked();
  const action = page.getByRole("button", { name: "Import 1 file" });
  assert.ok((await action.boundingBox()).height >= 44);
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  await action.click();
  await expect(
    page.getByText(/explicitly allow the whole Takeout ZIP/),
  ).toBeVisible();
  assert.deepEqual(cli(vault, "snapshots"), []);
  await consent.check();
  await action.click();
  await expect(
    page.getByText("1 of 1 files are saved in this Vault."),
  ).toBeVisible();
  const [snapshot] = cli(vault, "snapshots");
  assert.equal(snapshot.provider, "gemini");
  assert.equal(snapshot.report.coverage.gemini_unindexed_zip_members, 1);
  assert.ok(requests.every((url) => new URL(url).origin === origin));
});

test("desktop chooser imports Claude Code explicitly and keeps the source out of review", async (t) => {
  const { directory, vault, page, requests, origin } = await fixture(t, {
    viewport: { width: 1260, height: 830 },
  });
  const id = (number) => `00000000-0000-4000-8000-${String(number).padStart(12, "0")}`;
  const record = (number, parent, type, content, extra = {}) => ({
    type, uuid: id(number), parentUuid: parent ? id(parent) : null, sessionId: id(1),
    message: { role: type, content }, ...extra,
  });
  const bytes = [
    record(2, null, "user", "I prefer violet folders for this synthetic test."),
    record(3, 2, "user", "Machine-only marker.", { isMeta: true }),
    record(4, 3, "assistant", [{ type: "text", text: "The fixture is ready." }]),
  ].map((item) => JSON.stringify(item)).join("\n");
  const input = join(directory, "synthetic-code-session.jsonl");
  writeFileSync(input, bytes);
  await page.getByLabel("Source type").selectOption("claude");
  await choose(page, [input]);
  const submit = page.getByRole("button", { name: "Import 1 file" });
  await expect(submit).toBeDisabled();
  assert.deepEqual(cli(vault, "snapshots"), []);
  await page.getByLabel("Source type").selectOption("claude-code");
  await expect(page.getByLabel("Source files")).toHaveAttribute("accept", ".jsonl");
  await submit.click();
  await expect(page.getByText(/2 visible turns, 1 structural record/)).toBeVisible();
  const [snapshot] = cli(vault, "snapshots");
  assert.equal(snapshot.provider, "claude-code");
  const restored = join(directory, "restored.jsonl");
  cli(vault, "export", String(snapshot.id), restored);
  assert.equal(readFileSync(restored, "utf8"), bytes);

  const browsing = start(vault, "browse");
  t.after(() => browsing.child.kill("SIGINT"));
  const address = await browsing.link;
  const viewerOrigin = new URL(address).origin;
  await page.goto(address);
  await expect(page.getByRole("status")).toContainText("Local vault ready");
  await page.getByRole("button", { name: /Claude Code session/ }).click();
  await page.getByRole("button", { name: `Inspect turn · user · ${id(2)}`, exact: true }).click();
  await expect(page.locator("#evidence")).toContainText("Transcript line");
  await expect(page.locator("#evidence")).toContainText("violet folders");
  await expect(page.getByText("Propose an exact passage", { exact: true })).toHaveCount(0);
  await expect(page.getByText("Machine-only marker.", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Review and banks", exact: true }).click();
  await page.getByRole("button", { name: "Enable editing for browser-test" }).click();
  await expect(page.locator("#compile-context")).toHaveText("Claude Code sessions are available in the source archive.");
  await expect(page.locator("#compile-conversation")).toBeDisabled();
  await expect(page.locator("#suggest-conversation")).toBeHidden();
  assert.ok(requests.every((url) => [origin, viewerOrigin].includes(new URL(url).origin)));
});
