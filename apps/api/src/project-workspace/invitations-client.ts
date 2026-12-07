// Runs inside the workspace iframe. A single-use URL stays in this panel until it closes.
export const invitationsClient = String.raw`
let inviteSequence = 0;
let inviteBusy = false;
let selectedInviteEntry = null;
let inviteTrigger = null;
let rootInviteEntry = null;
let expireInvite;
let inviteExpiresAt = 0;
const unconfirmedIssues = new Set();

function canInvite() {
  return !ended && project?.role === "owner" && writeScope && canCall();
}
function clearInvitation() {
  inviteSequence++;
  inviteBusy = false;
  selectedInviteEntry = null;
  inviteTrigger = null;
  show("inviteSource",false);
  el("inviteSourceText").textContent = "";
  el("inviteSourceLink").removeAttribute("href");
  clearTimeout(expireInvite);
  inviteExpiresAt = 0;
  el("inviteUrl").value = "";
  el("inviteNotice").textContent = "";
  el("inviteExpires").textContent = "";
  el("inviteHeading").textContent = "Invite a teammate";
  el("inviteRole").value = "viewer";
  el("inviteDays").value = "1";
  el("inviteRole").disabled = el("inviteDays").disabled = false;
  el("generateInvite").disabled = false;
  el("manageInvites").removeAttribute("href");
  el("invite").setAttribute("aria-expanded", "false");
  show("invitePanel", false);
  show("inviteResult", false);
}
function showInvitationAccess() {
  show("inviteActions", project.role === "owner");
  show("invite", canInvite());
  show("inviteFallback", project.role === "owner" && !canInvite());
  el("inviteFallback").href = projectLink(project.projectId) + "#project-people-head";
}
function invitationChoices() {
  const editor = el("inviteRole").value === "editor";
  el("inviteEffect").textContent = editor
    ? "Editors can add and edit entries, export them, and connect a read-only project reader."
    : "Viewers can read and export entries and connect a read-only project reader.";
  el("generateInvite").textContent = editor ? "Create editor link" : "Create viewer link";
}
function checkExistingInvitation() {
  show("inviteOptions", false);
  show("inviteResult", false);
  el("inviteNotice").textContent = "A link may already have been created. In the project’s People section, choose Invite by link to check or revoke unused links.";
}
function openInvitation(entry = rootInviteEntry, trigger = el("invite")) {
  if (!project) return;
  if (!canInvite()) {
    message(project.role === "owner" ? "Open this project on SharedMind to invite a teammate." : "Only the project owner can invite a teammate.");
    return;
  }
  clearInvitation();
  selectedInviteEntry = entry;
  inviteTrigger = trigger;
  if (entry) {
    el("inviteSourceLink").href = editSource(site,project.projectId,entry.id);
    el("inviteSourceText").textContent = entry.excerpt || "";
    show("inviteSource",true);
  }
  el("inviteHeading").textContent = "Invite to " + project.title;
  el("manageInvites").href = projectLink(project.projectId) + "#project-people-head";
  el("invite").setAttribute("aria-expanded", "true");
  invitationChoices();
  show("invitePanel", true);
  show("inviteOptions", true);
  if (unconfirmedIssues.has(project.projectId)) checkExistingInvitation();
  el("inviteHeading").focus();
}
function privateInvitation(result, projectId, role, entryId) {
  const data = result?.structuredContent;
  const receipt = result?._meta?.["sharedmind/project-invite"];
  if (result?.isError || data?.status !== "issued" || data.projectId !== projectId || data.role !== role || data.entryId !== entryId ||
      receipt?.projectId !== projectId || receipt.role !== role || receipt.entryId !== entryId || receipt.expiresAt !== data.expiresAt ||
      typeof receipt.url !== "string" || typeof receipt.expiresAt !== "string" || !(Date.parse(receipt.expiresAt) > Date.now())) return null;
  // Compare the raw URL, rejecting alternate hosts, credentials, query strings and encoded fragments.
  const prefix = site + "/projects/#invite=smpi_";
  const token = receipt.url.slice(prefix.length);
  return receipt.url.startsWith(prefix) && token.length === 43 && /^[A-Za-z0-9_-]+$/.test(token) ? receipt : null;
}
async function issueInvitation(event) {
  if (!event.isTrusted || !canInvite() || inviteBusy || el("invitePanel").hidden || el("inviteOptions").hidden) return;
  const projectId = project.projectId;
  if (unconfirmedIssues.has(projectId)) { checkExistingInvitation(); return; }
  const entryId = selectedInviteEntry?.id;
  const role = el("inviteRole").value;
  const days = Number(el("inviteDays").value);
  if (!["viewer","editor"].includes(role) || ![1,7].includes(days)) return;
  const seq = ++inviteSequence;
  const current = () => seq === inviteSequence && canInvite() && project.projectId === projectId &&
    el("inviteRole").value === role && Number(el("inviteDays").value) === days;
  const args = { projectId, ...(entryId && { entryId }), role, days, idempotencyKey:newKey("invite-") };
  inviteBusy = true;
  el("generateInvite").disabled = true;
  el("inviteNotice").textContent = "Checking owner access…";
  let issued = false;
  try {
    const review = await callTool("prepare_project_invite_link", args);
    if (!current()) return;
    const ready = review?.structuredContent;
    const proof = review?._meta?.["sharedmind/project-invite-review"]?.proof;
    if (review?.isError || ready?.status !== "ready" || ready.projectId !== projectId || ready.role !== role || ready.entryId !== entryId ||
        ready.days !== days || typeof proof !== "string" || !proof) throw new Error();
    issued = true;
    unconfirmedIssues.add(projectId);
    el("inviteRole").disabled = el("inviteDays").disabled = true;
    el("inviteNotice").textContent = "Creating your invitation…";
    const result = await callTool("create_project_invite_link", { ...args, proof });
    if (!current()) return;
    const link = privateInvitation(result, projectId, role, entryId);
    if (!link) throw new Error();
    unconfirmedIssues.delete(projectId);
    show("inviteOptions", false);
    show("inviteResult", true);
    el("inviteUrl").value = link.url;
    el("inviteExpires").textContent = "Expires " + new Date(link.expiresAt).toLocaleString();
    el("inviteNotice").textContent = "Share this " + role + " link privately with your teammate.";
    el("copyInvite").focus();
    inviteExpiresAt = Date.parse(link.expiresAt);
    expireInvite = setTimeout(() => {
      if (seq !== inviteSequence) return;
      clearInvitation();
      message("This invitation has expired.");
    }, Math.min(inviteExpiresAt - Date.now(), 2147483647));
  } catch {
    if (!current()) return;
    // The server may have committed even when the host lost its response.
    unavailable();
    el("website").href = projectLink(projectId) + "#project-people-head";
    message(issued ? "The link could not be confirmed. Check People on SharedMind for an existing link before creating another."
      : "Owner access could not be verified. Open the project on SharedMind to check your access.");
  } finally {
    if (seq === inviteSequence) {
      inviteBusy = false;
      el("generateInvite").disabled = false;
    }
  }
}
function bindInvitations() {
  window.addEventListener("pagehide", clearInvitation);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden && !el("invitePanel").hidden) clearInvitation();
  });
  el("invite").onclick = () => openInvitation();
  el("closeInvite").onclick = () => { const trigger = inviteTrigger; clearInvitation(); trigger?.focus(); };
  const change = () => {
    inviteSequence++;
    inviteBusy = false;
    el("generateInvite").disabled = false;
    el("inviteNotice").textContent = "";
    invitationChoices();
  };
  el("inviteRole").onchange = el("inviteDays").onchange = change;
  el("generateInvite").onclick = issueInvitation;
  el("copyInvite").onclick = async event => {
    const input = el("inviteUrl");
    if (!event.isTrusted || !canInvite() || el("inviteResult").hidden || !input.value) return;
    if (Date.now() >= inviteExpiresAt) { clearInvitation(); message("This invitation has expired."); return; }
    const seq = inviteSequence;
    try {
      await navigator.clipboard.writeText(input.value);
      if (seq === inviteSequence) el("inviteNotice").textContent = "Invitation link copied.";
    } catch {
      if (seq !== inviteSequence) return;
      input.focus();
      input.select();
      el("inviteNotice").textContent = "Link selected. Use your device’s Copy action.";
    }
  };
}
`;
