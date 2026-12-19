import { catchupClient } from "./catchup-client";
import { invitationsClient } from "./invitations-client";
import { projectEditClient } from "../project-app/edit-review";
import { searchFallbackMessages } from "../../../../shared/search-feedback";

// Embedded in the sandboxed resource. All data and mutations travel over the host bridge.
export const workspaceClient = String.raw`
const fallbackMessages = ${JSON.stringify(searchFallbackMessages)};
${projectEditClient}
${invitationsClient}
${catchupClient}
const el = id => document.getElementById(id);
const labels = { brief: "Brief", decision: "Decision", task: "Task", note: "Note" };
const plural = { all: "Entries", brief: "Brief", decision: "Decisions", task: "Tasks", note: "Notes" };
let project = null;
let selectedKind = "all";
let searchResults = null;
let writeScope = false;
let key = null;
let prepared = null;
let editing = null;
let generation = 0;
let viewSequence = 0;
let draftSequence = 0;
let createKey = null;
let pendingRoute;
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
function configureComposer() {
  const active = !!editing;
  el("composeTitle").textContent = active ? "Revise " + editing.kind : "New project entry";
  el("draftLabel").textContent = active ? "Your proposed wording" : "Wording";
  el("prepare").textContent = active ? "Review revision" : "Review entry";
  el("reviewTitle").textContent = active ? "Review revision" : "Review entry";
  el("publish").textContent = active ? "Save revision" : "Add to project";
  el("composeCredit").textContent = active ? editCredit(editing) : "";
  el("composeCurrent").textContent = active ? editing.previousText : "";
  show("composeBefore",active);
  show("kindControl",!active);
}
function composeRevision(target, text) {
  editing = target;
  prepared = null;
  key = null;
  configureComposer();
  el("draft").value = text;
  el("exact").textContent = el("reviewCurrent").textContent = el("reviewCredit").textContent = "";
  show("reviewBefore",false);
  show("approval",false);
  show("compose",true);
  el("prepare").disabled = false;
  el("draft").focus();
}
async function selectRevision(item, fromSearch) {
  if (!canCall() || !writeScope || !project || project.role === "viewer") return;
  if (!el("compose").hidden || !el("approval").hidden) {
    message("Finish or discard the open draft before revising another entry.");
    (prepared ? el("publish") : el("draft")).focus();
    return;
  }
  let target = {projectId:project.projectId,entryId:item.id,expectedVersion:item.version,kind:item.kind,
    previousText:item.text,authorHandle:item.author?.handle ?? null,editorHandle:item.updatedBy?.handle ?? null};
  const current = ++draftSequence;
  if (fromSearch) {
    try { target = await readCurrentEdit(target,() => current === draftSequence && !ended); }
    catch { target = null; }
    if (current !== draftSequence || ended) return;
    if (!target) { unavailable(); return; }
  }
  composeRevision(target,target.previousText);
  message("");
}
async function recoverRevision(target, proposal, current) {
  const active = () => current === draftSequence && !ended;
  prepared = null;
  editing = null;
  el("exact").textContent = el("reviewCurrent").textContent = el("composeCurrent").textContent = "";
  el("draft").value = "";
  show("approval",false);
  show("compose",false);
  message("Checking the current entry…");
  let latest;
  try { latest = await readCurrentEdit(target,active); } catch { latest = null; }
  if (!active()) return;
  if (!latest) {
    unavailable();
    el("website").href = editSource(site,target.projectId,target.entryId);
    message("The current entry could not be verified. Open its source on SharedMind to check access and wording.");
    return;
  }
  if (latest.previousText === proposal) {
    await openProject(target.projectId);
    if (project?.projectId === target.projectId) message("The current entry already has that wording. Check its source for attribution.");
    return;
  }
  composeRevision(latest,proposal);
  message(latest.expectedVersion !== target.expectedVersion
    ? "Someone revised this entry. Compare the current wording with your proposal, then review again."
    : "The change could not be confirmed. Check the current wording and review again.");
}
function clearDraft() {
  draftSequence++;
  el("prepare").disabled = false;
  el("publish").disabled = false;
  el("revise").disabled = false;
  el("private").disabled = false;
  prepared = null;
  editing = null;
  key = null;
  configureComposer();
  el("reviewCredit").textContent = el("reviewCurrent").textContent = "";
  show("reviewBefore", false);
  el("draft").value = "";
  el("exact").textContent = "";
  el("destination").textContent = "";
  show("approval", false);
  show("compose", false);
}
function reset() {
  clearCatchup();
  el("catchupFallback").removeAttribute("href");
  rootInviteEntry = null;
  clearInvitation();
  show("inviteActions", false);
  show("invite", false);
  show("inviteFallback", false);
  generation++;
  viewSequence++;
  clearDraft();
  createKey = null;
  el("newTitle").value = "";
  el("newTitle").disabled = false;
  el("create").disabled = false;
  el("cancelCreate").disabled = false;
  show("createProject", false);
  show("newProject", false);
  project = null;
  searchResults = null;
  selectedKind = "all";
  el("query").value = "";
  el("search").textContent = "Search";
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
    const empty = create("p", "You haven’t joined a project yet.", "empty");
    if (!canCall() || !writeScope) {
      const createLink = create("a", "Create a project on SharedMind");
      createLink.href = site + "/projects/";
      createLink.target = "_blank";
      createLink.rel = "noopener noreferrer";
      empty.append(" ", createLink);
    }
    list.append(empty);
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
  show("newProject", canCall() && writeScope);
  show("moreProjects", canCall() && !!next);
  el("moreProjects").disabled = false;
  el("moreProjects").onclick = () => openDirectory(next);
  message("");
}
function present(data, url) {
  reset();
  project = data;
  showInvitationAccess();
  el("title").textContent = project.title;
  el("detail").textContent = project.role + " access · revision " + project.revision;
  el("website").href = websiteLink(data.projectId, url);
  show("back", canCall());
  show("workspace", true);
  show("add", canCall() && writeScope && project.role !== "viewer");
  show("find", canCall());
  show("refresh", canCall());
  show("follow", canDraftMessage());
  show("delivery", canCall());
  show("catchup", canCall());
  show("catchupFallback", !canCall());
  el("catchupFallback").href = projectLink(project.projectId) + "#activity";
  el("delivery").disabled = false;
  drawEntries();
  message("");
}
function render(result, summary = result?.structuredContent) {
  if (ended) return;
  if (result?.isError) { unavailable(); return; }
  if (!summary || !["directory", "project", "invite"].includes(summary.view)) return;
  const session = result?._meta?.["sharedmind/workspace-session"];
  const signature = JSON.stringify([summary, typeof session === "string" ? session : null]);
  // A host may hydrate the identical tool result twice, including after a private action.
  const preview = result?._meta?.["sharedmind/invite-destination"];
  const excerpt = summary.inviteEntryId && preview?.id === summary.inviteEntryId && typeof preview.excerpt === "string"
    ? preview.excerpt : "";
  if (signature === rootSignature) {
    // Some hosts send private metadata after the public result. Keep an already issued link visible.
    if (excerpt && rootInviteEntry?.id === summary.inviteEntryId) {
      rootInviteEntry.excerpt = excerpt;
      if (selectedInviteEntry === rootInviteEntry) el("inviteSourceText").textContent = excerpt;
    }
    return;
  }
  rootSignature = signature;
  writeScope = summary.writeScope === true;
  if (summary.view === "invite") {
    pendingRoute = undefined;
    const data = summary.inviteProject;
    if (summary.intent !== "invite" || !data?.id || typeof data.title !== "string" || !["owner","editor","viewer"].includes(data.role)) { unavailable(); return; }
    reset();
    project = { projectId:data.id, title:data.title, role:data.role, revision:data.revision };
    if (summary.inviteEntryId) {
      rootInviteEntry = { id:summary.inviteEntryId, excerpt };
    }
    el("title").textContent = project.title;
    el("detail").textContent = project.role + " access";
    el("website").href = projectLink(project.projectId);
    show("back", canCall());
    showInvitationAccess();
    if (rootInviteEntry) {
      el("inviteFallback").href = el("website").href = editSource(site, project.projectId, rootInviteEntry.id);
    }
    message("");
    openInvitation();
    return;
  }
  if (pendingRoute !== undefined && canCall()) {
    const path = pendingRoute;
    pendingRoute = undefined;
    if (path) { openProject(path); return; }
    if (summary.view !== "directory") { openDirectory(); return; }
  }
  if (summary.view === "directory") {
    if (Array.isArray(summary.projects)) directory(summary.projects, summary.nextProjectAfter);
    else unavailable();
    return;
  }
  if (summary.project?.projectId && Array.isArray(summary.project.entries)) {
    const target = editing?.projectId === summary.project.projectId && writeScope && summary.project.role !== "viewer" ? editing : null;
    const proposal = target ? el("draft").value : "";
    present(summary.project, summary.url);
    if (target) void recoverRevision(target,proposal,draftSequence);
  } else unavailable();
}
// Entrypoint routes carry only a project ID. Access is checked again by the server.
function applyHostRoute(context) {
  const raw = context?.["openai/deepLink"]?.url;
  if (ended || typeof raw !== "string") return;
  let target = null;
  if (raw !== "/" && raw !== "/projects" && raw !== "/projects/") {
    if (!raw.startsWith("/projects/") && !raw.startsWith("/projects?")) return;
    const route = new URL(raw, site);
    const id = route.searchParams.get("id");
    if (route.origin !== site || !["/projects", "/projects/"].includes(route.pathname) || route.hash ||
        route.searchParams.size !== 1 || !id || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id)) return;
    target = id;
  }
  if (rootSignature === null) { pendingRoute = target; return; }
  if (!canCall()) return;
  if (target) { if (project?.projectId !== target) openProject(target); }
  else openDirectory();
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
    if (current === generation && !ended) { present(next, next.url); el("title").focus(); }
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
function canDraftMessage() {
  return bridge && !!hostCapabilities.message?.text && !!hostCapabilities.experimental?.["openai/message"];
}
function messageChat(prompt, draft) {
  if (!bridge) return window.openai.sendFollowUpMessage({ prompt });
  const options = draft ? { _meta: { "openai/message": { target: "active", send: false } } } : {};
  return request("ui/message", { role: "user", content: [{ type: "text", text: prompt }], ...options });
}
async function checkFollowStatus(event) {
  if (!event.isTrusted || !project || !canCall()) return;
  const current = generation;
  const id = project.projectId;
  el("delivery").disabled = true;
  message("Checking your project delivery…");
  try {
    const status = await read("get_project_follow_status", { projectId: id });
    if (current !== generation || ended) return;
    if (status.projectId !== id) { unavailable(); return; }
    const notice = status.latestDelivery;
    if (!status.active) { message("You have no active subscription for this project."); return; }
    if (!notice) { message("Your subscription is active. No notice in the past 24 hours."); return; }
    if (notice.state === "acknowledged") {
      message("Revision " + notice.revision + " reached a subscribed endpoint at " +
        new Date(notice.acknowledgedAt).toLocaleString() + ". Check Scheduled in ChatGPT for the task’s reply.");
    } else if (notice.state === "pending") {
      message("Delivery is pending for revision " + notice.revision + ". Check again for its receipt.");
    } else {
      message("Delivery ended without acknowledgment for revision " + notice.revision + ". Open the current handoff or ask what changed.");
    }
  } catch { if (current === generation && !ended) unavailable(); }
  finally { if (current === generation && !ended) el("delivery").disabled = false; }
}
async function followProject(event) {
  if (!event.isTrusted || !project || !canDraftMessage()) return;
  const current = generation;
  const button = el("follow");
  button.disabled = true;
  try {
    const prompt = followTemplate.replaceAll('"{project-id}"', JSON.stringify(project.projectId))
      .replaceAll("{revision}", String(project.revision));
    const result = await messageChat(prompt, true);
    if (result?.isError) throw new Error();
    if (current === generation) message("Review the project task request in your chat draft.");
  } catch {
    if (current === generation) message("Open this project on SharedMind and choose Follow changes in ChatGPT.");
  } finally { button.disabled = false; }
}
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
      const canDraft = canDraftMessage();
      const result = await messageChat(prompt, canDraft);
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
    if (searching && item.editorHandle && item.editorHandle !== item.authorHandle) detail += " · edited by @" + item.editorHandle;
    if (!searching && item.updatedBy && item.updatedBy.agentId !== item.author?.agentId) detail += " · edited by " + credit(item.updatedBy);
    if (item.version > 1 && (searching ? item.editorHandle === null : item.updatedBy === null)) detail += " · edited by a former member";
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
    {
      const link = create("a", "Open source");
      const entryUrl = projectLink(project.projectId) + "#entry-" + encodeURIComponent(item.id);
      link.href = searching ? websiteLink(project.projectId, item.url || entryUrl) : entryUrl;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      article.append(link);
    }
    if (canCall() && writeScope && project.role !== "viewer") {
      const edit = create("button", "Revise " + (labels[item.kind] || "entry").toLowerCase(), "flat");
      edit.type = "button";
      edit.onclick = event => { if (event.isTrusted) selectRevision(item,searching); };
      article.append(edit);
    }
    if (canInvite()) {
      const invite = create("button", "Invite to this " + (labels[item.kind] || "entry").toLowerCase(), "flat");
      invite.type = "button";
      invite.setAttribute("aria-controls","invitePanel");
      invite.onclick = event => {
        if (event.isTrusted) openInvitation({ id:item.id, excerpt:item.text.slice(0,120) }, invite);
      };
      article.append(invite);
    }
    const discuss = discussButton(item, item.kind);
    if (discuss) article.append(discuss);
    output.append(article);
  }
  show("older", !searching && canCall() && !!project.nextCursor);
}

function newKey(prefix) {
  return prefix + Array.from(crypto.getRandomValues(new Uint32Array(4)), n => n.toString(16).padStart(8, "0")).join("");
}
function bindDirectory() {
  const title = el("newTitle");
  const create = el("create");
  const cancel = el("cancelCreate");
  el("newProject").onclick = () => {
    if (!canCall() || !writeScope) return;
    show("newProject", false);
    show("createProject", true);
    title.focus();
  };
  cancel.onclick = () => {
    title.value = "";
    createKey = null;
    show("createProject", false);
    show("newProject", true);
    el("newProject").focus();
    message("");
  };
  title.oninput = () => { createKey = null; };
  async function submit(event) {
    if (!event.isTrusted || create.disabled || !title.reportValidity() || !canCall() || !writeScope) return;
    const name = title.value.trim();
    if (!name) { title.focus(); message("Enter a project name."); return; }
    createKey ??= newKey("project-");
    const current = generation;
    title.disabled = create.disabled = cancel.disabled = true;
    message("Creating your project…");
    try {
      const next = await read("create_project", { title: name, idempotencyKey: createKey });
      if (current !== generation || ended) return;
      if (!next.project?.id) throw new Error();
      await openProject(next.project.id);
    } catch {
      if (current !== generation || ended) return;
      title.disabled = create.disabled = cancel.disabled = false;
      message("Could not confirm creation. Retry with the same name or check Projects on SharedMind.");
    }
  }
  create.onclick = submit;
  title.onkeydown = event => { if (event.key === "Enter") { event.preventDefault(); submit(event); } };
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
    if (editing) { message("Finish or discard your revision before adding another entry."); draft.focus(); return; }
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
    const kind = editing ? editing.kind : type.value;
    const projectId = project.projectId;
    const current = ++draftSequence;
    key ??= newKey("workspace-");
    reviewButton.disabled = true;
    message("Preparing the exact wording for review…");
    try {
      const target = editing;
      const result = target
        ? await callTool("review_project_edit", {projectId,entryId:target.entryId,expectedVersion:target.expectedVersion,text,idempotencyKey:key})
        : await callTool("review_project_update", {projectId,kind,text,idempotencyKey:key});
      if (current !== draftSequence || ended) return;
      const summary = result?.structuredContent;
      const expectedUrl = target ? editSource(site,projectId,target.entryId) : projectLink(projectId);
      if (result?.isError || !summary || summary.projectUrl !== expectedUrl) throw new Error();
      if (summary.status === "website") {
        el("website").href = expectedUrl;
        message(target ? "Open the entry on SharedMind to revise it." : "Open this project on SharedMind to add your wording.");
        return;
      }
      const meta = result._meta?.["sharedmind/project-update"];
      if (summary.status !== "ready" || !meta?.proof || meta.text !== text || meta.kind !== kind || !(meta.expiresAt * 1000 > Date.now())) throw new Error();
      if (target ? !matchesEdit(meta,target) : meta.operation === "edit") throw new Error();
      prepared = { proof: meta.proof, text, expiresAt: meta.expiresAt };
      if (target) {
        editing = { ...target, previousText:meta.previousText,authorHandle:meta.authorHandle,editorHandle:meta.editorHandle };
        el("reviewCredit").textContent = editCredit(editing);
        el("reviewCurrent").textContent = editing.previousText;
      }
      show("reviewBefore",!!target);
      el("exact").textContent = text;
      el("destination").textContent = labels[kind] + " for " + meta.projectTitle + " (owned by @" + meta.ownerHandle + ")";
      show("compose", false);
      show("approval", true);
      publishButton.disabled = false;
      publishButton.focus();
      message("");
    } catch {
      if (current === draftSequence && editing) await recoverRevision(editing,text,current);
      else if (current === draftSequence) message("Review unavailable. Reopen the project to check access, or try reviewing this draft again.");
    } finally {
      if (current === draftSequence) reviewButton.disabled = false;
    }
  };
  publishButton.onclick = async event => {
    if (!event.isTrusted || !prepared || publishButton.disabled || !project) return;
    if (prepared.expiresAt * 1000 <= Date.now()) {
      if (editing) await recoverRevision(editing,prepared.text,++draftSequence);
      else {
        edit();
        message("Review expired. Review the wording again.");
      }
      return;
    }
    const projectId = project.projectId;
    const current = draftSequence;
    const { proof, text } = prepared;
    publishButton.disabled = true;
    el("private").disabled = true;
    el("revise").disabled = true;
    const target = editing;
    message(target ? "Saving the reviewed revision…" : "Adding the reviewed entry…");
    try {
      const receipt = await callTool("publish_reviewed_project_update", { proof, text });
      if (current !== draftSequence || ended) return;
      if (receipt?.isError || !receipt?.structuredContent?.entryId) throw new Error();
      if (target && (receipt.structuredContent.entryId !== target.entryId || receipt.structuredContent.version !== target.expectedVersion + 1)) throw new Error();
      const revision = receipt.structuredContent.revision;
      const confirmation = (target ? "Entry revised at revision " : "Entry added at revision ") + revision + ".";
      clearDraft();
      const active = generation;
      try {
        const fresh = await read("get_project_context", { projectId });
        if (active !== generation || ended) return;
        present(fresh, fresh.url);
        message(confirmation);
      } catch {
        if (active === generation) { unavailable(); message(confirmation + " Reopen Projects for the latest view."); }
      }
    } catch {
      if (current === draftSequence && !ended && target) await recoverRevision(target,text,current);
      else if (current === draftSequence && !ended) {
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
  bindInvitations();
  bindCatchup();
  el("follow").onclick = followProject;
  el("delivery").onclick = checkFollowStatus;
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
      if (project.role !== data.role) { present(data, data.url); return; }
      project = { ...data, entries: [...project.entries, ...data.entries] };
      drawEntries();
      message("");
    } catch { if (current === viewSequence) unavailable(); }
  };
  el("find").onclick = () => { show("searchForm", true); el("query").focus(); };
  const search = async event => {
    event.preventDefault();
    const query = el("query").value.trim();
    if (!query || !project || el("search").disabled) return;
    el("search").disabled = true;
    const current = ++viewSequence;
    message("Searching this project…");
    try {
      const data = await read("search_project_entries", { projectId: project.projectId, query, limit: 8 });
      if (current !== viewSequence || ended) return;
      if (data.projectRevision !== project.revision) { unavailable(); return; }
      searchResults = data.results;
      drawEntries();
      el("search").textContent = ["timed_out", "temporarily_unavailable"].includes(data.semanticFallback) ? "Retry search" : "Search";
      const fallback = Object.hasOwn(fallbackMessages, data.semanticFallback) ? fallbackMessages[data.semanticFallback] : "";
      message(data.method === "keyword" ? "Searched project wording." + (fallback ? " " + fallback : "")
        : data.partialSemanticCount || data.semanticCount < data.searchedCount
          ? "Matched wording and meaning. Some passages were searched by wording only." : "Matched project wording and meaning.");
    } catch { if (current === viewSequence) unavailable(); }
    finally { el("search").disabled = false; }
  };
  el("query").oninput = () => { el("search").textContent = "Search"; };
  el("search").onclick = search;
  el("query").onkeydown = event => { if (event.key === "Enter") search(event); };
  bindDirectory();
  bindComposer();
}
`;
