import {
  test, expect, type ConsoleMessage, type Page, type Request, type Response, type TestInfo,
} from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
test.use({ trace: "off", screenshot: "off" });
test.skip(
  !process.env.SHAREDMIND_LIVE,
  "Run explicitly against an approved deployed origin.",
);
function matchesOrigin(baseURL: string | undefined, expected: string) {
  try {
    return new URL(baseURL ?? "").origin === expected;
  } catch {
    return false;
  }
}

type PublicAsset = { path: string; type: string };
const productionOrigin = "https://sharedmind.alliecatowo.workers.dev";
const publicHeader = (value: string | undefined) => /^[a-z0-9_.+/ ,-]{1,100}$/i.test(value ?? "") ? value : undefined;

function publicLandingAsset(url: string, type: string): PublicAsset | null {
  const { origin, pathname } = new URL(url);
  if (origin !== productionOrigin) return null;
  if (type === "document" && pathname === "/") return { path: pathname, type };
  if (/^\/_next\/static\/[a-z0-9_./-]+\.(js|css)$/i.test(pathname)) {
    return { path: pathname, type };
  }
  return null;
}

async function verifyFreshProductionLanding(page: Page, info: TestInfo) {
  const responses: object[] = [];
  const failed: object[] = [];
  const browserErrors: string[] = [];
  let documentNonce: string | undefined;
  const response = (r: Response) => {
    const asset = publicLandingAsset(r.url(), r.request().resourceType());
    if (!asset || responses.length >= 50) return;
    const headers = r.headers();
    if (asset.type === "document") {
      documentNonce = /'nonce-([a-z0-9+/=_-]+)'/i.exec(headers["content-security-policy"] ?? "")?.[1];
    }
    responses.push({
      ...asset, status: r.status(), mime: publicHeader(headers["content-type"]?.split(";", 1)[0]),
      workerVersion: publicHeader(headers["x-sharedmind-version"]), ray: publicHeader(headers["cf-ray"]),
      cache: publicHeader(headers["cf-cache-status"]), cacheControl: publicHeader(headers["cache-control"]),
      ...(asset.type === "document" ? { csp: Boolean(headers["content-security-policy"]), hasNonce: Boolean(documentNonce) } : {}),
    });
  };
  const requestFailed = (request: Request) => {
    const asset = publicLandingAsset(request.url(), request.resourceType());
    if (!asset || failed.length >= 20) return;
    const errorCode = request.failure()?.errorText ?? "";
    failed.push({ ...asset, reason: /^net::ERR_[A-Z_]+$/.test(errorCode) ? errorCode : "request failed" });
  };
  const pageError = (error: Error) => {
    if (browserErrors.length >= 10) return;
    const react = /Minified React error #(\d+)/.exec(error.message)?.[1];
    browserErrors.push(react ? "React error " + react : /ChunkLoadError|Loading chunk/i.test(error.message)
      ? "Chunk load error" : "Uncaught browser error");
  };
  const consoleError = (message: ConsoleMessage) => {
    if (message.type() !== "error" || browserErrors.length >= 10) return;
    const text = message.text();
    if (/content security policy/i.test(text)) browserErrors.push("CSP console error");
    else if (/MIME type/i.test(text)) browserErrors.push("MIME console error");
    else if (/failed to load resource/i.test(text)) browserErrors.push("Resource console error");
  };
  page.on("response", response);
  page.on("requestfailed", requestFailed);
  page.on("pageerror", pageError);
  page.on("console", consoleError);
  await page.addInitScript(() => {
    const policy: { directive: string; source: string }[] = [];
    Object.defineProperty(window, "__sharedmindSmokePolicy", { value: policy });
    document.addEventListener("securitypolicyviolation", event => {
      if (policy.length >= 20) return;
      const blocked = event.blockedURI;
      const source = blocked === "inline" || blocked === "eval" ? blocked
        : blocked.startsWith(location.origin + "/") ? "same-origin" : "other";
      policy.push({ directive: event.effectiveDirective, source });
    });
  });
  try {
    await page.goto("/");
    await expect(page.getByRole("heading", { level: 1 })).toContainText("A shared project");
    await expect(page.getByRole("button", { name: "Use dark theme" })).toBeEnabled();
  } catch (failure) {
    const browser = await page.evaluate(nonce => ({
      width: innerWidth,
      height: innerHeight,
      scale: devicePixelRatio,
      userAgent: navigator.userAgent,
      scriptCount: document.scripts.length,
      themeDisabled: document.querySelector('button[aria-label="Use dark theme"]')?.hasAttribute("disabled") ?? null,
      nonceMatches: nonce ? Array.from(document.scripts).filter(script => script.nonce === nonce).length : null,
      violations: Reflect.get(window, "__sharedmindSmokePolicy"),
    }), documentNonce).catch(() => null);
    await info.attach("production-first-load", {
      body: JSON.stringify({ responses, failed, browserErrors, browser }, null, 2),
      contentType: "application/json",
    });
    throw failure;
  } finally {
    page.off("response", response);
    page.off("requestfailed", requestFailed);
    page.off("pageerror", pageError);
    page.off("console", consoleError);
  }
}
test("deployed static assets, CSP hydration, private reviewer dashboard and themes", async ({
  page,
  baseURL,
}, info) => {
  test.skip(
    !matchesOrigin(
      baseURL,
      "https://sharedmind-staging.alliecatowo.workers.dev",
    ),
    "Reviewer credentials may be used only on the approved staging origin.",
  );
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  // Asset-only diagnostics intentionally omit all request bodies and queries.
  page.on("requestfailed", (request) => {
    if (["script", "stylesheet"].includes(request.resourceType()))
      console.error(
        "Asset request failed",
        new URL(request.url()).pathname,
        request.failure()?.errorText,
      );
  });
  page.on("response", (response) => {
    if (
      ["script", "stylesheet"].includes(response.request().resourceType()) &&
      response.status() >= 400
    )
      console.error(
        "Asset HTTP failure",
        new URL(response.url()).pathname,
        response.status(),
      );
  });
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toContainText(
    "A shared project",
  );
  await page.getByRole("button", { name: "Use dark theme" }).click();
  await expect(page.locator("html")).toHaveClass(/dark/);
  await page.screenshot({
    path: `test-results/live-landing-dark-${info.project.name}.png`,
    fullPage: true,
  });
  await page.getByRole("button", { name: "Use light theme" }).click();
  await page.goto("/reviewer");
  expect(new URL(page.url()).origin).toBe(
    "https://sharedmind-staging.alliecatowo.workers.dev",
  );
  const secrets = JSON.parse(
    fs.readFileSync(
      process.env.SHAREDMIND_REVIEW_SECRETS ?? path.resolve(process.cwd(), "../../.sharedmind/staging-secrets.json"),
      "utf8",
    ),
  );
  await page.getByLabel("Reviewer password").fill(secrets.REVIEW_CREDENTIAL_B);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/dashboard/);
  await expect(page.getByRole("heading", { level: 1 })).toContainText(
    "Welcome",
  );
  await page.screenshot({
    path: `test-results/live-dashboard-${info.project.name}.png`,
    fullPage: true,
  });
  const statusLoaded = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/status" &&
      response.status() === 200,
  );
  await page.goto("/setup/");
  const { status } = await (await statusLoaded).json();
  await expect(
    page.getByText("SharedMind profile", { exact: true }).locator(".."),
  ).toContainText(status.profileReady ? "Active" : "Not connected");
  await expect(page.getByRole("heading", { level: 1 })).toContainText(
    "Connect your assistant",
  );
  await expect(
    page.getByRole("link", { name: "Open ChatGPT Plugins", exact: true }),
  ).toHaveAttribute("href", "https://chatgpt.com/plugins");
  await expect(
    page.getByText(`${new URL(page.url()).origin}/mcp`, { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", {
      name: "Check your ChatGPT access",
      exact: true,
    }),
  ).toBeVisible();
  await page.screenshot({
    path: `test-results/live-setup-${info.project.name}.png`,
    fullPage: true,
  });
  await page.goto("/diagnostics/");
  await expect(page.getByRole("heading", { level: 1 })).toContainText(
    "See where the signal went",
  );
  expect(errors).toEqual([]);
});

test("production public pages render with working themes and usable registration", async ({
  page,
  baseURL,
}, info) => {
  test.skip(
    !matchesOrigin(baseURL, productionOrigin),
    "Production smoke runs only on the approved production origin.",
  );
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await verifyFreshProductionLanding(page, info);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  await page.screenshot({
    path: `test-results/production-landing-${info.project.name}.png`,
    fullPage: true,
  });
  await page.getByRole("button", { name: "Use dark theme" }).click();
  await expect(page.locator("html")).toHaveClass(/dark/);
  await page.screenshot({
    path: `test-results/production-landing-dark-${info.project.name}.png`,
    fullPage: true,
  });
  await page
    .getByRole("main").getByRole("link", { name: "Open your projects", exact: true })
    .click();
  await expect(page).toHaveURL(/projects/);
  await page.getByRole("main").getByRole("link", { name: "Create an account",exact:true }).click();
  await expect(page).toHaveURL(/register/);
  await expect(page.getByLabel("Account username")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Create account with passkey" }),
  ).toBeVisible();
  expect(errors).toEqual([]);
});
