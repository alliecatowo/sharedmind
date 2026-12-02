// Kept as one self-contained resource so the sandbox requests no assets.
export function approvalCard(decideTool: string, websiteOrigin: string) {
  return `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Review SharedMind messages</title>
<style>
:root{color-scheme:light;--line:#17182129;--muted:#414455;--accent:#29264b;--accent-text:#fff;font:15px/1.5 system-ui,sans-serif}
:root[data-theme=dark]{color-scheme:dark;--line:#ffffff39;--muted:#c8c9d5;--accent:#dcd5ff;--accent-text:#211b35}
@media(prefers-color-scheme:dark){:root:not([data-theme=light]){color-scheme:dark;--line:#ffffff39;--muted:#c8c9d5;--accent:#dcd5ff;--accent-text:#211b35}}
*{box-sizing:border-box}
body{margin:0;background:Canvas;color:CanvasText;overflow-wrap:anywhere}
main{padding:16px}
h1{font-size:1.16rem;margin:0;font-weight:650} h2{font-size:1rem;margin:0 0 6px;font-weight:600}
p{margin:.35rem 0}.secondary{color:var(--muted)}
ul{margin:.8rem 0;padding:0;list-style:none;display:grid;gap:.7rem}
li{border:1px solid var(--line);border-radius:10px;padding:12px}
.preview{white-space:pre-wrap;unicode-bidi:plaintext;margin:.6rem 0 1rem;border-inline-start:2px solid var(--line);padding-inline-start:10px}
.actions{display:flex;flex-wrap:wrap;gap:8px}
button{font:inherit;border:1px solid var(--line);background:transparent;color:inherit;border-radius:8px;padding:7px 11px;min-height:40px;cursor:pointer}
button:disabled{opacity:.65;cursor:default}.send{background:var(--accent);color:var(--accent-text)}
button:focus-visible,a:focus-visible{outline:2px solid currentColor;outline-offset:3px}
a{color:inherit;text-underline-offset:3px}
</style>
<main aria-labelledby="title">
<h1 id="title">Review private messages</h1>
<p class="secondary">Check the wording and recipient before you send.</p>
<p id="status" class="secondary" role="status">Opening your reviews…</p>
<ul id="items" aria-label="Messages awaiting your decision"></ul>
<p><a id="website" target="_blank" rel="noopener noreferrer" hidden>Open Approvals on the website</a></p>
<p><a id="outgoing" target="_blank" rel="noopener noreferrer" hidden>Open outgoing drafts on the website</a></p>
</main>
<script>
(() => {
  const protocol = "2026-01-26";
  const parent = window.parent;
  const decideTool = ${JSON.stringify(decideTool)};
  const websiteOrigin = ${JSON.stringify(websiteOrigin)};
  const list = document.getElementById("items");
  const status = document.getElementById("status");
  const website = document.getElementById("website");
  const outgoing = document.getElementById("outgoing");
  const dismissed = new Set();
  const pending = new Map();
  const requests = new Map();
  let origin;
  let bridge = false;
  let nextId = 2;
  let hydrated = false;
  function post(payload) { parent.postMessage({ jsonrpc: "2.0", ...payload }, origin && origin !== "null" ? origin : "*"); }
  function theme(value) {
    if (value === "dark" || value === "light") document.documentElement.dataset.theme = value;
  }
  function request(method, params) {
    if (!bridge) return Promise.reject(new Error("Bridge unavailable"));
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { requests.delete(id); reject(new Error("Timed out")); }, 12000);
      requests.set(id, { resolve, reject, timer });
      post({ id, method, params });
    });
  }
  function dataFrom(result) {
    return result?._meta?.["sharedmind/review"] ?? result?.["sharedmind/review"];
  }
  function fallback(link, url, pathname) {
    if (typeof url !== "string") return;
    try {
      const target = new URL(url);
      if (target.origin === websiteOrigin && target.pathname === pathname && !target.search && !target.hash) {
        link.href = target.href;
        link.hidden = false;
      }
    } catch { /* keep fallback hidden for invalid details */ }
  }
  function call(proof) {
    const args = { proof };
    if (bridge) return request("tools/call", { name: decideTool, arguments: args });
    if (typeof window.openai?.callTool === "function") return window.openai.callTool(decideTool, args);
    return Promise.reject(new Error("Bridge unavailable"));
  }
  function render(result, summary = result?.structuredContent) {
    const data = dataFrom(result);
    fallback(website, summary?.reviewUrl, "/approvals/");
    fallback(outgoing, summary?.outgoingReviewUrl, "/compose/");
    if (!Array.isArray(data?.items)) return;
    hydrated = true;
    list.replaceChildren();
    let visible = 0;
    for (const item of data.items.slice(0, 10)) {
      if (typeof item?.id !== "string" || typeof item.proof !== "string" || typeof item.text !== "string"
          || typeof item.peer?.handle !== "string" || typeof item.peer?.displayName !== "string"
          || !Number.isFinite(item.expiresAt) || dismissed.has(item.id) || pending.has(item.id)) continue;
      if (item.kind !== "reply" && item.kind !== "outgoing") continue;
      const article = document.createElement("li");
      const title = document.createElement("h2");
      title.textContent = item.kind === "reply" ? "Reply" : "New message";
      const audience = document.createElement("p");
      audience.className = "secondary";
      audience.textContent = "To " + item.peer.displayName + " (@" + item.peer.handle + ")";
      const preview = document.createElement("p");
      preview.className = "preview";
      preview.textContent = item.text;
      const actions = document.createElement("div");
      actions.className = "actions";
      const send = document.createElement("button");
      send.type = "button";
      send.className = "send";
      send.textContent = "Send this wording";
      send.setAttribute("aria-label", "Send this wording to @" + item.peer.handle);
      const keep = document.createElement("button");
      keep.type = "button";
      keep.textContent = "Keep private";
      keep.setAttribute("aria-label", "Keep private · Message to @" + item.peer.handle);
      const expires = () => item.expiresAt * 1000 <= Date.now();
      send.disabled = expires() || (!bridge && typeof window.openai?.callTool !== "function");
      send.addEventListener("click", async (event) => {
        if (!event.isTrusted || send.disabled || pending.has(item.id) || dismissed.has(item.id)) return;
        if (expires()) {
          send.disabled = true;
          status.textContent = "This review expired. Open a fresh card.";
          return;
        }
        send.disabled = true;
        keep.disabled = true;
        pending.set(item.id, true);
        status.textContent = "Sending the reviewed message…";
        try {
          const value = await call(item.proof);
          if (value?.isError || value?.structuredContent?.status !== "sent") throw new Error("Send unconfirmed");
          status.textContent = "Message sent to @" + item.peer.handle + ".";
        } catch {
          status.textContent = "Send could not be confirmed. Check Approvals or the exchange before trying again.";
        } finally {
          pending.delete(item.id);
          dismissed.add(item.id);
          article.remove();
          status.focus();
        }
      });
      keep.addEventListener("click", (event) => {
        if (!event.isTrusted || keep.disabled) return;
        dismissed.add(item.id);
        article.remove();
        status.textContent = "Kept private. The draft is still available in SharedMind Approvals.";
        status.focus();
      });
      actions.append(send, keep);
      article.append(title, audience, preview, actions);
      list.append(article);
      visible++;
    }
    status.textContent = visible ? "" : "No current drafts on this card.";
  }
  function legacy() {
    theme(window.openai?.theme);
    const metadata = window.openai?.toolResponseMetadata;
    const result = metadata?.mcp_tool_result ?? metadata?.call_tool_result ?? { _meta: metadata };
    if (!bridge) render(result, window.openai?.toolOutput);
  }
  status.setAttribute("tabindex", "-1");
  if (parent !== window) {
    window.addEventListener("message", (event) => {
      if (event.source !== parent || event.data?.jsonrpc !== "2.0" || (origin !== undefined && event.origin !== origin)) return;
      const message = event.data;
      if (message.id === 1 && !bridge && message.result?.protocolVersion === protocol && message.result?.hostCapabilities?.serverTools) {
        origin = event.origin;
        bridge = true;
        theme(message.result.hostContext?.theme);
        post({ method: "ui/notifications/initialized" });
      } else if (bridge && message.method === "ui/notifications/tool-result") {
        render(message.params);
      } else if (bridge && message.method === "ui/notifications/host-context-changed") {
        theme(message.params?.theme);
      } else if (bridge && message.method === "ui/resource-teardown") {
        list.replaceChildren();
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
      protocolVersion: protocol, appInfo: { name: "SharedMind review", version: "1.0.0" }, appCapabilities: {},
    } });
    window.addEventListener("openai:set_globals", legacy, { passive: true });
    legacy();
    new ResizeObserver(() => {
      if (bridge) post({ method: "ui/notifications/size-changed", params: { height: document.body.scrollHeight } });
    }).observe(document.body);
  }
  for (const link of [website, outgoing]) link.addEventListener("click", (event) => {
    if (event.isTrusted && typeof window.openai?.openExternal === "function") {
      event.preventDefault();
      window.openai.openExternal({ href: link.href, redirectUrl: false });
    }
  });
  setTimeout(() => {
    if (!hydrated) status.textContent = "Interactive reviews are unavailable here. Open SharedMind Approvals on the website.";
  }, 3500);
})();
</script>
</html>`;
}
