import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  McpError,
  type Tool,
} from "@modelcontextprotocol/sdk/types.js";

const tool: Tool & { securitySchemes: { type: "noauth" }[] } = {
  name: "connection_check",
  title: "Connection check",
  description:
    "Returns a newly generated harmless random receipt and server timestamp. This temporary public connection check has no access to accounts, memory, messages, stored data, or external services.",
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
  outputSchema: {
    type: "object",
    properties: {
      receiptId: { type: "string", format: "uuid" },
      timestamp: { type: "string", format: "date-time" },
    },
    required: ["receiptId", "timestamp"],
    additionalProperties: false,
  },
  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: false,
  },
  securitySchemes: [{ type: "noauth" }],
  _meta: { securitySchemes: [{ type: "noauth" }] },
};

/** Isolated reference MCP handler: deliberately accepts no Worker bindings. */
export async function handleNoAuthControl(request: Request): Promise<Response> {
  const server = new Server(
    { name: "sharedmind-public-connection-control", version: "0.1.0" },
    { capabilities: { tools: {} } },
  );
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: [tool],
  }));
  server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
    if (
      params.name !== "connection_check" ||
      Object.keys(params.arguments ?? {}).length !== 0
    ) {
      throw new McpError(
        -32602,
        "Only connection_check with empty arguments is supported.",
      );
    }
    const receipt = {
      receiptId: crypto.randomUUID(),
      timestamp: new Date().toISOString(),
    };
    // Only server-generated harmless values are logged. Never request metadata,
    // arguments, headers, credentials, account information, or callback bodies.
    console.info("sharedmind.control.receipt", receipt);
    return {
      content: [{ type: "text", text: JSON.stringify(receipt) }],
      structuredContent: receipt,
    };
  });
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
    maxRequestBodySize: 8192,
  });
  try {
    await server.connect(transport);
    const response = await transport.handleRequest(request);
    const headers = new Headers(response.headers);
    headers.set("Cache-Control", "no-store");
    headers.set("X-Robots-Tag", "noindex, nofollow");
    headers.set("X-Content-Type-Options", "nosniff");
    return new Response(response.body, {
      status: response.status,
      headers,
    });
  } finally {
    await server.close();
  }
}
