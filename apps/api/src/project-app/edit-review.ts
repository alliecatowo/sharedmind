// Both components compare the same entry version before offering a fresh private review.
export const projectEditClient = String.raw`
function editCredit(entry) {
  const handle = value => value ? "@" + value : "former member";
  return "Version " + entry.expectedVersion + " · Written by " + handle(entry.authorHandle) + " · Last edited by " + handle(entry.editorHandle);
}
function validEdit(meta) {
  return meta?.operation === "edit" && typeof meta.projectId === "string" && typeof meta.entryId === "string" &&
    Number.isSafeInteger(meta.expectedVersion) && meta.expectedVersion > 0 && typeof meta.previousText === "string" &&
    (meta.authorHandle === null || typeof meta.authorHandle === "string") &&
    (meta.editorHandle === null || typeof meta.editorHandle === "string");
}
function matchesEdit(meta, entry) {
  return validEdit(meta) && meta.projectId === entry.projectId && meta.entryId === entry.entryId && meta.expectedVersion === entry.expectedVersion;
}
function editSource(site, projectId, entryId) {
  const url = new URL("/projects/",site);
  url.searchParams.set("id",projectId);
  url.hash = "entry-" + encodeURIComponent(entryId);
  return url.href;
}
async function readCurrentEdit(entry, active) {
  let cursor, revision;
  const seen = new Set();
  while (active()) {
    const args = {projectId:entry.projectId};
    if (cursor) args.cursor = cursor;
    const response = await callTool("get_project_context",args);
    if (!active()) return null;
    const view = response?.structuredContent;
    if (response?.isError || view?.projectId !== entry.projectId || !["owner","editor"].includes(view.role) ||
        !Number.isSafeInteger(view.revision) || (revision !== undefined && revision !== view.revision) || !Array.isArray(view.entries)) return null;
    revision = view.revision;
    const latest = view.entries.find(item => item.id === entry.entryId);
    if (latest) {
      if (!Number.isSafeInteger(latest.version) || latest.version < entry.expectedVersion || typeof latest.text !== "string" || latest.kind !== entry.kind) return null;
      return {projectId:entry.projectId,entryId:entry.entryId,kind:latest.kind,expectedVersion:latest.version,
        previousText:latest.text,authorHandle:latest.author?.handle ?? null,editorHandle:latest.updatedBy?.handle ?? null};
    }
    cursor = view.nextCursor;
    if (!cursor || cursor.atRevision !== revision || !Number.isSafeInteger(cursor.beforeRevision) ||
        seen.has(cursor.beforeRevision) || seen.size >= 11) return null;
    seen.add(cursor.beforeRevision);
  }
  return null;
}
`;
