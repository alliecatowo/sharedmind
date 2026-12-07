// An account's review point advances only when they click the matching page's save button.
export const catchupClient = String.raw`
let catchupSequence = 0;
let catchupPage = null;
let catchupBusy = false;

function clearCatchup() {
  catchupSequence++;
  catchupPage = null;
  catchupBusy = false;
  show("catchupPanel", false);
  el("changesList").replaceChildren();
  el("catchupSummary").textContent = el("catchupGap").textContent = el("catchupNotice").textContent = el("catchupHint").textContent = "";
  show("catchupMore", false);
  show("catchupSave", false);
}
function catchupUnavailable(text) {
  // A failed read can mean that access changed. Remove the old workspace as well as the review token.
  unavailable();
  message(text);
}
function showCatchupPage(page) {
  catchupPage = page;
  const reviewed = page.reviewedThrough;
  const first = reviewed === null;
  el("catchupSummary").textContent = first
    ? "You haven’t saved a place in this project. Showing available project history."
    : "Your last saved place is revision " + reviewed + ".";
  el("catchupGap").textContent = page.completeFromRequestedRevision ? "" :
    "Recorded entry history begins at revision " + page.historyStartsAt + ". Earlier changes are unavailable.";
  const list = el("changesList");
  list.replaceChildren();
  for (const change of page.changes) {
    const item = document.createElement("li");
    const actor = change.actorHandle ? "@" + change.actorHandle : "A former contributor";
    const action = {added:"added", edited:"edited", withdrawn:"withdrew"}[change.action];
    const kind = Object.hasOwn(labels, change.kind) ? labels[change.kind].toLowerCase() : "entry";
    item.append(create("span", actor + " " + action + " a " + kind));
    item.append(create("small", "Revision " + change.revision + " · entry v" + change.entryVersion));
    const url = editSource(site, page.projectId, change.entryId);
    if (change.action !== "withdrawn" && change.currentEntryUrl === url) {
      const preview = change.currentEntryPreview;
      if (preview && typeof preview.text === "string" && Number.isSafeInteger(preview.version)) {
        item.append(create("small", "Current wording · v" + preview.version + (preview.truncated ? " · excerpt" : "")));
        const wording = create("p", preview.text);
        wording.dir = "auto";
        item.append(wording);
        if (Object.hasOwn(preview, "authorHandle") && Object.hasOwn(preview, "editorHandle")) {
          const author = preview.authorHandle ? "@" + preview.authorHandle : "former contributor";
          const editor = preview.editorHandle ? "@" + preview.editorHandle : "former contributor";
          item.append(create("small", "Author: " + author + (preview.version > 1 ? " · Latest editor: " + editor : "")));
        }
      }
      const link = create("a", "Read current " + kind);
      link.href = url;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      item.append(link);
    }
    list.append(item);
  }
  const empty = !page.changes.length;
  const range = "Through revision " + page.throughRevision + " of " + page.projectRevision + ".";
  el("catchupNotice").textContent = empty
    ? (first ? "No recorded entry changes. " : "No further recorded entry changes. ") + range
    : range;
  el("catchupSave").textContent = "Save through revision " + page.throughRevision;
  show("catchupSave", writeScope && (first || page.throughRevision > reviewed));
  show("catchupMore", !!page.nextCursor);
  el("catchupMore").textContent = "Next changes";
  el("catchupHint").textContent = writeScope
    ? "Saving updates your place across SharedMind. Browsing keeps your place unchanged."
    : "Your connection can read changes. To save your place, ";
  if (!writeScope) {
    const activity = create("a", "open project activity on SharedMind");
    activity.href = projectLink(page.projectId) + "#activity";
    activity.target = "_blank";
    activity.rel = "noopener noreferrer";
    el("catchupHint").append(activity, ".");
  }
}
async function loadCatchup(cursor = null) {
  if (!project || !canCall() || catchupBusy) return;
  const previous = catchupPage;
  const id = project.projectId;
  const seq = ++catchupSequence;
  catchupBusy = true;
  catchupPage = null;
  viewSequence++;
  clearInvitation();
  show("inviteActions", false);
  show("workspace", false);
  show("catchupPanel", true);
  el("catchupHeading").focus();
  el("changesList").replaceChildren();
  el("catchupSummary").textContent = el("catchupGap").textContent = el("catchupHint").textContent = "";
  el("catchupNotice").textContent = "Checking changes…";
  show("catchupSave", false);
  show("catchupMore", false);
  message("");
  try {
    const page = await read("get_project_catchup", cursor ? {projectId:id, cursor} : {projectId:id});
    if (seq !== catchupSequence || ended) return;
    if (page.projectId !== id || !Array.isArray(page.changes) || typeof page.reviewToken !== "string" ||
        !Number.isSafeInteger(page.throughRevision) || !Number.isSafeInteger(page.projectRevision) ||
        page.throughRevision > page.projectRevision ||
        (cursor && (!previous || page.projectRevision !== previous.projectRevision ||
          page.reviewedThrough !== previous.reviewedThrough || page.throughRevision <= previous.throughRevision))) {
      throw new Error("Unverified change page");
    }
    showCatchupPage(page);
  } catch {
    if (seq === catchupSequence && !ended) catchupUnavailable("Could not verify current changes. Reopen the project to check access and try again.");
  } finally { if (seq === catchupSequence) catchupBusy = false; }
}
async function saveCatchup(event) {
  if (!event.isTrusted || catchupBusy || !writeScope || !canCall() || !catchupPage) return;
  const page = catchupPage;
  const seq = ++catchupSequence;
  catchupBusy = true;
  catchupPage = null;
  show("catchupSave", false);
  show("catchupMore", false);
  el("catchupNotice").textContent = "Saving your place…";
  try {
    const result = await read("mark_project_reviewed", {
      projectId:page.projectId, throughRevision:page.throughRevision, reviewToken:page.reviewToken,
    });
    if (seq !== catchupSequence || ended) return;
    if (result.projectId !== page.projectId || !Number.isSafeInteger(result.reviewedThrough) || result.reviewedThrough < page.throughRevision)
      throw new Error("Unverified review point");
    el("catchupSummary").textContent = "Your saved place is revision " + result.reviewedThrough + ".";
    el("catchupGap").textContent = el("catchupHint").textContent = "";
    el("changesList").replaceChildren();
    el("catchupNotice").textContent = result.reviewedThrough < page.projectRevision
      ? "More changes remain after your saved place." : "Saved. You can return here after the next change.";
    el("catchupMore").textContent = "Check for changes";
    show("catchupMore", true);
    el("catchupMore").focus();
  } catch {
    if (seq === catchupSequence && !ended)
      catchupUnavailable("Could not confirm your saved place. Reopen the project and check your current place before trying again.");
  } finally { if (seq === catchupSequence) catchupBusy = false; }
}
function bindCatchup() {
  el("catchup").onclick = () => loadCatchup();
  el("catchupMore").onclick = () => loadCatchup(catchupPage?.nextCursor ?? null);
  el("catchupSave").onclick = saveCatchup;
  el("catchupClose").onclick = () => {
    clearCatchup();
    if (!project) return;
    show("workspace", true);
    showInvitationAccess();
    el("catchup").focus();
  };
}
`;
