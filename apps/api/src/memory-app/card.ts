import { cardBridge } from '../mcp-app/card-bridge';

export function memoryCard(applyTool: string, origin: string) {
  return `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Memory access</title><style>
:root{color-scheme:light dark;font:15px/1.5 system-ui,sans-serif}:root[data-theme=light]{color-scheme:light}:root[data-theme=dark]{color-scheme:dark}
*{box-sizing:border-box}body{margin:0;background:Canvas;color:CanvasText}main{padding:16px;overflow-wrap:anywhere}
h1{font-size:1.1rem;margin:0}h2{font-size:1rem;margin:12px 0 3px}p{margin:6px 0}
#wording{white-space:pre-wrap;unicode-bidi:plaintext;border-inline-start:2px solid GrayText;padding-inline-start:10px}
label{display:block;font-weight:600;margin-top:14px}select,button{font:inherit;max-width:100%;padding:8px;border-radius:6px}
select{display:block;margin:4px 0}button{cursor:pointer}button:disabled{cursor:default}a{color:inherit}#website{display:inline-block;margin-top:8px}
</style><main>
<h1>Memory access</h1>
<div id="review" hidden><h2 id="title"></h2><p id="wording"></p>
<label for="reader">Reader</label><select id="reader"></select>
<p id="effect"></p><button type="button" id="confirm" disabled>Confirm change</button></div>
<p id="status" role="status">Opening your memory…</p>
<a id="website" target="_blank" rel="noopener noreferrer">Open your memory library</a>
</main><script>(() => {
  const tool = ${JSON.stringify(applyTool)};
  const byId = id => document.getElementById(id);
  const reader = byId("reader"), confirm = byId("confirm"), status = byId("status");
  const link = byId("website");
  link.href = new URL("/memories/", ${JSON.stringify(origin)}).href;
  let detail, busy = false, hydrated = false;
  const consumed = new Set();
  function label(item) {
    return item.recipient ? item.recipient.displayName + " (@" + item.recipient.handle + ") and their connected assistant" : "Your connected assistant";
  }
  function choose() {
    const item = detail?.readers[Number(reader.value)];
    if (!item || reader.value === "") {
      confirm.disabled = true;
      byId("effect").textContent = "Choose one reader to review their access.";
      confirm.textContent = "Confirm change";
      return;
    }
    const name = label(item);
    const consequence = item.allowed
      ? "Revoking access stops future reads through this permission. Previously read wording and separate exchange attachments may still be available."
      : "Granting access makes the title and full wording above available to this reader." +
        (detail.pinned ? " This note is pinned and will also appear on the board for this reader." : "");
    byId("effect").textContent = (item.allowed ? "Access is currently on for " : "Access is currently off for ") + name + ". " + consequence;
    confirm.textContent = item.allowed ? "Revoke this reader’s access" : "Grant this reader access";
    confirm.disabled = busy || !item.proof || detail.expiresAt * 1000 <= Date.now()
      || consumed.has(item.proof) || (!bridge && typeof window.openai?.callTool !== "function");
    if (!detail.shareable && !item.allowed) byId("effect").textContent += " SharedMind blocks sharing this wording.";
  }
  function onTeardown() {
    detail = undefined;
    reader.replaceChildren();
    byId("title").textContent = "";
    byId("wording").textContent = "";
    byId("review").hidden = true;
  }
  function render(result, summary = result?.structuredContent) {
    const next = result?._meta?.["sharedmind/memory-access"] ?? result?.["sharedmind/memory-access"];
    if (!next || !Array.isArray(next.readers)) {
      if (summary?.deduplicated !== undefined) {
        hydrated = true; onTeardown();
        status.textContent = summary.deduplicated ? "This note was already saved. Review current access in your memory library." : "Your note was saved. You can review access in your memory library.";
      }
      return;
    }
    detail = next;
    hydrated = true;
    byId("title").textContent = detail.title;
    byId("wording").textContent = detail.text;
    reader.replaceChildren(new Option("Select a reader", ""));
    for (const [i,item] of detail.readers.entries()) {
      reader.add(new Option(label(item) + (item.allowed ? " · Has access" : " · No access"), String(i)));
      if (detail.selected && detail.selected === item.recipient?.id) reader.value = String(i);
    }
    byId("review").hidden = false;
    status.textContent = summary?.deduplicated === false ? "Saved privately. Close this card to keep your note private." : "";
    choose();
  }
  reader.addEventListener("change", choose);
  confirm.addEventListener("click", async event => {
    if (!event.isTrusted || busy || confirm.disabled || !detail) return;
    const item = detail.readers[Number(reader.value)];
    if (!item?.proof || consumed.has(item.proof) || detail.expiresAt * 1000 <= Date.now()) { choose(); return; }
    busy = true; reader.disabled = true; confirm.disabled = true;
    for (const entry of detail.readers) if (entry.proof) consumed.add(entry.proof);
    const message = item.allowed ? "Revoked access for " : "Granted access to ";
    status.textContent = "Updating access…";
    try {
      const response = await callTool(tool, { proof: item.proof });
      if (response?.isError || response?.structuredContent?.status !== "applied") throw new Error();
      onTeardown();
      render(response);
      status.textContent = message + label(item) + ".";
    } catch {
      onTeardown();
      status.textContent = "The change could not be confirmed. Review the current readers in your memory library.";
    } finally {
      busy = false; reader.disabled = false; if (detail) choose();
    }
  });
  ${cardBridge}
  setTimeout(() => { if (!hydrated) status.textContent = "Open your memory library to review this note’s readers."; },3500);
})();</script></html>`;
}
