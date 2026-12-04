import { cardBridge } from '../mcp-app/card-bridge';

export function projectReviewCard(actionTool: string, origin: string) {
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Review a project update</title>
<style>
:root{font:15px/1.5 system-ui,sans-serif;color-scheme:light dark}:root[data-theme=dark]{color-scheme:dark}:root[data-theme=light]{color-scheme:light}
*{box-sizing:border-box}body{margin:0;background:Canvas;color:CanvasText;overflow-wrap:anywhere}main{padding:16px}
h1{font-size:1.16rem;margin:0}p{margin:.5rem 0}blockquote{white-space:pre-wrap;unicode-bidi:plaintext;margin:.65rem 0;padding:.3rem .8rem;border-inline-start:2px solid GrayText}
button{font:inherit;border:1px solid GrayText;border-radius:6px;background:Canvas;color:CanvasText;padding:.45rem .75rem;min-height:40px;cursor:pointer}
#publish{background:CanvasText;color:Canvas}button:disabled{opacity:.65;cursor:default}
.actions{display:flex;gap:.5rem;flex-wrap:wrap}a{color:inherit}:focus-visible{outline:2px solid currentColor;outline-offset:2px}
</style><main>
<h1>Review a project update</h1>
<section id="review" hidden>
<p id="destination"></p><p>Current and future members, their connected assistants, and anyone with an active project reader key can read this entry.</p>
<blockquote id="wording" dir="auto"></blockquote>
<div class="actions"><button id="publish" type="button">Add to project</button><button id="cancel" type="button">Keep private</button></div>
</section>
<p id="status" role="status" tabindex="-1">Opening the review…</p>
<a id="fallback" target="_blank" rel="noopener noreferrer">Open project on SharedMind</a>
</main>
<script>(() => {
  const website = ${JSON.stringify(origin)}, actionTool = ${JSON.stringify(actionTool)};
  const element = id => document.getElementById(id);
  const review = element("review"), add = element("publish"), cancel = element("cancel"), status = element("status"), link = element("fallback");
  const kinds = {brief:"Brief",decision:"Decision",task:"Task",note:"Note"};
  let item, closed = false, busy = false;
  link.href = new URL("/projects/",website).href;
  function close(message) {
    closed = true;
    review.hidden = true;
    item = null;
    element("wording").textContent = "";
    status.textContent = message;
    status.focus();
  }
  function render(result, summary=result?.structuredContent) {
    if (closed || busy) return;
    if (summary?.projectUrl) {
      try {
        const target = new URL(summary.projectUrl);
        if (target.origin === website && target.pathname === "/projects/") link.href = target.href;
      } catch {}
    }
    if (summary?.status === "website") { close("Add this entry from the project page."); return; }
    const data = result?._meta?.["sharedmind/project-update"] ?? result?.["sharedmind/project-update"];
    if (typeof data?.projectTitle !== "string" || typeof data.ownerHandle !== "string" || !Object.hasOwn(kinds,data.kind) || typeof data.text !== "string"
      || typeof data.proof !== "string" || !Number.isFinite(data.expiresAt)) return;
    if (item?.proof === data.proof) return;
    if (Date.now() >= data.expiresAt * 1000) { close("This review expired. Open a fresh review to continue."); return; }
    item = data;
    element("destination").textContent = kinds[item.kind] + " for " + item.projectTitle + " (owned by @" + item.ownerHandle + ")";
    element("wording").textContent = item.text;
    status.textContent = "";
    review.hidden = false;
  }
  cancel.addEventListener("click", event => {
    if (event.isTrusted && !busy && !closed) close("Kept private. The project did not change.");
  });
  add.addEventListener("click", async event => {
    if (!event.isTrusted || busy || closed || !item) return;
    if (Date.now() >= item.expiresAt * 1000) { close("This review expired. Open a fresh review to continue."); return; }
    busy = true;
    add.disabled = cancel.disabled = true;
    status.textContent = "Adding the entry…";
    try {
      const result = await callTool(actionTool,{proof:item.proof,text:item.text});
      if (result?.isError || typeof result?.structuredContent?.entryId !== "string") throw new Error();
      close("Added to the project.");
    } catch { close("Could not confirm publication. Check the project before trying again."); }
  });
  function onTeardown() { close(""); }
  ${cardBridge}
  setTimeout(() => { if (!item && !closed) status.textContent = "Open the project page to add your entry."; },3500);
})();</script></html>`;
}
