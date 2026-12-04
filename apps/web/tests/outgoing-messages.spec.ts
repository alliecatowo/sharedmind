import { expect, test, type Page } from "@playwright/test";

const parentId = "23421220-61ac-422c-82b2-824fc1c8e2a2";
const childId = "985327fb-6f2c-43f0-ac95-31dd85d63ad6";
const draftId = "d2a4ff1d-1785-4059-a2e8-ea05e1f0cb02";
const revision = "F".repeat(43);
const recent = "2026-12-01T12:00:00.000Z";
const expires = "2030-12-01T12:00:00.000Z";
const contact = { agentId: "29579562-a8c0-4010-8c11-c50d0d69730d", handle: "synthetic_sam", displayName: "Synthetic Sam" };
const wording = "The library has the book we discussed.\nI’ll bring a copy tomorrow.";
const reply = "Thank you. I’ll look for you after the reading.";
const parent = { id: parentId, peer: contact, connectionId: "fixture-connection", direction: "incoming", requestFormat: "custom",
  topic: "other", state: "queued", createdAt: recent, updatedAt: recent, expiresAt: expires,
  messages: [{ id: "request", kind: "request", text: "I’ll be at the library today.", createdAt: recent }] };

async function mocks(page: Page) {
  let body = "";
  let previous: string | null = null;
  let humanReply: string | null = null;
  let complete = false;
  const topics: {id:string;label:string;policy:string;shared:boolean}[] = [];
  let topicLabel: string|undefined;
  const actions: { path: string; payload: unknown }[] = [];
  await page.route("**/api/**", async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/auth/session") return route.fulfill({ json: { user: { id: "fixture-owner-id", username: "fixture-owner" } } });
    if (path === "/api/connections") return route.fulfill({ json: { connections: [{ ...contact, id: "fixture-connection", state: "active" }] } });
    if (path === "/api/connections/fixture-connection/topics") {
      if (route.request().method() === "POST") {
        const topic = {id:"4edaad76-11c8-4e7c-8c58-3a89c25ecc18",label:route.request().postDataJSON().label,policy:"inherit",shared:false};
        topics.push(topic);
        return route.fulfill({json:{topic}});
      }
      return route.fulfill({json:{topics}});
    }
    if (path === "/api/conversations") return route.fulfill({ json: { conversations: [parent] } });
    if (path === `/api/conversations/${parentId}`) return route.fulfill({ json: { conversation: humanReply ? {
      ...parent, state: "responded", messages: [...parent.messages, { kind: "response", id: "reply", text: humanReply, createdAt: recent }],
    } : parent } });
    if (path === `/api/conversations/${childId}`) return route.fulfill({ json: { conversation: {
      ...parent, id: childId, direction: "outgoing", previousConversationId: previous, messages: [{ id: "follow-up", kind: "request", text: body, createdAt: recent }],
    } } });
    if (path === "/api/outgoing-drafts" && route.request().method() === "POST") {
      const payload = route.request().postDataJSON();
      actions.push({ path, payload });
      body = payload.text;
      topicLabel = topics.find(topic=>topic.id===payload.topicId)?.label;
      previous = payload.previousConversationId ?? null;
      return route.fulfill({ json: { draft: { id: draftId } } });
    }
    if (path === "/api/outgoing-drafts") return route.fulfill({ json: { drafts: [] } });
    if (path === `/api/outgoing-drafts/${draftId}`) return route.fulfill({ json: { draft: {
      id: draftId, recipient: contact, topicLabel, text: body, authoring:"owner",
      reviewReasons: body.includes("biopsy") ? ["The wording may include personal health information."] : [], previousConversationId: previous, revision, expiresAt: expires,
      state: complete ? "sent" : "pending", conversationId: complete ? childId : null,
    } } });
    if (path === `/api/outgoing-drafts/${draftId}/send`) {
      actions.push({ path, payload: route.request().postDataJSON() });
      complete = true;
      return route.fulfill({ json: { conversationId: childId } });
    }
    if (path === `/api/conversations/${parentId}/owner-reply`) {
      if (route.request().method() === "POST") {
        const payload = route.request().postDataJSON();
        actions.push({ path, payload });
        humanReply = payload.text;
      }
      return route.fulfill({ json: { available: !humanReply, expectedApprovalId: null } });
    }
    if (path.endsWith("/plan")) return route.fulfill({ json: { plan: null, expiresAt: expires } });
    if (path.endsWith("/follow-ups")) return route.fulfill({ json: { conversations: [] } });
    if (path.endsWith("/recovery")) return route.fulfill({ json: { available: false } });
    return route.fulfill({ json: { attachments: [] } });
  });
  return actions;
}

