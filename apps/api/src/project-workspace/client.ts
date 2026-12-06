// Embedded in the sandboxed resource. All data and mutations travel over the host bridge.
export const workspaceClient = String.raw`
const el = id => document.getElementById(id);
const labels = { brief: "Brief", decision: "Decision", task: "Task", note: "Note" };
const plural = { all: "Entries", brief: "Brief", decision: "Decisions", task: "Tasks", note: "Notes" };
let project = null;
let selectedKind = "all";
let searchResults = null;
let writeScope = false;
let key = null;
let prepared = null;
let generation = 0;
let viewSequence = 0;
let draftSequence = 0;
let ended = false;
let rootSignature = null;

function message(text) { el("status").textContent = text; }
function show(id, visible) { el(id).hidden = !visible; }
function canCall() { return bridge ? !!hostCapabilities.serverTools : typeof window.openai?.callTool === "function"; }
function create(tag, text, className) {
  const node = document.createElement(tag);
  node.textContent = text;
  if (className) node.className = className;
  return node;
}
function clearDraft() {
  draftSequence++;
  el("prepare").disabled = false;
  el("publish").disabled = false;
  el("revise").disabled = false;
  el("private").disabled = false;
  prepared = null;
  key = null;
  el("draft").value = "";
  el("exact").textContent = "";
  el("destination").textContent = "";
  show("approval", false);
  show("compose", false);
}
function reset() {
  generation++;
  viewSequence++;
  clearDraft();
  project = null;
  searchResults = null;
  selectedKind = "all";
  el("query").value = "";
  el("entries").replaceChildren();
  el("projectsList").replaceChildren();
  el("detail").textContent = "";
  el("title").textContent = "Projects";
  el("website").href = site + "/projects/";
  show("workspace", false);
  show("directory", false);
  show("back", false);
  show("searchForm", false);
}
function projectLink(id) {
  const url = new URL("/projects/", site);
  url.searchParams.set("id", id);
  return url.href;
}
function websiteLink(id, url) {
  try {
    const parsed = new URL(url);
    return parsed.origin === site && parsed.pathname === "/projects/" && parsed.searchParams.get("id") === id ? parsed.href : projectLink(id);
  } catch { return projectLink(id); }
}
function directory(items, next = null, append = false) {
  if (!append) reset();
  show("directory", true);
  const list = el("projectsList");
  if (!items.length) {
    list.append(create("p", "Create your first project on SharedMind, or open a project invitation.", "empty"));
  }
  for (const item of items) {
    const row = create(canCall() ? "button" : "a", "", "project-row");
    if (row.tagName === "BUTTON") {
      row.type = "button";
      row.onclick = () => openProject(item.id);
    } else {
      row.href = projectLink(item.id);
      row.target = "_blank";
      row.rel = "noopener noreferrer";
    }
    row.append(create("strong", item.title), create("small", item.role + " · rev " + item.revision));
    list.append(row);
  }
  show("moreProjects", canCall() && !!next);
  el("moreProjects").disabled = false;
  el("moreProjects").onclick = () => openDirectory(next);
  message("");
}
function present(data, url) {
  reset();
  project = data;
  el("title").textContent = project.title;
  el("detail").textContent = project.role + " access · revision " + project.revision;
  el("website").href = websiteLink(data.projectId, url);
  show("back", canCall());
  show("workspace", true);
  show("add", canCall() && writeScope && project.role !== "viewer");
  show("find", canCall());
  show("refresh", canCall());
  drawEntries();
  message("");
}
function render(result, summary = result?.structuredContent) {
  if (ended) return;
  if (result?.isError) { unavailable(); return; }
  if (!summary || !["directory", "project"].includes(summary.view)) return;
  const signature = JSON.stringify(summary);
  if (signature === rootSignature) return;
  rootSignature = signature;
  writeScope = summary.writeScope === true;
  if (summary.view === "directory" && Array.isArray(summary.projects)) directory(summary.projects, summary.nextProjectAfter);
  if (summary.view === "project" && summary.project?.projectId && Array.isArray(summary.project.entries)) present(summary.project, summary.url);
}
function unavailable() {
  reset();
  show("back", canCall());
  message("This view is unavailable. Reopen your projects to check access and the latest revision.");
}
async function read(name, args) {
  const result = await callTool(name, args);
  if (result?.isError || !result?.structuredContent) throw new Error("Read unavailable");
  return result.structuredContent;
}
async function openProject(id) {
  reset();
  const current = generation;
  message("Opening the project…");
  try {
    const next = await read("get_project_context", { projectId: id });
    if (current === generation && !ended) present(next, next.url);
  } catch { if (current === generation) unavailable(); }
}
async function openDirectory(after = null) {
  if (!after) reset();
  el("moreProjects").disabled = true;
  const current = generation;
  message("Opening projects…");
  try {
    const data = await read("open_project_workspace", after ? { afterProjectId: after } : {});
    if (current === generation && !ended) directory(data.projects, data.nextProjectAfter, !!after);
  } catch { if (current === generation) unavailable(); }
}
function credit(person) { return person?.displayName ? person.displayName + " (@" + person.handle + ")" : "Former member"; }
function discussButton(item, kind) {
  if (bridge ? !hostCapabilities.message?.text : typeof window.openai?.sendFollowUpMessage !== "function") return null;
  const button = create("button", "Discuss in chat", "flat");
  button.type = "button";
  button.onclick = async event => {
    if (!event.isTrusted || !project) return;
    const current = generation;
    const prompt = "Read SharedMind project " + project.projectId + " at its current revision. Help me work on " + kind + " entry " + item.id + ". I selected it at revision " + project.revision + ".";
    button.disabled = true;
    try {
      const canDraft = bridge && !!hostCapabilities.experimental?.["openai/message"];
      const options = canDraft ? { _meta: { "openai/message": { target: "active", send: false } } } : {};
      const result = bridge
        ? await request("ui/message", { role: "user", content: [{ type: "text", text: prompt }], ...options })
        : await window.openai.sendFollowUpMessage({ prompt });
      if (result?.isError) throw new Error();
      if (current === generation) message(canDraft ? "The entry reference is in your chat draft." : "Sent the selected entry reference to this chat.");
    } catch { if (current === generation) message("Ask this chat about entry " + item.id + " in the open project."); }
    finally { button.disabled = false; }
  };
  return button;
}
function drawEntries() {
  const output = el("entries");
  output.replaceChildren();
  const searching = searchResults !== null;
  el("entriesHeading").textContent = searching ? "Search results" : plural[selectedKind];
  for (const button of el("filters").querySelectorAll("button")) {
    button.setAttribute("aria-pressed", String(!searching && button.dataset.kind === selectedKind));
  }
  const items = searching ? searchResults : project.entries.filter(e => selectedKind === "all" || e.kind === selectedKind);
  if (!items.length) output.append(create("p", searching ? "No matching entries." : "No entries in this view.", "empty"));
  for (const item of items) {
    const article = document.createElement("article");
    const author = searching ? (item.authorHandle ? "@" + item.authorHandle : "Former member") : credit(item.author);
    let detail = (labels[item.kind] || "Entry") + " · " + author + " · v" + item.version;
    if (!searching && item.updatedBy && item.updatedBy.agentId !== item.author?.agentId) detail += " · edited by " + credit(item.updatedBy);
    const long = item.text.length > 600;
    const body = create("p", long ? item.text.slice(0, 600) + "…" : item.text);
    body.dir = "auto";
    article.append(create("div", detail, "byline"), body);
    if (long) {
      const expand = create("button", "Read full entry", "flat");
      expand.type = "button";
      expand.setAttribute("aria-expanded", "false");
      expand.onclick = () => {
        const opening = expand.getAttribute("aria-expanded") === "false";
        body.textContent = opening ? item.text : item.text.slice(0, 600) + "…";
        expand.textContent = opening ? "Show less" : "Read full entry";
        expand.setAttribute("aria-expanded", String(opening));
      };
      article.append(expand);
    }
    if (searching && item.url) {
      const link = create("a", "Open source");
      link.href = websiteLink(project.projectId, item.url);
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      article.append(link);
    }
    const discuss = discussButton(item, item.kind);
    if (discuss) article.append(discuss);
    output.append(article);
  }
  show("older", !searching && canCall() && !!project.nextCursor);
}

function bindComposer() {
  const draft = el("draft");
  const type = el("kind");
  const reviewButton = el("prepare");
  const publishButton = el("publish");
  const edit = () => {
    prepared = null;
    el("exact").textContent = "";
    el("destination").textContent = "";
    show("approval", false);
    show("compose", true);
    draft.focus();
  };
  el("add").onclick = () => {
    if (!project || !writeScope || project.role === "viewer") return;
    if (prepared) { publishButton.focus(); return; }
    show("compose", true);
    draft.focus();
  };
  const change = () => {
    draftSequence++;
    key = null;
    prepared = null;
    reviewButton.disabled = false;
  };
  draft.oninput = change;
  type.onchange = change;
  el("discard").onclick = el("private").onclick = () => {
    clearDraft();
    message("Draft discarded.");
    el("add").focus();
  };
  el("revise").onclick = () => {
    if (publishButton.disabled) return;
    draftSequence++;
    edit();
    message("");
  };
  reviewButton.onclick = async event => {
    event.preventDefault();
    if (!event.isTrusted || reviewButton.disabled || !project || !writeScope || project.role === "viewer") return;
    const text = draft.value.trim();
    if (!text) { draft.focus(); return; }
    const kind = type.value;
    const projectId = project.projectId;
    const current = ++draftSequence;
    key ??= "workspace-" + Array.from(crypto.getRandomValues(new Uint32Array(4)), n => n.toString(16).padStart(8, "0")).join("");
    reviewButton.disabled = true;
    message("Preparing the exact wording for review…");
    try {
      const result = await callTool("review_project_update", { projectId, kind, text, idempotencyKey: key });
      if (current !== draftSequence || ended) return;
      const summary = result?.structuredContent;
      if (result?.isError || !summary || summary.projectUrl !== projectLink(projectId)) throw new Error();
      if (summary.status === "website") {
        message("Open this project on SharedMind to add your wording.");
        return;
      }
      const meta = result._meta?.["sharedmind/project-update"];
      if (summary.status !== "ready" || !meta?.proof || meta.text !== text || meta.kind !== kind || !(meta.expiresAt * 1000 > Date.now())) throw new Error();
      prepared = { proof: meta.proof, text, expiresAt: meta.expiresAt };
      el("exact").textContent = text;
      el("destination").textContent = labels[kind] + " for " + meta.projectTitle + " (owned by @" + meta.ownerHandle + ")";
      show("compose", false);
      show("approval", true);
      publishButton.disabled = false;
      publishButton.focus();
      message("");
    } catch {
      if (current === draftSequence) message("Review unavailable. Reopen the project to check access, or try reviewing this draft again.");
    } finally {
      if (current === draftSequence) reviewButton.disabled = false;
    }
  };
  publishButton.onclick = async event => {
    if (!event.isTrusted || !prepared || publishButton.disabled || !project) return;
    if (prepared.expiresAt * 1000 <= Date.now()) {
      edit();
      message("Review expired. Review the wording again.");
      return;
    }
    const projectId = project.projectId;
    const current = draftSequence;
    const { proof, text } = prepared;
    publishButton.disabled = true;
    el("private").disabled = true;
    el("revise").disabled = true;
    message("Adding the reviewed entry…");
    try {
      const receipt = await callTool("publish_reviewed_project_update", { proof, text });
      if (current !== draftSequence || ended) return;
      if (receipt?.isError || !receipt?.structuredContent?.entryId) throw new Error();
      const revision = receipt.structuredContent.revision;
      clearDraft();
      const active = generation;
      try {
        const fresh = await read("get_project_context", { projectId });
        if (active !== generation || ended) return;
        present(fresh, fresh.url);
        message("Entry added at revision " + revision + ".");
      } catch {
        if (active === generation) { unavailable(); message("Entry added at revision " + revision + ". Reopen Projects for the latest view."); }
      }
    } catch {
      if (current === draftSequence && !ended) {
        edit();
        message("Publication could not be confirmed. Check the project before retrying this wording.");
      }
    } finally {
      if (!ended && project?.projectId === projectId) {
        publishButton.disabled = false;
        el("revise").disabled = false;
        el("private").disabled = false;
      }
    }
  };
}

function onTeardown() { ended = true; reset(); message(""); }
function start() {
  if (!el("website").href) el("website").href = site + "/projects/";
  setTimeout(() => { if (!ended && rootSignature === null) message("Open Projects on SharedMind to continue."); }, 3500);
  document.addEventListener("click", async event => {
    const link = event.target.closest("a[href]");
    if (!link || !event.isTrusted) return;
    const url = link.href;
    if (bridge && hostCapabilities.openLinks) {
      event.preventDefault();
      try { await request("ui/open-link", { url }); } catch { message("Open " + url + " in your browser."); }
    } else if (typeof window.openai?.openExternal === "function") {
      event.preventDefault();
      window.openai.openExternal({ href: url });
    }
  });
  el("back").onclick = () => openDirectory();
  el("refresh").onclick = () => { if (project) openProject(project.projectId); };
  el("filters").onclick = event => {
    const kind = event.target.dataset.kind;
    if (!project || !Object.hasOwn(plural, kind)) return;
    viewSequence++;
    show("searchForm", false);
    selectedKind = kind;
    searchResults = null;
    drawEntries();
    message("");
  };
  el("older").onclick = async () => {
    if (!project?.nextCursor) return;
    const current = ++viewSequence;
    const cursor = project.nextCursor;
    const projectId = project.projectId;
    message("Loading older entries…");
    try {
      const data = await read("get_project_context", { projectId, cursor });
      if (current !== viewSequence || ended) return;
      if (data.projectId !== projectId || data.revision !== project.revision) { unavailable(); return; }
      project = { ...data, entries: [...project.entries, ...data.entries] };
      drawEntries();
      message("");
    } catch { if (current === viewSequence) unavailable(); }
  };
  el("find").onclick = () => { show("searchForm", true); el("query").focus(); };
  const search = async event => {
    event.preventDefault();
    const query = el("query").value.trim();
    if (!query || !project) return;
    const current = ++viewSequence;
    message("Searching this project…");
    try {
      const data = await read("search_project_entries", { projectId: project.projectId, query, limit: 8 });
      if (current !== viewSequence || ended) return;
      if (data.projectRevision !== project.revision) { unavailable(); return; }
      searchResults = data.results;
      drawEntries();
      message(data.method === "keyword" ? "Matched project wording." : "Matched project wording and meaning.");
    } catch { if (current === viewSequence) unavailable(); }
  };
  el("search").onclick = search;
  el("query").onkeydown = event => { if (event.key === "Enter") search(event); };
  bindComposer();
}
`;
