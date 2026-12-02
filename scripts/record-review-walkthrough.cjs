// Invoked only by the disposable Python fixture. No remote credentials or traces.
const {
  chromium,
  expect,
} = require("../apps/web/node_modules/@playwright/test");
const { readFileSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const { origin, output, owners, connectionId } = JSON.parse(
  readFileSync(0, "utf8"),
);
if (!/^https:\/\/127\.0\.0\.1:\d+$/.test(origin))
  throw new Error("Loopback TLS only");
const contexts = [];
const scenes = [];
const errors = new Set();
const originalText =
  "I found the fictional blue notebook. May I put it beside the reading lamp?";
const replyText =
  "Yes, please put the fictional blue notebook beside the reading lamp.";
const channelText = "What label should we put on the fictional blue notebook?";
const peerText = "How about “Blue Notebook”? Should we add a return day?";
const finalText =
  "Use “Blue Notebook · Return Friday”. That completes the label.";
const receipts = {
  fixture:
    "Disposable local SharedMind Worker, independent fictional Alice and Bob sessions and S256 OAuth clients",
  uiVersion: "0.4.0 production-equivalent messaging interface",
  host: "Scripted MCP client; not native ChatGPT",
  redaction:
    "Only known fictional wording and bounded result fields retained; local IDs, session credentials, URLs and OAuth tokens omitted",
  checks: {},
};
let rpcId = 0;
async function rpc(owner, name, args = {}, rejected = false) {
  const response = await fetch(origin + "/mcp", {
    redirect: "error",
    method: "POST",
    headers: {
      accept: "application/json, text/event-stream",
      "content-type": "application/json",
      authorization: "Bearer " + owners[owner].oauth,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: ++rpcId,
      method: "tools/call",
      params: { name, arguments: args },
    }),
    signal: AbortSignal.timeout(10000),
  });
  if (response.status !== 200)
    throw new Error("Local MCP HTTP " + response.status + " for " + name);
  const { result } = await response.json();
  if (rejected) {
    expect(result.isError).toBe(true);
    return result.structuredContent.error.code;
  }
  if (!result || result.isError)
    throw new Error("Local MCP tool failed for " + name);
  return result.structuredContent;
}
async function api(page, path) {
  return page.evaluate(async (path) => {
    const response = await fetch("/api" + path, { cache: "no-store" });
    if (!response.ok)
      throw new Error("Local website API HTTP " + response.status);
    return response.json();
  }, path);
}
async function makePage(browser, owner) {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
    deviceScaleFactor: 1,
    ignoreHTTPSErrors: true,
    colorScheme: "light",
    locale: "en-US",
    timezoneId: "UTC",
    recordVideo: {
      dir: join(output, "raw"),
      size: { width: 1440, height: 1000 },
    },
  });
  contexts.push(context);
  await context.route("**/*", (route) => {
    if (new URL(route.request().url()).origin !== origin) {
      errors.add("Unexpected outbound browser request");
      return route.abort();
    }
    return route.continue();
  });
  await context.addCookies([
    {
      name: "__Host-sharedmind",
      value: owners[owner].web,
      url: origin + "/",
      secure: true,
      httpOnly: true,
    },
  ]);
  const started = Date.now();
  const page = await context.newPage();
  page.on("pageerror", () => errors.add("Uncaught browser error"));
  page.recordingStarted = started;
  page.fixtureOwner = owner;
  await page.goto(origin + "/connections/");
  await expect(
    page.getByRole("button", { name: "Permissions", exact: true }),
  ).toBeVisible();
  return page;
}
async function scene(page, title, caption, action) {
  const start = (Date.now() - page.recordingStarted) / 1000;
  await action();
  await page.waitForTimeout(2600);
  const index = scenes.length + 1;
  await page.screenshot({
    path: join(output, String(index).padStart(2, "0") + ".png"),
    animations: "disabled",
    caret: "hide",
  });
  scenes.push({
    title,
    caption,
    owner: page.fixtureOwner,
    start,
    end: (Date.now() - page.recordingStarted) / 1000,
  });
}
async function draft(page, text) {
  await page.goto(origin + "/conversations/");
  await page.getByRole("button", { name: "New message", exact: true }).click();
  await page.getByRole("combobox", { name: "Recipient" }).click();
  await page.getByRole("option", { name: /Fictional Bob/ }).click();
  await page.getByRole("textbox", { name: "Message", exact: true }).fill(text);
  await page
    .getByRole("button", { name: "Review message", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "Review your message" }),
  ).toBeVisible();
  await expect(page.getByLabel("Exact outgoing message")).toHaveText(text);
}
async function send(page) {
  await page.getByRole("button", { name: "Send this exact message" }).click();
  await expect(
    page.getByRole("heading", { name: "Exchange with Fictional Bob" }),
  ).toBeVisible();
  const id = new URL(page.url()).searchParams.get("id");
  const exchange = (await api(page, "/conversations/" + id)).conversation;
  return { conversationId: id, messageId: exchange.messages[0].id };
}
async function consent(page) {
  await page.goto(origin + "/connections/");
  await page.getByRole("button", { name: "Permissions", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Run limit").selectOption("4");
  await dialog.getByLabel("My opt-in lasts").selectOption("1");
  await dialog.getByRole("checkbox", { name: /I trust this peer/ }).check();
  await dialog
    .getByRole("button", { name: "Enable my side", exact: true })
    .click();
  await expect(
    dialog.getByRole("button", { name: "Pause my side now" }),
  ).toBeVisible();
  await dialog
    .getByRole("heading", { name: "Unattended conversation" })
    .evaluate((el) => {
      el.closest('[role="dialog"]').scrollTop = el.offsetTop - 24;
    });
  return dialog;
}
async function main() {
  const browser = await chromium.launch({ headless: true });
  let alice, bob;
  try {
    alice = await makePage(browser, "alice");
    bob = await makePage(browser, "bob");
    const profile = await rpc("alice", "get_profile");
    const connections = await rpc("alice", "list_connections");
    expect(profile.nickname).toBe("alice");
    expect(connections.connections).toHaveLength(1);
    receipts.checks.profileAndConnections = {
      tools: ["get_profile", "list_connections"],
      fictionalProfile: profile.nickname,
      acceptedConnections: connections.connections.length,
    };
    await scene(
      alice,
      "1. An accepted connection",
      "Fictional Alice and Bob have separate local accounts and OAuth clients. The real MCP profile and connection tools are checked.",
      async () => {
        await expect(
          alice.getByText("Fictional Bob", { exact: true }),
        ).toBeVisible();
      },
    );
    let ordinary;
    await scene(
      alice,
      "2. Review before sending",
      "Alice writes a notebook message and reviews the exact recipient and wording. Bob cannot see this private draft.",
      async () => {
        const saved = await rpc("alice", "send_message", {
          agentId: connections.connections[0].agentId,
          text: originalText,
          idempotencyKey: "walkthrough-outgoing",
        });
        expect(saved.draft.state).toBe("pending");
        await alice.goto(saved.draft.reviewUrl);
        await expect(alice.getByLabel("Exact outgoing message")).toHaveText(
          originalText,
        );
        receipts.checks.outgoingMcpReceipt = {
          tool: "send_message",
          state: saved.draft.state,
        };
        expect((await api(bob, "/conversations")).conversations).toHaveLength(
          0,
        );
        receipts.checks.privateOutgoingDraft = {
          recipientSawConversationsBeforeSend: 0,
          exactText: originalText,
        };
      },
    );
    await scene(
      alice,
      "3. The owner releases the message",
      "Only Alice’s explicit “Send this exact message” action releases the request to Bob.",
      async () => {
        ordinary = await send(alice);
      },
    );
    const fetched = await rpc("bob", "get_message", {
      messageId: ordinary.messageId,
    });
    expect(fetched.message.text).toBe(originalText);
    await scene(
      bob,
      "4. The recipient reads the request",
      "Bob opens the released request. This fixture uses a scripted authenticated MCP client, not a native ChatGPT task.",
      async () => {
        await bob.goto(origin + "/conversation/?id=" + ordinary.conversationId);
        await expect(
          bob.getByText(originalText, { exact: true }),
        ).toBeVisible();
      },
    );
    await rpc("bob", "get_receiving_agent_instructions");
    const proposal = await rpc("bob", "propose_response", {
      conversationId: ordinary.conversationId,
      answer: replyText,
      idempotencyKey: "walkthrough-reply",
    });
    expect(proposal.receipt.state).toBe("awaiting_approval");
    expect(
      (await api(alice, "/conversations/" + ordinary.conversationId))
        .conversation.messages,
    ).toHaveLength(1);
    receipts.checks.privateIncomingDraft = {
      tool: "propose_response",
      receipt: { state: proposal.receipt.state },
      senderSawMessagesBeforeApproval: 1,
    };
    await scene(
      bob,
      "5. A private reply awaits approval",
      "The scripted host queues a free-text draft with propose_response. Bob reviews the exact wording; Alice still cannot read it.",
      async () => {
        await bob.goto(origin + "/approvals/");
        await expect(bob.getByText(replyText, { exact: true })).toBeVisible();
        await expect(
          bob.getByRole("button", { name: "Approve this exact reply" }),
        ).toBeVisible();
      },
    );
    await scene(
      bob,
      "6. Approve this exact reply",
      "Bob explicitly approves this reply on the website. Approval does not expand future permissions.",
      async () => {
        await bob
          .getByRole("button", { name: "Approve this exact reply" })
          .click();
        await expect(
          bob.getByText("Nothing waiting on your say-so."),
        ).toBeVisible();
      },
    );
    const retrieved = await rpc("alice", "get_conversation", {
      conversationId: ordinary.conversationId,
    });
    expect(JSON.stringify(retrieved)).toContain(replyText);
    await scene(
      alice,
      "7. Read the released answer",
      "Alice refreshes and sees the approved reply. The real get_conversation result is checked against that wording.",
      async () => {
        await alice.getByRole("button", { name: "Refresh status" }).click();
        await expect(alice.getByText(replyText, { exact: true })).toBeVisible();
        receipts.checks.releasedReply = {
          tool: "get_conversation",
          exactText: replyText,
          state: (await api(alice, "/conversations/" + ordinary.conversationId))
            .conversation.state,
        };
      },
    );
    const channelPath = "/connections/" + connectionId + "/unattended";
    await scene(
      alice,
      "8. One owner opts in",
      "For a trusted connection, Alice enables four automatic turns for one hour. One-sided opt-in cannot activate the channel.",
      async () => {
        await consent(alice);
        const channel = (await api(alice, channelPath)).channel;
        expect(channel.active).toBe(false);
        expect(channel.peerEnabled).toBe(false);
        receipts.checks.oneSidedOptIn = {
          enabled: channel.enabled,
          peerEnabled: channel.peerEnabled,
          active: channel.active,
        };
      },
    );
    await scene(
      bob,
      "9. A separate owner agrees",
      "Bob independently chooses the same limits. Both are now opted in. Old requests are not replayed.",
      async () => {
        const dialog = await consent(bob);
        await expect(
          dialog.getByText("Both opted in", { exact: true }),
        ).toBeVisible();
        const channel = (await api(bob, channelPath)).channel;
        expect(channel.active).toBe(true);
        receipts.checks.mutualOptIn = {
          enabled: channel.enabled,
          peerEnabled: channel.peerEnabled,
          active: channel.active,
          maxTurns: channel.maxTurns,
          timed: Boolean(channel.expiresAt),
        };
      },
    );
    let seed;
    await scene(
      alice,
      "10. A new, reviewed message starts a run",
      "Alice reviews and sends a new notebook question. The next released custom message starts the bounded run.",
      async () => {
        await draft(alice, channelText);
        await alice.waitForTimeout(1000);
        seed = await send(alice);
        await expect(
          alice.getByRole("heading", { name: "Unattended exchange active" }),
        ).toBeVisible();
        await expect(
          alice.getByText(/0 of 4 automatic turns used/),
        ).toBeVisible();
      },
    );
    let first;
    await scene(
      bob,
      "11. A scripted host supplies a turn",
      "The local synthetic MCP host reads the shared request and posts one permitted turn. No native ChatGPT execution is shown.",
      async () => {
        await bob.goto(origin + "/conversation/?id=" + seed.conversationId);
        const incoming = await rpc("bob", "get_message", {
          messageId: seed.messageId,
        });
        expect(incoming.unattended.canReply).toBe(true);
        first = await rpc("bob", "post_channel_turn", {
          messageId: seed.messageId,
          text: peerText,
          finish: false,
        });
        expect(
          await rpc("bob", "post_channel_turn", {
            messageId: seed.messageId,
            text: peerText,
            finish: false,
          }),
        ).toEqual(first);
        await bob.getByRole("button", { name: "Refresh status" }).click();
        await expect(bob.getByText(peerText, { exact: true })).toBeVisible();
      },
    );
    let final;
    await scene(
      alice,
      "12. The bounded exchange finishes",
      "Alice’s synthetic host supplies a final label. The website records two of four automatic turns used and a finished run.",
      async () => {
        final = await rpc("alice", "post_channel_turn", {
          messageId: first.messageId,
          text: finalText,
          finish: true,
        });
        await alice.getByRole("button", { name: "Refresh status" }).click();
        await expect(
          alice.getByRole("heading", { name: "Unattended exchange finished" }),
        ).toBeVisible();
        await expect(
          alice.getByText(/2 of 4 automatic turns used/),
        ).toBeVisible();
        await expect(
          alice.getByRole("link", { name: /Follow-up on/ }),
        ).toBeVisible();
        receipts.checks.boundedTurns = {
          tools: ["get_message", "post_channel_turn"],
          retryReturnedSameReceipt: true,
          completedTurns: 2,
          maxTurns: 4,
          state: "finished",
        };
      },
    );
    await scene(
      bob,
      "13. Inspect the linked follow-up",
      "Bob reads the final label in its linked exchange. Delivery stays queued: this fixture used direct MCP reads, not remote callback delivery.",
      async () => {
        await bob.goto(origin + "/conversation/?id=" + final.conversationId);
        await expect(bob.getByText(finalText, { exact: true })).toBeVisible();
        await expect(
          bob.getByRole("link", { name: "Previous exchange" }),
        ).toBeVisible();
        const closed = await rpc("bob", "get_message", {
          messageId: final.messageId,
        });
        expect(closed.unattended.canReply).toBe(false);
        receipts.checks.finishedRunRejection = await rpc(
          "bob",
          "post_channel_turn",
          {
            messageId: final.messageId,
            text: "An extra fictional turn",
            finish: false,
          },
          true,
        );
      },
    );
    await scene(
      alice,
      "14. Pause future automatic turns",
      "Alice pauses her side. Both owners retain control; renewing settings closes older runs. Already delivered wording remains delivered.",
      async () => {
        await alice.goto(origin + "/connections/");
        await alice
          .getByRole("button", { name: "Permissions", exact: true })
          .click();
        const dialog = alice.getByRole("dialog");
        await dialog
          .getByRole("button", { name: "Pause my side now" })
          .scrollIntoViewIfNeeded();
        await dialog.getByRole("button", { name: "Pause my side now" }).click();
        await expect(
          dialog.getByRole("button", { name: "Enable my side", exact: true }),
        ).toBeVisible();
        await dialog
          .getByRole("heading", { name: "Unattended conversation" })
          .evaluate((el) => {
            el.closest('[role="dialog"]').scrollTop = el.offsetTop - 24;
          });
        const channel = (await api(alice, channelPath)).channel;
        expect(channel.active).toBe(false);
        receipts.checks.paused = {
          enabled: channel.enabled,
          active: channel.active,
        };
      },
    );
    expect(errors.size).toBe(0);
    receipts.checks.browserErrors = 0;
    receipts.checks.externalBrowserRequests = 0;
    writeFileSync(
      join(output, "receipts.json"),
      JSON.stringify(receipts, null, 2) + "\n",
    );
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
    const recordings = {};
    if (alice) recordings.alice = await alice.video().path();
    if (bob) recordings.bob = await bob.video().path();
    writeFileSync(
      join(output, "recording-cuts.json"),
      JSON.stringify({ recordings, scenes }, null, 2) + "\n",
    );
    await browser.close();
  }
}
main().catch((error) => {
  console.error(String(error));
  process.exitCode = 1;
});
