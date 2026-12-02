import { readFileSync } from "node:fs";
import {
  expect, test, type APIResponse, type BrowserContext, type Page, type Response,
} from "@playwright/test";

const staging = "https://sharedmind-staging.alliecatowo.workers.dev";
const mode = process.env.SHAREDMIND_PLAN_PROBE;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const versionHeader = "x-sharedmind-version";
test.use({ trace: "off", screenshot: "off", video: "off", timezoneId: "America/New_York" });
test.skip(mode !== "discover" && mode !== "prove", "Requires explicit opt-in for the dedicated staging plan probe.");

type Owner = "probe-alpha" | "probe-beta";
type Profile = { userId: string; agentId: string };
type Summary = { id: string; connectionId: string | null; state: string; peer: { agentId: string } };
type Plan = { revision: string; title: string; wording: string; timing: object | null; state: string };
type Status = { plan: Plan | null; expiresAt: string };

function required(name: string) {
  const value = process.env[name];
  if (!value) throw new Error("Missing probe setting " + name + ".");
  return value;
}

function verify(response: APIResponse | Response, version: string, step: string, allowed = [200]) {
  if (response.headers()[versionHeader] !== version || !allowed.includes(response.status())) {
    throw new Error(step + " returned HTTP " + response.status() + " or an unexpected Worker version.");
  }
}

async function json<T>(response: APIResponse | Response) {
  try {
    return await response.json() as T;
  } catch {
    throw new Error("The staging probe expected a JSON response.");
  }
}

async function get<T>(page: Page, url: string, version: string, step: string) {
  const response = await page.request.get(staging + url, { maxRedirects: 0 });
  verify(response, version, step);
  return await json<T>(response);
}

async function signIn(page: Page, actor: Owner, credential: string, version: string) {
  // Test failures report only the operation, never the credential or request context.
  let response: APIResponse;
  try {
    response = await page.request.post(staging + "/reviewer", {
      form: { credential }, headers: { Origin: staging }, maxRedirects: 0,
    });
  } catch {
    throw new Error("The staging website sign-in request failed.");
  }
  verify(response, version, "Dedicated probe sign-in", [303]);
  const session = await get<{ user: { id: string } | null }>(page, "/api/auth/session", version, "Probe session");
  if (session.user?.id !== actor) throw new Error("The session is outside the dedicated probe identities.");
  const { profile } = await get<{ profile: Profile }>(page, "/api/profile", version, "Probe profile");
  if (profile?.userId !== actor || !uuid.test(profile?.agentId)) throw new Error("The dedicated probe profile is unavailable.");
  return profile;
}

async function signOut(context: BrowserContext, version: string) {
  try {
    const response = await context.request.post(staging + "/api/auth/logout", {
      headers: { Origin: staging }, data: {}, maxRedirects: 0,
    });
    verify(response, version, "Probe session cleanup");
  } finally {
    await context.close();
  }
}

