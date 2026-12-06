// Sandboxed cards supply render(result, summary) and onTeardown(). No external assets.
export function buildCardBridge(workspace = false) {
  return `
  const protocol = "2026-01-26";
  const parent = window.parent;
  const requests = new Map();
  let origin;
  let hostCapabilities = {};
  let bridge = false;
  let nextId = 2;
  function post(payload) { parent.postMessage({ jsonrpc: "2.0", ...payload }, origin && origin !== "null" ? origin : "*"); }
  function theme(value) {
    if (value === "dark" || value === "light") document.documentElement.dataset.theme = value;
  }
  function request(method, params) {
    if (!bridge) return Promise.reject(new Error("Bridge unavailable"));
    const id = nextId++;
    // A cold semantic-search worker can take 18s to return its keyword fallback.
    const timeout = method === "tools/call" && params.name === "search_project_entries" ? 23000 : 12000;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { requests.delete(id); reject(new Error("Timed out")); }, timeout);
      requests.set(id, { resolve, reject, timer });
      post({ id, method, params });
    });
  }
  function callTool(name, args) {
    if (bridge) return request("tools/call", { name, arguments: args });
    if (typeof window.openai?.callTool === "function") return window.openai.callTool(name, args);
    return Promise.reject(new Error("Bridge unavailable"));
  }
  function legacy() {
    theme(window.openai?.theme);
    const metadata = window.openai?.toolResponseMetadata;
    const result = metadata?.mcp_tool_result ?? metadata?.call_tool_result ?? { _meta: metadata };
    if (!bridge) render(result, window.openai?.toolOutput);
  }
  if (parent !== window) {
    window.addEventListener("message", (event) => {
      if (event.source !== parent || event.data?.jsonrpc !== "2.0" || (origin !== undefined && event.origin !== origin)) return;
      const message = event.data;
      if (message.id === 1 && !bridge && message.result?.protocolVersion === protocol && ${workspace ? 'message.result?.hostCapabilities' : 'message.result?.hostCapabilities?.serverTools'}) {
        origin = event.origin;
        hostCapabilities = message.result.hostCapabilities;
        bridge = true;
        theme(message.result.hostContext?.theme);
        ${workspace ? 'applyHostRoute(message.result.hostContext);' : ''}
        post({ method: "ui/notifications/initialized" });
      } else if (bridge && message.method === "ui/notifications/tool-result") {
        render(message.params);
      } else if (bridge && message.method === "ui/notifications/host-context-changed") {
        theme(message.params?.theme);
        ${workspace ? 'applyHostRoute(message.params);' : ''}
      } else if (bridge && message.method === "ui/resource-teardown") {
        onTeardown();
        if (message.id !== undefined) post({ id: message.id, result: {} });
      } else if (bridge && requests.has(message.id)) {
        const receiver = requests.get(message.id);
        requests.delete(message.id);
        clearTimeout(receiver.timer);
        if (message.error) receiver.reject(new Error("Call failed"));
        else receiver.resolve(message.result);
      }
    });
    post({ id: 1, method: "ui/initialize", params: {
      protocolVersion: protocol, appInfo: { name: "SharedMind", version: "1.0.0" }, appCapabilities: ${workspace ? '{ availableDisplayModes: ["inline", "fullscreen"] }' : '{}'},
    } });
    window.addEventListener("openai:set_globals", legacy, { passive: true });
    legacy();
    new ResizeObserver(() => {
      if (bridge) post({ method: "ui/notifications/size-changed", params: { height: document.body.scrollHeight } });
    }).observe(document.body);
  }
`;
}

export const cardBridge = buildCardBridge();