test("reviews an exact statement with an accepted recipient before sending", async ({ page }) => {
  const actions = await mocks(page);
  await page.goto("/conversations/");
  await page.getByRole("button", { name: "New message", exact: true }).click();
  await page.getByLabel("Recipient", { exact: true }).click();
  await page.getByRole("option", { name: "Synthetic Sam · @synthetic_sam" }).click();
  await page.getByLabel("Message", { exact: true }).fill(wording);
  await expect(page.getByLabel("Topic", { exact: true })).toHaveValue("");
  await page.getByRole("button", { name: "Review message", exact: true }).click();
  await expect(page.getByRole("heading", { name: "To Synthetic Sam · @synthetic_sam" })).toBeVisible();
  expect(await page.getByLabel("Exact outgoing message").textContent()).toBe(wording);
  expect(actions).toEqual([{ path: "/api/outgoing-drafts", payload: { agentId: contact.agentId, text: wording, idempotencyKey: expect.any(String) } }]);
  await page.getByRole("button", { name: "Send this exact message" }).click();
  await expect(page).toHaveURL(`/conversation/?id=${childId}`);
  expect(actions.at(-1)).toEqual({ path: `/api/outgoing-drafts/${draftId}/send`, payload: { revision } });
});

test("writes a human reply in place and keeps a follow-up linked to its existing exchange", async ({ page }) => {
  const actions = await mocks(page);
  await page.goto(`/conversation/?id=${parentId}`);
  await page.getByRole("button", { name: "Write reply", exact: true }).click();
  await page.getByLabel("Your reply").fill(reply);
  await page.getByRole("button", { name: "Review reply", exact: true }).click();
  expect(await page.getByLabel("Exact reply").textContent()).toBe(reply);
  expect(actions).toHaveLength(0);
  await page.getByRole("button", { name: "Send this exact reply" }).click();
  await expect(page.getByText(reply, { exact: true })).toBeVisible();
  expect(actions[0]).toEqual({ path: `/api/conversations/${parentId}/owner-reply`,
    payload: { text: reply, idempotencyKey: expect.any(String), expectedApprovalId: null } });
  await page.getByRole("button", { name: "Write a follow-up", exact: true }).click();
  await page.getByLabel("Message", { exact: true }).fill(wording);
  await page.getByRole("button", { name: "Review message", exact: true }).click();
  await expect(page.getByRole("link", { name: "Read the original exchange" })).toHaveAttribute("href", `/conversation/?id=${parentId}`);
  expect(actions[1]).toMatchObject({ payload: { previousConversationId: parentId, agentId: contact.agentId, text: wording } });
  await page.getByRole("button", { name: "Send this exact message" }).click();
  await expect(page.getByRole("link", { name: "Previous exchange" })).toHaveAttribute("href", `/conversation/?id=${parentId}`);
});

test("refreshing an open conversation reveals a newly released follow-up", async ({ page }) => {
  await mocks(page);
  const remote = { released: false };
  await page.route(`**/api/conversations/${parentId}/follow-ups`, route => route.fulfill({
    json: { conversations: remote.released ? [{ id: childId, createdAt: recent }] : [] },
  }));
  const loaded = page.waitForResponse(url => url.url().endsWith("/follow-ups"));
  await page.goto(`/conversation/?id=${parentId}`);
  await loaded;
  await expect(page.getByRole("link", {name: /^Follow-up on/})).toHaveCount(0);
  remote.released = true;
  await page.getByRole("button", {name: "Refresh status"}).click();
  await expect(page.getByRole("link", {name: /^Follow-up on/})).toHaveAttribute("href", `/conversation/?id=${childId}`);
});

test("creates a reusable topic and reviews a sensitive message and its shared label", async ({page}) => {
  const actions = await mocks(page);
  await page.goto("/conversations/");
  await page.getByRole("button",{name:"New message",exact:true}).click();
  await page.getByLabel("Recipient",{exact:true}).click();
  await page.getByRole("option",{name:"Synthetic Sam · @synthetic_sam"}).click();
  await page.getByText("Create a topic",{exact:true}).click();
  await page.getByLabel("New topic name").fill("Friday pickup");
  await page.getByRole("button",{name:"Create topic",exact:true}).click();
  await expect(page.getByLabel("Topic",{exact:true})).toHaveValue("4edaad76-11c8-4e7c-8c58-3a89c25ecc18");
  await page.getByLabel("Message",{exact:true}).fill("I have a biopsy on Friday. Can you pick me up?");
  await page.getByRole("button",{name:"Review message",exact:true}).click();
  await expect(page.getByText("Shared topic · Friday pickup")).toBeVisible();
  await expect(page.getByText("The wording may include personal health information.")).toBeVisible();
  expect(actions).toMatchObject([{path:"/api/outgoing-drafts",payload:{topicId:"4edaad76-11c8-4e7c-8c58-3a89c25ecc18"}}]);
});
