import { afterEach, describe, expect, it, vi } from "vitest";
import { Webhook } from "standardwebhooks";
import receiver from "./worker";

const key = `whsec_${Buffer.alloc(32, 7).toString("base64")}`;
const callbackEnv = { CALLBACK_A: key, CALLBACK_B: key };
const controlEnv = {
  ENABLE_PUBLIC_CONNECTION_CONTROL: "true",
  get CALLBACK_A(): string {
    throw new Error("Control accessed private callback A");
  },
  get CALLBACK_B(): string {
    throw new Error("Control accessed private callback B");
  },
};
function request(method: string, params: object = {}) {
  return new Request("https://fixture.invalid/control/mcp", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
}
afterEach(() => vi.restoreAllMocks());
describe("isolated no-auth staging control", () => {
  it("advertises one harmless read-only tool without reading private bindings", async () => {
    const initialized = await receiver.fetch(
      request("initialize", {
        protocolVersion: "2025-11-25",
        capabilities: {},
        clientInfo: { name: "control-test", version: "0.1" },
      }),
      controlEnv,
    );
    expect(initialized.status).toBe(200);
    expect((await initialized.json()).result.capabilities).toEqual({
      tools: {},
    });
    const response = await receiver.fetch(request("tools/list"), controlEnv);
    const { result } = await response.json();
    expect(result.tools).toHaveLength(1);
    expect(result.tools[0]).toMatchObject({
      name: "connection_check",
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: false,
      },
      securitySchemes: [{ type: "noauth" }],
    });
    expect(response.headers.get("cache-control")).toBe("no-store");
  });
  it("generates fresh receipts and logs only those generated values", async () => {
    const logs = vi.spyOn(console, "info").mockImplementation(() => {});
    const a = await (
      await receiver.fetch(
        request("tools/call", { name: "connection_check", arguments: {} }),
        controlEnv,
      )
    ).json();
    const b = await (
      await receiver.fetch(
        request("tools/call", { name: "connection_check", arguments: {} }),
        controlEnv,
      )
    ).json();
    expect(a.result.structuredContent.receiptId).not.toBe(
      b.result.structuredContent.receiptId,
    );
    expect(Object.keys(a.result.structuredContent).sort()).toEqual([
      "receiptId",
      "timestamp",
    ]);
    expect(logs.mock.calls).toEqual([
      ["sharedmind.control.receipt", a.result.structuredContent],
      ["sharedmind.control.receipt", b.result.structuredContent],
    ]);
    expect(JSON.parse(a.result.content[0].text)).toEqual(
      a.result.structuredContent,
    );
  });
  it("rejects arguments and unknown tools; fixture flag disables the route", async () => {
    const logs = vi.spyOn(console, "info").mockImplementation(() => {});
    for (const params of [
      { name: "get_profile", arguments: {} },
      { name: "connection_check", arguments: { account: "anything" } },
    ]) {
      const response = await receiver.fetch(
        request("tools/call", params),
        controlEnv,
      );
      expect((await response.json()).error.code).toBe(-32602);
    }
    expect(logs).not.toHaveBeenCalled();
    expect(
      (await receiver.fetch(request("tools/list"), callbackEnv)).status,
    ).toBe(404);
  });
  it("preserves both signed callback verification routes", async () => {
    const now = new Date();
    for (const route of ["a", "b"]) {
      const body = JSON.stringify({
        type: "verification",
        challenge: crypto.randomUUID(),
      });
      const id = `verification_${crypto.randomUUID()}`;
      const response = await receiver.fetch(
        new Request(`https://fixture.invalid/${route}`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "webhook-id": id,
            "webhook-timestamp": String(Math.floor(now.getTime() / 1000)),
            "webhook-signature": new Webhook(key).sign(id, now, body),
            "x-mcp-subscription-id": "synthetic-control-regression",
          },
          body,
        }),
        callbackEnv,
      );
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        challenge: JSON.parse(body).challenge,
      });
    }
  });
  it("acknowledges only a signed project envelope at the exact requested revision", async () => {
    const project = crypto.randomUUID();
    const url = `https://fixture.invalid/a?project=${project}&revision=4`;
    const now = new Date();
    const event = { eventId: crypto.randomUUID(), name: "project.changed", timestamp: now.toISOString(), cursor: null,
      data: { project_id: project, revision: 4 } };
    async function send(payload: unknown, to = url, signed = true) {
      const body = JSON.stringify(payload);
      return receiver.fetch(new Request(to, { method: "POST", body, headers: {
        "x-mcp-subscription-id": "synthetic-project-regression", "webhook-id": event.eventId,
        "webhook-timestamp": String(Math.floor(now.getTime() / 1000)),
        "webhook-signature": signed ? new Webhook(key).sign(event.eventId, now, body) : "invalid",
      } }), callbackEnv);
    }
    expect((await send(event)).status).toBe(204);
    expect((await send(event, url, false)).status).toBe(401);
    expect((await send(event, url.replace(project, crypto.randomUUID()))).status).toBe(400);
    expect((await send(event, url.replace("revision=4", "revision=5"))).status).toBe(400);
    expect((await send({ ...event, text: "unexpected" })).status).toBe(400);
    expect((await send({ ...event, data: { ...event.data, text: "unexpected" } })).status).toBe(400);
  });
});
