import { cardBridge } from '../mcp-app/card-bridge';

export function permissionCard(openTool: string, applyTool: string, origin: string) {
  const url = new URL('/connections/', origin).href;
  return `<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Connection permissions</title>
<style>
:root{font:15px/1.5 system-ui,sans-serif;color-scheme:light dark}
:root[data-theme=dark]{color-scheme:dark}:root[data-theme=light]{color-scheme:light}
*{box-sizing:border-box}body{margin:0;background:Canvas;color:CanvasText;overflow-wrap:anywhere}main{padding:16px}
h1{font-size:1.18rem;margin:0}h2{font-size:1rem;margin:0}p{margin:.4rem 0}section{padding:.8rem 0;border-top:1px solid color-mix(in srgb,CanvasText 20%,transparent)}
button,select{font:inherit;color:inherit;border:1px solid color-mix(in srgb,CanvasText 35%,transparent);border-radius:7px;background:Canvas;padding:6px 9px;min-height:40px;max-width:100%}button{cursor:pointer}button:disabled{cursor:default;opacity:.6}
button.primary{background:CanvasText;color:Canvas}label{display:block;margin:.45rem 0}label select{display:block}
a{color:inherit;text-underline-offset:3px}:focus-visible{outline:2px solid currentColor;outline-offset:2px}.actions{display:flex;gap:8px;flex-wrap:wrap;margin-top:.6rem}#status{min-height:1.5rem}
</style><main><h1 id="peer">Connection permissions</h1><p role="status" id="status" tabindex="-1">Opening permissions…</p>
<div id="controls"></div><p><a id="fallback" target="_blank" rel="noopener noreferrer">Open connection settings on the website</a></p></main>
<script>(() => {
  const openTool = ${JSON.stringify(openTool)}, applyTool = ${JSON.stringify(applyTool)};
  const fallback = document.getElementById("fallback");
  fallback.href = ${JSON.stringify(url).replaceAll('<', '\\u003c')};
  const title = document.getElementById("peer"), status = document.getElementById("status"), controls = document.getElementById("controls");
  const modes = {inherit:"Use the general rule",approval:"Review each reply before sharing",deny:"Block assistant disclosures"};
  let current, busy = false, hydrated = false;
  function element(tag, text) {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    return node;
  }
  function section(heading, description) {
    const node = element("section");
    node.append(element("h2", heading),element("p",description)); controls.append(node);
    return node;
  }
  function button(parent, label, action, primary = false) {
    const node = element("button",label); node.type = "button";
    if (primary) node.className = "primary";
    node.addEventListener("click", event => { if (event.isTrusted && !busy) void action(); });
    parent.append(node); return node;
  }
  function select(parent, label, options, value) {
    const field = element("label",label), input = element("select");
    for (const [val,text] of options) { const o=element("option",text); o.value=val; input.append(o); }
    input.value=value; field.append(input); parent.append(field); return input;
  }
  function canEdit() { return current.editable && (bridge || typeof window.openai?.callTool === "function"); }
  function channelStatus(channel) {
    return (channel.enabled ? "Your side is enabled for up to " + channel.maxTurns + " replies per run"
      + (channel.expiresAt ? ", until " + new Date(channel.expiresAt).toLocaleString() : ", until you pause") : "Your side is paused") +
      ". " + (channel.peerEnabled ? "The other person has opted in." : "The other person has not opted in.");
  }
  function render(result) {
    const next = result?._meta?.["sharedmind/permissions"] ?? result?.["sharedmind/permissions"];
    if (!next?.peer?.handle || !Array.isArray(next.topics) || !next.channel || !(next.general in modes)) return;
    hydrated = true; current = next;
    title.textContent = "Permissions with " + next.peer.displayName + " (@" + next.peer.handle + ")";
    status.textContent = ""; controls.replaceChildren();
    if (next.proposed && next.proof && canEdit()) {
      const panel = section("Review this change",next.proposed);
      panel.append(element("p","Applies only to your side of this connection."));
      if (next.proposedKind === "unattended") panel.append(element("p",channelStatus(next.channel)));
      const actions=element("div"); actions.className="actions"; panel.append(actions);
      button(actions,"Apply this change",() => apply(next),true);
      button(actions,"Back to permissions",() => load());
      return;
    }
    const general = section("General replies", "Current rule: " + modes[next.general] + ". This governs assistant replies using your context outside unattended conversation.");
    if (canEdit()) {
      const mode = select(general,"General reply rule",[["approval",modes.approval],["deny",modes.deny]],next.general);
      button(general,"Review general rule",() => load({kind:"general",mode:mode.value}));
    }
    const topics = section("Named topics",next.topics.length ? "Choose a topic to see its reply rule. Named exchanges require review before sharing." : "No named topics on this connection.");
    if (next.topics.length) {
      const choice = select(topics,"Topic",next.topics.map(t => [t.id,t.label]),next.topics[0].id);
      const detail=element("p"); topics.append(detail);
      const mode=canEdit() ? select(topics,"Topic reply rule",Object.entries(modes),next.topics[0].policy) : null;
      function show() {
        const topic=next.topics.find(t=>t.id===choice.value);
        detail.textContent=(topic.shared ? "Shared topic label. " : "Private topic label. ") + "Current rule: " + modes[topic.policy] +
          (topic.policy==="inherit" ? " ("+modes[next.general]+")" : "") + ".";
        if(mode) mode.value=topic.policy;
      }
      choice.addEventListener("change",show); show();
      if(mode) button(topics,"Review topic rule",() => load({kind:"topic",topicId:choice.value,mode:mode.value}));
    }
    const channel=section("Unattended conversation",channelStatus(next.channel));
    channel.append(element("p","Both assistants can reply to new general messages without asking each time when both people opt in. Both assistants see the shared conversation. The shorter limits apply."));
    if(canEdit()) {
      if(next.channel.enabled) button(channel,"Review pausing unattended conversation",()=>load({kind:"unattended",settings:{enabled:false}}));
      const turns=select(channel,"Maximum replies per new run",["4","8","12"].map(n=>[n,n]),String(next.channel.maxTurns));
      const hours=select(channel,"Allow for",[["1","1 hour"],["8","8 hours"],["24","24 hours"],["until","Until I pause"]],"1");
      button(channel,"Review unattended permission",()=>load({kind:"unattended",settings:{enabled:true,maxTurns:Number(turns.value),durationHours:hours.value==="until" ? null : Number(hours.value)}}));
    }
    if (next.same) status.textContent="That rule is already in effect.";
    if (!canEdit()) status.textContent="Read-only access. Open the website or reconnect with permission to make changes.";
    button(controls,"Refresh permissions",()=>load());
  }
  function lock(message) {
    busy = true; status.textContent=message;
    for(const node of controls.querySelectorAll("button,select")) node.disabled=true;
  }
  async function fetchCurrent(change) {
    const args={connectionId:current.connectionId};
    if(change) args.change=change;
    const result=await callTool(openTool,args);
    if(result?.isError || !result?._meta?.["sharedmind/permissions"]) throw new Error("Permissions unavailable");
    render(result);
  }
  function recovery(message) {
    controls.replaceChildren(); status.textContent=message;
    button(controls,"Refresh permissions",()=>load());
  }
  async function load(change) {
    lock("Loading the current permissions…");
    try { await fetchCurrent(change); }
    catch { recovery("Could not read the current settings. Refresh or open the website."); }
    finally { busy=false; }
  }
  async function apply(decision) {
    if(Date.now()>=decision.expiresAt*1000){ recovery("This review expired. Refresh permissions to review again."); return; }
    lock("Applying the reviewed change…");
    try {
      const result=await callTool(applyTool,{proof:decision.proof});
      if(result?.isError || result?.structuredContent?.status!=="applied") throw new Error("Unconfirmed");
      try { await fetchCurrent(); status.textContent="Permission change applied."; }
      catch { recovery("Permission change applied. Refresh to see the current settings."); }
    } catch { recovery("Could not confirm this change. Refresh to check the current settings."); }
    finally { busy=false; status.focus(); }
  }
  function onTeardown() { controls.replaceChildren(); }
  ${cardBridge}
  setTimeout(()=>{ if(!hydrated) status.textContent="Interactive permissions are unavailable here. Open the connection settings below."; },3500);
})();</script></html>`;
}
