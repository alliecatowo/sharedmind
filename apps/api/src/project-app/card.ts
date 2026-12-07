import { cardBridge } from '../mcp-app/card-bridge';
import { projectEditClient } from './edit-review';

export function projectReviewCard(actionTool: string, origin: string) {
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Review a project update</title>
<style>
:root{font:15px/1.5 system-ui,sans-serif;color-scheme:light dark}:root[data-theme=dark]{color-scheme:dark}:root[data-theme=light]{color-scheme:light}
*{box-sizing:border-box}body{margin:0;background:Canvas;color:CanvasText;overflow-wrap:anywhere}main{padding:16px}
h1{font-size:1.16rem;margin:0}p{margin:.5rem 0}blockquote{white-space:pre-wrap;unicode-bidi:plaintext;margin:.65rem 0;padding:.3rem .8rem;border-inline-start:2px solid GrayText}
textarea{display:block;width:100%;font:inherit;padding:7px}#current,#latest{white-space:pre-wrap;unicode-bidi:plaintext}button{font:inherit;border:1px solid GrayText;border-radius:6px;background:Canvas;color:CanvasText;padding:.45rem .75rem;min-height:40px;cursor:pointer}
#publish{background:CanvasText;color:Canvas}button:disabled{opacity:.65;cursor:default}
.actions{display:flex;gap:.5rem;flex-wrap:wrap}a{color:inherit}:focus-visible{outline:2px solid currentColor;outline-offset:2px}
</style><main>
<h1 id="title">Review a project update</h1>
<section id="review" hidden>
<p id="destination"></p><p>Current and future members, their connected assistants, and anyone with an active project reader key can read this entry.</p>
<div id="comparison" hidden><p id="credit"></p><p>Current wording</p><p id="current" dir="auto"></p><p>Proposed wording</p></div>
<blockquote id="wording" dir="auto"></blockquote>
<div class="actions"><button id="publish" type="button">Add to project</button><button id="cancel" type="button">Keep private</button></div>
</section>
<section id="retry" aria-label="Review the current version" hidden><p id="latestCredit"></p><p>Current wording</p><p id="latest" dir="auto"></p>
<label for="proposal">Your proposed wording</label><textarea id="proposal" rows="3" maxlength="8000"></textarea><div class="actions">
<button id="again" type="button">Review revision</button><button id="discard" type="button">Discard proposal</button></div></section>
<p id="status" role="status" tabindex="-1">Opening the review…</p>
<a id="fallback" target="_blank" rel="noopener noreferrer">Open project on SharedMind</a>
</main>
<script>(() => {
  const website = ${JSON.stringify(origin)}, actionTool = ${JSON.stringify(actionTool)};
  const element = id => document.getElementById(id);
  const review = element("review"), add = element("publish"), cancel = element("cancel"), status = element("status"), link = element("fallback");
  const kinds = {brief:"Brief",decision:"Decision",task:"Task",note:"Note"};
  ${projectEditClient}
  let item, comparison, closed = false, busy = false, sequence = 0, retryKey;
  const consumed = new Set();
  function clearReview() {
    review.hidden = element("retry").hidden = element("comparison").hidden = true;
    item = comparison = null;
    retryKey = null;
    for (const id of ["destination","wording","credit","current","latest","latestCredit"]) element(id).textContent = "";
    element("proposal").value = "";
  }
  link.href = new URL("/projects/",website).href;
  function close(message) {
    closed = true;
    sequence++;
    clearReview();
    status.textContent = message;
    status.focus();
  }
  function render(result, summary=result?.structuredContent) {
    if (closed) return;
    if (result?.isError) {
      close("The review is unavailable. Open its source to check the current entry, or ask ChatGPT to read it again.");
      return;
    }
    if (busy) return;
    if (summary?.projectUrl) {
      try {
        const target = new URL(summary.projectUrl);
        if (target.origin === website && target.pathname === "/projects/") link.href = target.href;
      } catch {}
    }
    if (summary?.status === "website") { close("Open the project page to continue."); return; }
    const data = result?._meta?.["sharedmind/project-update"] ?? result?.["sharedmind/project-update"];
    if (typeof data?.projectTitle !== "string" || typeof data.ownerHandle !== "string" || !Object.hasOwn(kinds,data.kind) || typeof data.text !== "string"
      || typeof data.proof !== "string" || !Number.isFinite(data.expiresAt)) return;
    if (item?.proof === data.proof || consumed.has(data.proof)) return;
    const editing = data.operation === "edit";
    if (editing && (!validEdit(data) || link.href !== editSource(website,data.projectId,data.entryId))) {
      close("A current entry review is unavailable. Open its source on SharedMind.");
      return;
    }
    if (data.operation && !editing && data.operation !== "add") return;
    if (Date.now() >= data.expiresAt * 1000) { close("This review expired. Open a fresh review to continue."); return; }
    clearReview();
    item = data;
    element("title").textContent = editing ? "Review a project revision" : "Review a project update";
    element("comparison").hidden = !editing;
    if (editing) {
      element("credit").textContent = editCredit(item);
      element("current").textContent = item.previousText;
    }
    add.textContent = editing ? "Save revision" : "Add to project";
    add.disabled = cancel.disabled = false;
    element("destination").textContent = kinds[item.kind] + " for " + item.projectTitle + " (owned by @" + item.ownerHandle + ")";
    element("wording").textContent = item.text;
    status.textContent = "";
    review.hidden = false;
  }
  cancel.addEventListener("click", event => {
    if (event.isTrusted && !busy && !closed) close("Kept private. The project did not change.");
  });
  async function recover(target, proposal) {
    clearReview();
    const current = ++sequence;
    const active = () => current === sequence && !closed;
    status.textContent = "Checking the current entry…";
    let latest;
    try { latest = await readCurrentEdit(target,active); } catch { latest = null; }
    if (!active()) return;
    if (!latest) { close("The current entry could not be verified. Open its source on SharedMind to check access and wording."); return; }
    if (latest.previousText === proposal) { close("The current entry already has that wording. Open the source to check attribution."); return; }
    comparison = latest;
    element("latestCredit").textContent = editCredit(latest);
    element("latest").textContent = latest.previousText;
    element("proposal").value = proposal;
    element("retry").hidden = false;
    element("again").disabled = false;
    status.textContent = latest.expectedVersion !== target.expectedVersion
      ? "Someone revised this entry. Compare the current wording with your proposal, then review again."
      : "The change could not be confirmed. Check the current wording and review again.";
    element("proposal").focus();
  }
  element("proposal").oninput = () => { retryKey = null; };
  element("discard").onclick = event => { if (event.isTrusted && !busy) close("Proposal discarded."); };
  element("again").onclick = async event => {
    if (!event.isTrusted || busy || !comparison || closed) return;
    const target = comparison, text = element("proposal").value.trim();
    if (!text) { element("proposal").focus(); return; }
    const current = ++sequence;
    retryKey ??= "revision-" + Array.from(crypto.getRandomValues(new Uint32Array(4)), n => n.toString(16).padStart(8,"0")).join("");
    busy = element("again").disabled = element("discard").disabled = element("proposal").disabled = true;
    try {
      const result = await callTool("review_project_edit",{projectId:target.projectId,entryId:target.entryId,expectedVersion:target.expectedVersion,text,idempotencyKey:retryKey});
      if (closed || current !== sequence) return;
      const meta = result?._meta?.["sharedmind/project-update"];
      if (result?.isError || result?.structuredContent?.status !== "ready" ||
          result.structuredContent.projectUrl !== editSource(website,target.projectId,target.entryId) ||
          !matchesEdit(meta,target) || meta.text !== text || typeof meta.proof !== "string" || consumed.has(meta.proof) ||
          !(meta.expiresAt * 1000 > Date.now())) throw new Error();
      busy = false;
      render(result);
      if (item) add.focus();
    } catch { if (!closed && current === sequence) await recover(target,text); }
    finally { busy = element("again").disabled = element("discard").disabled = element("proposal").disabled = false; }
  };
  add.addEventListener("click", async event => {
    if (!event.isTrusted || busy || closed || !item) return;
    const target = item, editing = target.operation === "edit";
    consumed.add(target.proof);
    busy = add.disabled = cancel.disabled = true;
    try {
      if (Date.now() >= target.expiresAt * 1000) {
        if (editing) await recover(target,target.text);
        else close("This review expired. Open a fresh review to continue.");
        return;
      }
      status.textContent = editing ? "Saving the reviewed revision…" : "Adding the entry…";
      const result = await callTool(actionTool,{proof:target.proof,text:target.text});
      if (closed) return;
      const receipt = result?.structuredContent;
      if (result?.isError || typeof receipt?.entryId !== "string" ||
          (editing && (receipt.entryId !== target.entryId || receipt.version !== target.expectedVersion + 1))) throw new Error();
      close(editing ? "Revision saved as version " + receipt.version + "." : "Added to the project.");
    } catch {
      if (closed) return;
      if (editing) await recover(target,target.text);
      else close("Could not confirm publication. Check the project before trying again.");
    } finally { busy = false; }
  });
  function onTeardown() { close(""); }
  ${cardBridge}
  setTimeout(() => { if (!item && !comparison && !busy && !closed) status.textContent = "Open the project on SharedMind to continue."; },3500);
})();</script></html>`;
}