async function findCandidate(a: Page, b: Page, alpha: Profile, beta: Profile, version: string, exact?: string) {
  const [{ conversations: first }, { conversations: second }] = await Promise.all([
    get<{ conversations: Summary[] }>(a, "/api/conversations", version, "Alpha exchange list"),
    get<{ conversations: Summary[] }>(b, "/api/conversations", version, "Beta exchange list"),
  ]);
  const candidates = first.filter(row => row.state === "responded" && row.connectionId && row.peer.agentId === beta.agentId
    && uuid.test(row.id) && (!exact || row.id === exact)
    && second.some(peer => peer.id === row.id && peer.state === "responded" && peer.connectionId === row.connectionId && peer.peer.agentId === alpha.agentId));
  for (const candidate of candidates) {
    const { connection } = await get<{ connection: { state: string; agentId: string } }>(
      a, "/api/connections/" + candidate.connectionId, version, "Candidate accepted connection",
    );
    if (connection.state !== "active" || connection.agentId !== beta.agentId) continue;
    const id = candidate.id;
    const [shown, seen] = await Promise.all([a, b].map(page =>
      get<{ conversation: Summary & { messages: { kind: string }[] } }>(page, "/api/conversations/" + id, version, "Candidate released exchange")));
    if (![shown, seen].every(view => view?.conversation.id === id && view.conversation.messages.some(message => message.kind === "response"))) continue;
    const path = "/api/conversations/" + id + "/plan";
    const reads = await Promise.all([a, b].map(page => page.request.get(staging + path, { maxRedirects: 0 })));
    for (const response of reads) verify(response, version, "Candidate plan lookup", mode === "discover" ? [200, 404] : [200]);
    if (reads.every(response => response.status() === 404)) {
      const priorRelease = await Promise.all(reads.map(async response => (await json<{ error: unknown }>(response)).error === "Unknown API route."));
      if (priorRelease.every(Boolean)) return { id, emptyVerified: false };
    }
    if (reads.every(response => response.status() === 200)) {
      const statuses = await Promise.all(reads.map(response => json<Status>(response)));
      if (statuses.every(result => result.plan === null && Date.parse(result.expiresAt) > Date.now())) {
        return { id, emptyVerified: true };
      }
    }
  }
  throw new Error("No eligible existing synthetic exchange with an empty plan was found.");
}

async function browserProof(a: Page, b: Page, id: string, version: string) {
  const path = "/api/conversations/" + id + "/plan";
  const card = (page: Page) => page.getByRole("region", { name: "Plan for this exchange" });
  async function visit(page: Page) {
    const data = page.waitForResponse(response => new URL(response.url()).origin === staging
      && new URL(response.url()).pathname === path && response.request().method() === "GET");
    const response = await page.goto(staging + "/conversation/?id=" + id);
    if (!response) throw new Error("The selected staging exchange did not load.");
    verify(response, version, "Staging exchange page");
    const loaded = await data;
    verify(loaded, version, "Browser plan read");
    return await json<Status>(loaded);
  }
  async function post(page: Page, route: string, label: string) {
    const received = page.waitForResponse(response => new URL(response.url()).origin === staging
      && new URL(response.url()).pathname === route && response.request().method() === "POST");
    await card(page).getByRole("button", { name: label, exact: true }).click();
    const result = await received;
    verify(result, version, "Browser plan action");
    return await json<Status>(result);
  }

  const first = await Promise.all([visit(a), visit(b)]);
  expect(first.every(result => result.plan === null)).toBe(true);
  const title = "Fictional cross-owner paper plan";
  const wording = "Bring one notebook to the imaginary trailhead.";
  const timing = {
    startsAt: "2027-11-07T06:30:00.000Z", timeZone: "America/New_York",
    localDateTime: "2027-11-07T01:30", utcOffsetSeconds: -18_000,
  };
  await card(a).getByRole("button", { name: "Propose a plan" }).click();
  await card(a).getByLabel("Plan title").fill(title);
  await card(a).getByLabel("Plan wording").fill(wording);
  await card(a).getByLabel("Date and time (optional)").fill(timing.localDateTime);
  await card(a).getByRole("button", { name: "Review plan", exact: true }).click();
  await card(a).getByRole("radio", { name: /1:30 AM EST/ }).check();
  await expect(card(a).getByText(wording, { exact: true })).toBeVisible();
  await expect(card(a).getByText(/1:30 AM UTC−05:00/)).toBeVisible();
  await expect(card(b).getByText(wording, { exact: true })).toHaveCount(0);
  const reviewed = await visit(b);
  expect(reviewed.plan === null).toBe(true);

  const proposed = await post(a, path, "Share reviewed plan");
  const sameWording = (plan: Plan | null) => Boolean(plan && plan.title === title && plan.wording === wording);
  expect(sameWording(proposed.plan)).toBe(true);
  expect(proposed.plan?.timing).toEqual(timing);
  expect(proposed.plan?.state).toBe("proposed");
  await expect(card(a).getByRole("button", { name: "Confirm exact plan" })).toHaveCount(0);
  const peerCopy = await visit(b);
  expect(sameWording(peerCopy.plan)).toBe(true);
  expect(peerCopy.plan?.revision).toBe(proposed.plan?.revision);
  expect(peerCopy.plan?.state).toBe("proposed");
  expect(peerCopy.plan?.timing).toEqual(timing);
  await expect(card(b).getByText(wording, { exact: true })).toBeVisible();
  const confirmed = await post(b, path + "/action", "Confirm exact plan");
  expect(confirmed.plan?.revision).toBe(proposed.plan?.revision);
  expect(confirmed.plan?.state).toBe("confirmed");
  expect((await visit(a)).plan?.state).toBe("confirmed");
  await expect(card(a).getByText(/Confirmed by/)).toBeVisible();
  const withdrawn = await post(a, path + "/action", "Withdraw plan");
  expect(withdrawn.plan?.revision).toBe(proposed.plan?.revision);
  expect(withdrawn.plan?.state).toBe("withdrawn");
  expect((await visit(b)).plan?.state).toBe("withdrawn");
  console.log("Two dedicated staging owners reviewed one exact plan, confirmed its revision, and saw its withdrawal.");
}

