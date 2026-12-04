import { test, expect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import fixtures from "./fixtures/memory-imports.json";
import { IMPORT_MAX_BYTES, parseMemoryImport } from "../lib/memory-import";

test("provider fixtures include only supported visible text and source provenance", () => {
  const chat = parseMemoryImport(
    JSON.stringify(fixtures.chatgpt),
    "chatgpt",
    "conversations.json",
  );
  expect(chat.candidates.map((v) => v.text)).toEqual([
    "I prefer vegetarian meals.",
    "You could try lentil soup.",
  ]);
  expect(chat.candidates.map((v) => v.speaker)).toEqual(["You", "Assistant"]);
  expect(chat.candidates[0].source).toMatchObject({
    kind: "import",
    label: "ChatGPT · conversations.json",
    reference: "conversation:synthetic-chat;message:question;part:1",
  });
  expect(chat.candidates[0].source.capturedAt).toMatch(/^2026-/);
  const claude = parseMemoryImport(
    JSON.stringify(fixtures.claude),
    "claude",
    "conversations.json",
  );
  expect(claude.candidates.map((v) => v.text)).toEqual([
    "I enjoy walking in parks.",
    "A short hike might be enjoyable.",
  ]);
  expect(claude.candidates[0].source.capturedAt).toBe(
    "2026-12-01T18:00:00.000Z",
  );
  expect(() =>
    parseMemoryImport(
      JSON.stringify(fixtures.gemini),
      "gemini",
      "My Activity.json",
    ),
  ).toThrow("Confirm");
  const gemini = parseMemoryImport(
    JSON.stringify(fixtures.gemini),
    "gemini",
    "My Activity.json",
    true,
  );
  expect(gemini.candidates.map((v) => v.text)).toEqual([
    "Prompted I like science fiction.",
  ]);
  expect(gemini.warnings.join(" ")).toContain("does not reconstruct");
});

test("neutral fixtures handle quoted CSV, plain Markdown, dates, and ignore arbitrary fields", () => {
  const neutral = parseMemoryImport(
    JSON.stringify(fixtures.neutral),
    "json",
    "memories.json",
  );
  expect(neutral.candidates).toHaveLength(1);
  expect(JSON.stringify(neutral)).not.toContain("NEVER UPLOAD");
  expect(neutral.candidates[0].source.reference).toBe("entry:1;part:1");
  const csv = parseMemoryImport(fixtures.csv, "csv", "memories.csv");
  expect(csv.candidates.map((v) => v.text)).toEqual([
    "I prefer vegetarian meals.\nEspecially lentils.",
    'A "quoted" phrase.',
  ]);
  expect(csv.candidates[0].title).toBe("Food, preference");
  const text = parseMemoryImport(fixtures.markdown, "text", "weekend.md");
  expect(text.candidates).toHaveLength(2);
  expect(text.candidates[1].title).toBe("Weekend");
  expect(text.candidates[0].text).toContain("# Weekend");
});

test("bad formats and malformed CSV fail clearly instead of guessing", () => {
  for (const input of ["{bad json", "{}", '[{"notText":"x"}]'])
    expect(() => parseMemoryImport(input, "json", "test.json")).toThrow();
  for (const input of [
    'title,text\nx,"unclosed',
    'title,text\nx,"a"b',
    "title,text\nx,a,b",
    "title,title\nx,y",
  ])
    expect(() => parseMemoryImport(input, "csv", "test.csv")).toThrow("CSV");
  expect(() =>
    parseMemoryImport("[]", "chatgpt", "conversations.json"),
  ).toThrow("mapping");
  expect(() => parseMemoryImport("[]", "claude", "conversations.json")).toThrow(
    "chat_messages",
  );
  expect(() =>
    parseMemoryImport("[]", "gemini", "activity.json", true),
  ).toThrow("No supported");
  expect(() =>
    parseMemoryImport("PK\u0003\u0004data", "text", "archive.zip"),
  ).toThrow("Extract");
});

test("file, preview, provenance and Unicode excerpt limits are bounded without silent truncation", () => {
  expect(() =>
    parseMemoryImport("a".repeat(IMPORT_MAX_BYTES + 1), "text", "huge.txt"),
  ).toThrow("10 MiB");
  const long = "a".repeat(3999) + "😀" + "b".repeat(4100);
  const result = parseMemoryImport(long, "text", "x".repeat(250) + ".txt");
  expect(
    result.candidates.every(
      (v) =>
        v.text.length <= 4000 &&
        v.title.length <= 100 &&
        v.source.label.length <= 120,
    ),
  ).toBe(true);
  expect(result.candidates.map((v) => v.text).join("")).toBe(long);
  expect(result.warnings.join(" ")).toContain("split");
  const cap = parseMemoryImport(
    JSON.stringify(
      Array.from({ length: 300 }, (_, i) => ({
        title: `Item ${i}`,
        text: `Text ${i}`,
      })),
    ),
    "json",
    "many.json",
  );
  expect(cap.candidates).toHaveLength(250);
  expect(cap.warnings.join(" ")).toContain("first 250");
});

test("browser import requires review, sends only edited selections, retries safely, and stays responsive", async ({
  page,
}, testInfo) => {
  const posts: Record<string, unknown>[] = [];
  let fail = true;
  await page.route("**/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/memories" && route.request().method() === "POST") {
      posts.push(route.request().postDataJSON());
      if (fail) {
        fail = false;
        await route.fulfill({
          status: 503,
          json: { error: { message: "Synthetic temporary failure." } },
        });
      } else
        await route.fulfill({
          json: { memory: { id: "synthetic-memory" }, deduplicated: false },
        });
      return;
    }
    const values: Record<string, unknown> = {
      "/api/auth/session": {
        user: { id: "synthetic-owner", username: "synthetic_owner" },
      },
      "/api/profile": {
        profile: {
          userId: "synthetic-owner",
          agentId: "synthetic-agent",
          handle: "synthetic_owner",
          displayName: "Synthetic Owner",
          retentionDays: 30,
        },
      },
      "/api/memories": { memories: [] },
      "/api/connections": { connections: [] },
    };
    await route.fulfill({ json: values[path] ?? {} });
  });
  await page.goto("/memories/");
  await page
    .getByRole("button", { name: "Import memories", exact: true })
    .click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("File format", { exact: true }).selectOption("json");
  await dialog.getByLabel("Choose a file to preview").setInputFiles({
    name: "selected.json",
    mimeType: "application/json",
    buffer: Buffer.from(
      JSON.stringify({
        memories: [
          ...fixtures.neutral.memories,
          {
            title: "Never selected",
            text: "RAW ARCHIVE SECRET MUST NOT UPLOAD",
          },
        ],
      }),
    ),
  });
  await expect(dialog.getByText("2 excerpts", { exact: false })).toBeVisible();
  expect(posts).toHaveLength(0);
  await expect(
    dialog.getByRole("button", { name: "Save selected privately" }),
  ).toBeDisabled();
  await dialog.getByLabel("Select excerpt 1:", { exact: false }).check();
  await dialog
    .getByLabel("Memory title", { exact: true })
    .fill("Reviewed food preference");
  await dialog
    .getByLabel("Memory text", { exact: true })
    .fill("I prefer vegetarian meals, especially lentils.");
  const consent = dialog.getByLabel("I reviewed the selected excerpts", {
    exact: false,
  });
  await consent.check();
  await expect(
    dialog.getByRole("button", { name: "Save 1 privately" }),
  ).toHaveCSS("opacity", "1");
  await expect(
    new AxeBuilder({ page }).include('[role="dialog"]').analyze(),
  ).resolves.toMatchObject({ violations: [] });
  expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
    true,
  );
  await page.screenshot({
    path: testInfo.outputPath("import-review-light.png"),
    animations: "disabled",
  });
  await page.evaluate(() => document.documentElement.classList.add("dark"));
  await page.screenshot({
    path: testInfo.outputPath("import-review-dark.png"),
    animations: "disabled",
  });
  expect(
    (await new AxeBuilder({ page }).include('[role="dialog"]').analyze())
      .violations,
  ).toEqual([]);
  await dialog.getByRole("button", { name: "Save 1 privately" }).click();
  await expect(dialog.getByRole("alert")).toContainText(
    "Unsaved selections remain selected",
  );
  expect(posts).toHaveLength(1);
  await dialog.getByRole("button", { name: "Save 1 privately" }).click();
  await expect(dialog.getByRole("status")).toContainText("1 saved privately");
  expect(posts).toHaveLength(2);
  expect(posts[0]).toEqual(posts[1]);
  expect(posts[0]).toMatchObject({
    title: "Reviewed food preference",
    text: "I prefer vegetarian meals, especially lentils.",
    source: {
      kind: "import",
      label: "JSON · selected.json",
      reference: "entry:1;part:1",
    },
  });
  expect(JSON.stringify(posts)).not.toContain("RAW ARCHIVE SECRET");
  expect(JSON.stringify(posts)).not.toContain("NEVER UPLOAD");
  expect(posts[0]).not.toHaveProperty("sharedConnectionIds");
  expect(posts[0]).not.toHaveProperty("assistantAccess");
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Import memories", exact: true }),
  ).toBeFocused();
  await page
    .getByRole("button", { name: "Import memories", exact: true })
    .click();
  await expect(dialog.getByLabel("Choose a file to preview")).toBeVisible();
});

