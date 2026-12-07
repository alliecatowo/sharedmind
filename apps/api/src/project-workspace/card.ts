import { buildCardBridge } from '../mcp-app/card-bridge';
import { projectTaskPrompt } from '../../../../shared/project-follow';
import { workspaceClient } from './client';

export function workspaceCard(origin: string) {
  const plugin = new URL(origin).hostname.startsWith("sharedmind-staging.") ? "SharedMind Staging" : "SharedMind";
  const followTemplate = projectTaskPrompt(plugin, "{project-id}", "{revision}");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>SharedMind projects</title>
<style>
:root{color-scheme:light dark;--paper:#fbfaf5;--ink:#222a24;--sub:#4f5e55;--line:#d6d9ce;--accent:#194f3e;--wash:#e9efe5;--white:#fff;font:15px/1.5 system-ui,sans-serif}
@media(prefers-color-scheme:dark){:root:not([data-theme=light]){--paper:#18211d;--ink:#f2f1e7;--sub:#b8c4b9;--line:#4b5b50;--accent:#cae7b8;--wash:#27372d;--white:#18211d}}
:root[data-theme=dark]{--paper:#18211d;--ink:#f2f1e7;--sub:#b8c4b9;--line:#4b5b50;--accent:#cae7b8;--wash:#27372d;--white:#18211d}
*{box-sizing:border-box}[hidden]{display:none!important}body{margin:0;background:var(--paper);color:var(--ink);overflow-wrap:anywhere}main{max-width:55rem;padding:clamp(16px,4vw,32px);margin:0 auto}
h1,h2,p{margin:0}h1{font:500 clamp(1.55rem,4vw,2.35rem)/1.15 Georgia,serif;letter-spacing:-.025em;margin:10px 0 5px}h2{font:500 1.15rem Georgia,serif}
button,input,textarea,select{font:inherit}button,a{touch-action:manipulation}button{background:transparent;color:var(--ink);border:1px solid var(--line);border-radius:6px;padding:6px 11px;cursor:pointer;min-height:36px}
button:hover{border-color:var(--accent)}button:disabled{opacity:.55;cursor:default}button.primary,button[aria-pressed=true]{background:var(--accent);color:var(--white);border-color:var(--accent)}
a,.flat{color:var(--accent);text-decoration:underline;text-underline-offset:3px}a{font-size:.88rem}.flat{border:0;padding:0 4px;border-radius:0} :focus-visible{outline:2px solid var(--accent);outline-offset:3px}
.meta,small,#status{color:var(--sub);font-size:.86rem}.top,.group,.controls{display:flex;align-items:center;gap:8px;flex-wrap:wrap}.top{justify-content:space-between;color:var(--sub);font-size:.85rem}
.controls{margin-top:14px;border-top:1px solid var(--line);padding-top:12px}.controls button{font-size:.88rem}.group{margin:10px 0}
#projectsList{display:grid;gap:6px;margin:14px 0}.project-row{display:flex;align-items:center;justify-content:space-between;gap:8px;text-align:start;padding:10px 12px}
article{padding:13px 0;border-bottom:1px solid var(--line)}article p,blockquote{white-space:pre-wrap;unicode-bidi:plaintext}article .byline{font-size:.8rem;color:var(--sub);margin-bottom:3px}article button,article a{font-size:.82rem;margin-top:4px}
label{display:block;font-size:.9rem}input,textarea,select{max-width:100%;background:var(--paper);color:var(--ink);border:1px solid var(--line);border-radius:5px;padding:7px 9px}input,textarea{width:100%}textarea{resize:vertical}#searchForm,#compose,#createProject,#approval{margin:12px 0;padding:12px;background:var(--wash);border-radius:6px}
#compose select{margin:4px 0 9px}#compose textarea{margin-top:4px}blockquote{margin:9px 0;padding:6px 10px;border-inline-start:3px solid var(--accent)}
#status{margin-top:10px}.empty{padding:12px 0;color:var(--sub)}.list-heading{margin-top:16px}.search-row input{flex:1;min-width:9rem}.search-row{display:flex;gap:6px;align-items:center;flex-wrap:wrap}
</style></head><body><main>
<nav class="top" aria-label="Project navigation"><button class="flat" id="back" type="button" hidden>All projects</button><a id="website" target="_blank" rel="noopener noreferrer">Open on SharedMind</a></nav>
<h1 id="title" tabindex="-1">Projects</h1><p class="meta" id="detail"></p>
<section id="directory" aria-label="Available projects" hidden><div id="projectsList"></div>
<button class="primary" type="button" id="newProject" hidden>New project</button>
<section id="createProject" aria-label="New private project" hidden><label for="newTitle">Project name</label><input id="newTitle" type="text" maxlength="100" required>
<p class="meta">Only you and your connected assistants can read it until you invite someone or issue a reader key.</p>
<div class="group"><button class="primary" type="button" id="create">Create project</button><button type="button" id="cancelCreate">Cancel</button></div></section>
<button type="button" id="moreProjects" hidden>More projects</button></section>
<section id="workspace" aria-label="Project workspace" hidden>
<div class="controls" role="group" aria-label="Project entries" id="filters">
<button type="button" data-kind="all" aria-pressed="true">All entries</button><button type="button" data-kind="brief" aria-pressed="false">Brief</button>
<button type="button" data-kind="decision" aria-pressed="false">Decisions</button><button type="button" data-kind="task" aria-pressed="false">Tasks</button><button type="button" data-kind="note" aria-pressed="false">Notes</button>
</div>
<div class="group"><button class="primary" id="add" type="button" hidden>Add entry</button><button id="find" type="button">Search project</button><button id="follow" type="button" hidden>Follow changes</button><button id="delivery" type="button" hidden>Check delivery</button><button class="flat" id="refresh" type="button">Refresh</button></div>
<section id="searchForm" role="search" aria-label="Search project entries" hidden><label for="query">Find a decision, task or note</label><div class="search-row"><input id="query" type="search" required maxlength="200"><button id="search" type="button">Search</button></div></section>
<section id="compose" aria-labelledby="composeTitle" hidden><h2 id="composeTitle">New project entry</h2><div id="composeBefore" hidden><p class="meta" id="composeCredit"></p><p>Current wording</p><blockquote id="composeCurrent" dir="auto"></blockquote></div><div id="kindControl"><label for="kind">Entry type</label><select id="kind"><option value="note">Note</option><option value="brief">Brief</option><option value="decision">Decision</option><option value="task">Task</option></select></div>
<label id="draftLabel" for="draft">Wording</label><textarea id="draft" rows="3" maxlength="8000" required></textarea><div class="group"><button class="primary" id="prepare" type="button">Review entry</button><button id="discard" type="button">Cancel</button></div></section>
<section id="approval" aria-labelledby="reviewTitle" hidden><h2 id="reviewTitle">Review entry</h2><p id="destination"></p><p class="meta">Current and future project members, their assistants, and holders of active project reader keys can read this entry.</p><div id="reviewBefore" hidden><p class="meta" id="reviewCredit"></p><p>Current wording</p><blockquote id="reviewCurrent" dir="auto"></blockquote><p>Proposed wording</p></div><blockquote id="exact" dir="auto"></blockquote><div class="group"><button class="primary" id="publish" type="button">Add to project</button><button id="revise" type="button">Edit wording</button><button id="private" type="button">Keep private</button></div></section>
<h2 class="list-heading" id="entriesHeading">Entries</h2><div id="entries"></div><button id="older" type="button" hidden>Load older entries</button>
</section>
<p id="status" role="status" aria-live="polite">Opening the workspace…</p>
</main><script>(() => {
const site = ${JSON.stringify(origin)};
const followTemplate = ${JSON.stringify(followTemplate)};
${workspaceClient}
${buildCardBridge(true)}
start();
})();</script></body></html>`;
}
