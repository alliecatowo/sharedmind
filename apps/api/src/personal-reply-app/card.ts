import { cardBridge } from '../mcp-app/card-bridge';

export function personalReplyCard(actionTool: string, origin: string) {
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Write a personal reply</title><style>
:root{font:15px/1.5 system-ui,sans-serif;color-scheme:light dark}:root[data-theme=dark]{color-scheme:dark}:root[data-theme=light]{color-scheme:light}
*{box-sizing:border-box}body{margin:0;background:Canvas;color:CanvasText;overflow-wrap:anywhere}main{padding:16px}h1{font-size:1.15rem;margin:0}h2{font-size:1rem}p{margin:.5rem 0}
blockquote{margin:.5rem 0 1rem;padding-inline-start:10px;border-inline-start:2px solid GrayText}.wording,blockquote{white-space:pre-wrap;unicode-bidi:plaintext}
button,textarea{font:inherit;border:1px solid GrayText;border-radius:7px;background:Canvas;color:CanvasText;padding:7px 10px}
textarea{width:100%;min-height:80px;display:block}.actions{display:flex;gap:8px;flex-wrap:wrap;margin:.7rem 0}.send{background:CanvasText;color:Canvas}
button{cursor:pointer;min-height:40px}button:disabled{opacity:.6;cursor:default}:focus-visible{outline:2px solid currentColor;outline-offset:2px}a{color:inherit}
</style><main><h1 id="title">Write a personal reply</h1><div id="context"></div><div id="editor"></div>
<p role="status" id="status" tabindex="-1">Opening the conversation…</p><p><a id="fallback" target="_blank" rel="noopener noreferrer">Open SharedMind on the website</a></p></main>
<script>(() => {
  const tool = ${JSON.stringify(actionTool)}, website = ${JSON.stringify(origin)};
  const title=document.getElementById("title"), context=document.getElementById("context"), editor=document.getElementById("editor");
  const status=document.getElementById("status"), fallback=document.getElementById("fallback");
  fallback.href = new URL("/conversations/",website).href;
  let item, draft="",busy=false,closed=false,hydrated=false;
  function el(tag,text) { const n=document.createElement(tag); if(text!==undefined) n.textContent=text; return n; }
  function button(parent,label,fn,primary=false) {
    const n=el("button",label); n.type="button"; if(primary)n.className="send";
    n.addEventListener("click",event=>{if(event.isTrusted&&!busy&&!closed) void fn();}); parent.append(n);return n;
  }
  function close(message) { closed=true; editor.replaceChildren(); status.textContent=message; status.focus(); }
  function expired() {
    if(Date.now()<item.expiresAt*1000)return false;
    close("This review expired. Open the conversation or a fresh personal reply card."); return true;
  }
  function lock(message) { busy=true;status.textContent=message;for(const n of editor.querySelectorAll("button,textarea"))n.disabled=true; }
  function compose() {
    editor.replaceChildren();
    const field=el("label","Your personal reply");const area=el("textarea");field.append(area);
    area.value=draft;area.maxLength=1200;editor.append(field);
    const actions=el("div");actions.className="actions";editor.append(actions);
    const review=button(actions,"Review my reply",async()=>{
      if(expired())return;
      draft=area.value;lock("Checking your wording…");
      try {
        const result=await callTool(tool,{action:"review",proof:item.proof,text:draft});
        const checked=result?._meta?.["sharedmind/personal-reply"];
        if(result?.isError || result?.structuredContent?.status!=="review" || typeof checked?.text!=="string" || typeof checked?.proof!=="string")
          throw new Error(result?.content?.[0]?.text || "Could not prepare this wording for review.");
        preview(checked);status.textContent="Review your exact wording before sending.";status.focus();
      } catch(error){compose();status.textContent=error.message;}
      finally{busy=false;}
    });
    review.disabled=!draft.trim();
    area.addEventListener("input",()=>{draft=area.value;review.disabled=!draft.trim();});
    button(actions,"Cancel",()=>close("Reply cancelled. Nothing was sent."));
  }
  function preview(checked) {
    editor.replaceChildren();
    editor.append(el("h2","Your reply to @"+item.peer.handle));
    const wording=el("blockquote",checked.text);editor.append(wording);
    for(const reason of checked.reasons ?? [])editor.append(el("p",reason));
    const actions=el("div");actions.className="actions";editor.append(actions);
    button(actions,"Send this wording to @"+item.peer.handle,async()=>{
      if(expired())return;
      lock("Sending your personal reply…");
      try{
        const result=await callTool(tool,{action:"send",proof:checked.proof,text:checked.text});
        if(result?.isError||result?.structuredContent?.status!=="sent")throw new Error("Unconfirmed");
        close("Personal reply sent to @"+item.peer.handle+".");
      }catch{close("Could not confirm this send. Check the conversation before trying again.");}
      finally{busy=false;}
    },true);
    button(actions,"Edit wording",()=>{compose();status.textContent="";});
    button(actions,"Cancel",()=>close("Reply cancelled. Nothing was sent."));
  }
  function render(result,summary=result?.structuredContent) {
    if(summary?.replyUrl) {
      try{const link=new URL(summary.replyUrl);if(link.origin===website && link.pathname==="/conversation/"){
        fallback.href=link.href;fallback.textContent="Open this conversation on the website";
      }}catch{}
    }
    if(closed||busy)return;
    if(summary?.status==="website"||summary?.status==="unavailable"){
      hydrated=true;close(summary.status==="website"?"Open this conversation on the website to write a reply.":"This exchange is unavailable for a new personal reply.");return;
    }
    const next=result?._meta?.["sharedmind/personal-reply"]??result?.["sharedmind/personal-reply"];
    if(typeof next?.proof!=="string"||typeof next?.request!=="string"||!next.peer?.handle||!next.peer?.displayName||!Number.isFinite(next.expiresAt)||item?.proof===next.proof)return;
    item=next;hydrated=true;draft="";title.textContent="Reply to "+item.peer.displayName+" (@"+item.peer.handle+")";
    context.replaceChildren(el("p","Their message"),el("blockquote",item.request));
    if(item.replacesDraft)context.append(el("p","Sending your own reply replaces the pending private draft for this message."));
    status.textContent="";
    if(bridge || typeof window.openai?.callTool==="function") compose();
    else close("Open this conversation on the website to write a reply.");
  }
  function onTeardown(){closed=true;editor.replaceChildren();context.replaceChildren();draft="";item=null;}
  ${cardBridge}
  setTimeout(()=>{if(!hydrated)status.textContent="Interactive replies are unavailable here. Open SharedMind on the website.";},3500);
})();</script></html>`;
}