test("browser rejects oversized files, confirms Gemini format, and caps explicit selections", async ({
  page,
}) => {
  let posts = 0;
  await page.route("**/api/**", async (route) => {
    if (route.request().method() === "POST") posts++;
    const path = new URL(route.request().url()).pathname;
    await route.fulfill({
      json: path.endsWith("/auth/session")
        ? { user: { id: "synthetic-owner", username: "synthetic_owner" } }
        : path.endsWith("/profile")
          ? {
              profile: {
                userId: "synthetic-owner",
                agentId: "synthetic-agent",
                handle: "synthetic_owner",
                displayName: "Synthetic Owner",
                retentionDays: 30,
              },
            }
          : path.endsWith("/connections")
            ? { connections: [] }
            : { memories: [] },
    });
  });
  await page.goto("/memories/");
  await page
    .getByRole("button", { name: "Import memories", exact: true })
    .click();
  const dialog = page.getByRole("dialog");
  const file = dialog.getByLabel("Choose a file to preview");
  await dialog
    .getByLabel("File format", { exact: true })
    .selectOption("gemini");
  await expect(file).toBeDisabled();
  await dialog
    .getByLabel("I confirm this is my Gemini Apps activity", { exact: false })
    .check();
  await file.setInputFiles({
    name: "My Activity.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(fixtures.gemini)),
  });
  await expect(
    dialog.getByText("Gemini activity · My Activity.json", { exact: false }),
  ).toBeVisible();
  await expect(dialog.getByLabel("Memory text", { exact: true })).toHaveValue(
    "Prompted I like science fiction.",
  );
  expect(posts).toBe(0);
  await dialog.getByRole("button", { name: "Choose another file" }).click();
  await dialog.getByLabel("File format", { exact: true }).selectOption("json");
  await file.setInputFiles({
    name: "large.json",
    mimeType: "application/json",
    buffer: Buffer.alloc(IMPORT_MAX_BYTES + 1, "x"),
  });
  await expect(dialog.getByRole("alert")).toContainText("10 MiB");
  await file.setInputFiles({
    name: "small.json",
    mimeType: "application/json",
    buffer: Buffer.from(
      JSON.stringify(
        Array.from({ length: 21 }, (_, i) => ({
          title: `Excerpt ${i + 1}`,
          text: `Synthetic passage ${i + 1}`,
        })),
      ),
    ),
  });
  for (let i = 1; i <= 20; i++)
    await dialog.getByLabel(`Select excerpt ${i}:`, { exact: false }).check();
  await expect(
    dialog.getByLabel("Select excerpt 21:", { exact: false }),
  ).toBeDisabled();
  await expect(
    dialog.getByText("20 selected · up to 20 per save"),
  ).toBeVisible();
  await dialog
    .getByLabel("I reviewed the selected excerpts", { exact: false })
    .check();
  await dialog.getByLabel("Memory title", { exact: true }).fill("");
  await expect(
    dialog.getByLabel("I reviewed the selected excerpts", { exact: false }),
  ).not.toBeChecked();
  await expect(
    dialog.getByRole("button", { name: "Save 20 privately" }),
  ).toBeDisabled();
  expect(posts).toBe(0);
});

