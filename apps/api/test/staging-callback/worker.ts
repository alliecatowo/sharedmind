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
    const name = new URL(request.url).pathname;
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
        data?: Record<string, unknown>;
      };
      if (!headers["x-mcp-subscription-id"])
        return new Response(null, { status: 400 });
      if (event.type === "verification" && typeof event.challenge === "string")
        return Response.json({ challenge: event.challenge });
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
