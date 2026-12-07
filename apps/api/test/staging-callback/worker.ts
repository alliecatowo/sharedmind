import { Webhook } from "standardwebhooks";
import { handleNoAuthControl } from "./control";

interface Fixture {
  ENABLE_PUBLIC_CONNECTION_CONTROL?: string;
  CALLBACK_A: string;
  CALLBACK_B: string;
}

// A protocol test receiver. It verifies genuine network requests and acknowledges
// opaque events. Only a human-operated ChatGPT Work task can prove native execution.
export default {
  async fetch(request: Request, env: Fixture) {
    const url = new URL(request.url);
    const name = url.pathname;
    if (name === "/control/mcp") {
      return env.ENABLE_PUBLIC_CONNECTION_CONTROL === "true"
        ? handleNoAuthControl(request)
        : new Response(null, { status: 404 });
    }
    const secret =
      name === "/a" ? env.CALLBACK_A : name === "/b" ? env.CALLBACK_B : null;
    if (!secret || request.method !== "POST")
      return new Response(null, { status: 404 });
    const body = await request.text();
    if (body.length > 8192) return new Response(null, { status: 413 });
    const headers = Object.fromEntries(request.headers);
    try {
      const event = new Webhook(secret).verify(body, headers) as {
        type?: string;
        challenge?: string;
        eventId?: string;
        name?: string;
        cursor?: unknown;
        timestamp?: unknown;
        data?: Record<string, unknown>;
      };
      if (!headers["x-mcp-subscription-id"])
        return new Response(null, { status: 400 });
      if (event.type === "verification" && typeof event.challenge === "string")
        return Response.json({ challenge: event.challenge });
      if (event.name === "project.changed") {
        // A 204 independently confirms this exact synthetic project and revision
        // with no content in the signed envelope. The fixture stores no receipts.
        const project = url.searchParams.get("project");
        const revision = event.data?.revision;
        const valid = typeof event.eventId === "string" && event.eventId === headers["webhook-id"] &&
          Object.keys(event).sort().join(",") === "cursor,data,eventId,name,timestamp" &&
          event.cursor === null && typeof event.timestamp === "string" && Number.isFinite(Date.parse(event.timestamp)) &&
          project !== null && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(project) &&
          event.data?.project_id === project && Object.keys(event.data).sort().join(",") === "project_id,revision" &&
          typeof revision === "number" && Number.isSafeInteger(revision) && revision > 0 &&
          String(revision) === url.searchParams.get("revision");
        return new Response(null, { status: valid ? 204 : 400 });
      }
      if (
        event.eventId !== headers["webhook-id"] ||
        !["message.received", "response.received"].includes(event.name ?? "") ||
        !event.data ||
        Object.keys(event.data).sort().join(",") !==
          "conversation_id,message_id"
      )
        return new Response(null, { status: 400 });
      return new Response(null, { status: 204 });
    } catch {
      return new Response(null, { status: 401 });
    }
  },
};