test("portable vault and hosted exports preserve stable owner references and discard grants and raw evidence", () => {
  const id = "evidence_" + "9".repeat(64);
  const record = { title: "Tea", text: "Jasmine.", candidateId: id, source: { ref: "private-source-id", raw: "PRIVATE THREAD" }, grants: ["other-person"] };
  for (const format of ["sharedmind.reviewed-memories.v1", "sharedmind.memory-bank.v1"]) {
    const parsed = parseMemoryImport(JSON.stringify({ format, memories: [record] }), "json", "sensitive-filename.json");
    expect(parsed.candidates[0].source).toEqual({ kind: "import", label: "SharedMind local vault", reference: id });
    expect(JSON.stringify(parsed)).not.toMatch(/PRIVATE THREAD|private-source-id|other-person|sensitive-filename/);
  }
  const exported = { ...record, recordId: "fe811e97-62db-44f2-ba08-df7d9c79a0e2", source: { kind: "import", label: "SharedMind local vault", reference: id } };
  const roundTrip = parseMemoryImport(JSON.stringify({ format: "sharedmind.memory-library.v1", memories: [exported] }), "json", "library.json");
  expect(roundTrip.candidates[0].source).toEqual(exported.source);
});

test("homepage notebook downloads only reviewed wording on device and returns to the homepage", async ({ page, isMobile }) => {
  if (isMobile) await page.setViewportSize({ width: 320, height: 667 });
  const writes: string[] = [];
  await page.route("**/api/**", async route => {
    if (route.request().method() !== "GET") writes.push(route.request().url());
    await route.fulfill({ json: { user: null } });
  });
  await page.goto("/");
  const outboundNotes: string[] = [];
  page.on("request", request => {
    const payload = request.postData() ?? "";
    if (payload || new URL(request.url()).origin !== new URL(page.url()).origin)
      outboundNotes.push(request.url());
  });
  const entry = page.getByRole("button", { name: "Try the browser notebook" });
  await expect(page.getByRole("link", { name: "Try a sample project", exact: true })).toBeInViewport({ ratio: 1 });
  await entry.scrollIntoViewIfNeeded();
  await expect(entry).toBeInViewport({ ratio: 1 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await entry.click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("fictional-field-notebook.json");
  const close = await dialog.getByRole("button", { name: "Close", exact: true }).boundingBox();
  expect(close?.width).toBeGreaterThanOrEqual(32);
  expect(close?.height).toBeGreaterThanOrEqual(32);
  await expect(dialog.getByRole("button", { name: "Download selected as JSON" })).toBeDisabled();
  await expect(dialog).not.toContainText("Juniper Pier");
  await dialog.getByLabel("Select excerpt 1:", { exact: false }).check();
  await dialog.getByLabel("Memory title", { exact: true }).fill("Field kit");
  await dialog.getByLabel("Memory text", { exact: true }).fill("Bring waterproof paper.");
  await dialog.getByText("Original wording", { exact: true }).click();
  await expect(dialog.locator("details[open]")).toContainText("For project Tideway");
  await dialog.getByLabel("I reviewed the selected excerpts", { exact: false }).check();
  const download = page.waitForEvent("download");
  await dialog.getByRole("button", { name: "Download 1 as JSON" }).click();
  const file = await download;
  expect(file.suggestedFilename()).toBe("sharedmind-selected-notes.json");
  const stream = await file.createReadStream();
  const chunks = [];
  for await (const chunk of stream!) chunks.push(chunk);
  expect(JSON.parse(Buffer.concat(chunks).toString())).toEqual({ memories: [{ title: "Field kit", text: "Bring waterproof paper." }] });
  await expect(dialog.getByRole("status")).toHaveText("Prepared 1 selected note for download.");
  expect((await new AxeBuilder({ page }).include('[role="dialog"]').analyze()).violations).toEqual([]);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(page).toHaveURL("/");
  await expect(entry).toBeFocused();
  await entry.click();
  await expect(dialog.getByLabel("Memory text", { exact: true })).toHaveValue("For project Tideway, we decided to use waterproof paper.");
  await expect(dialog.getByRole("button", { name: "Download selected as JSON" })).toBeDisabled();
  expect(await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
  expect(writes).toEqual([]);
  expect(outboundNotes).toEqual([]);
});