test("use only an existing dedicated synthetic exchange for the staging plan proof", async ({ browser }, info) => {
  const version = required("SHAREDMIND_EXPECTED_WORKER_VERSION");
  if (!uuid.test(version)) throw new Error("Use an exact staging Worker version UUID.");
  const explicit = mode === "prove" ? required("SHAREDMIND_PLAN_EXCHANGE_ID") : undefined;
  if (explicit && !uuid.test(explicit)) throw new Error("Use an exact verified synthetic exchange UUID.");
  const { viewport, isMobile, hasTouch, deviceScaleFactor, userAgent } = info.project.use;
  const device = { viewport, isMobile, hasTouch, deviceScaleFactor, userAgent, timezoneId: "America/New_York" };
  const contexts = await Promise.all([browser.newContext(device), browser.newContext(device)]);
  const [a, b] = await Promise.all(contexts.map(context => context.newPage()));
  let attemptedSessions = false;
  try {
    await get(a!, "/health", version, "Staging preflight");
    let credentials: Record<string, string>;
    try {
      credentials = JSON.parse(readFileSync(required("SHAREDMIND_PROBE_CREDENTIALS_FILE"), "utf8"));
    } catch {
      throw new Error("Unable to read the private staging probe credential file.");
    }
    const aCredential = credentials.PROBE_CREDENTIAL_A;
    const bCredential = credentials.PROBE_CREDENTIAL_B;
    if (!aCredential || !bCredential) throw new Error("Both dedicated probe credentials are needed.");
    attemptedSessions = true;
    const [alpha, beta] = await Promise.all([
      signIn(a!, "probe-alpha", aCredential, version), signIn(b!, "probe-beta", bCredential, version),
    ]);
    const candidate = await findCandidate(a!, b!, alpha, beta, version, explicit);
    if (mode === "discover") {
      console.log("Eligible existing synthetic exchange " + candidate.id + ". "
        + (candidate.emptyVerified ? "Both owners verified an empty plan." : "Plan route is not deployed on this Worker."));
    } else {
      if (!candidate.emptyVerified) throw new Error("Confirm an empty plan on the selected deployment before proving it.");
      await browserProof(a!, b!, candidate.id, version);
    }
  } finally {
    const cleanup = await Promise.allSettled(contexts.map(context => attemptedSessions ? signOut(context, version) : context.close()));
    if (cleanup.some(result => result.status === "rejected")) {
      console.warn("One staging probe session could not be closed by the cleanup step.");
    }
  }
});
