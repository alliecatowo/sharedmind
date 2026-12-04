import { api, ApiError } from "./api";
import type { ProjectEntry, ProjectHandoff, ProjectPerson, ProjectRole } from "./project-handoff";

export type MemberRole = Exclude<ProjectRole, "owner">;
export type Project = {
  id: string;
  title: string;
  role: ProjectRole;
  revision: number;
  updatedAt: string;
  owner: ProjectPerson;
};
export type Member = { id: string; person: ProjectPerson; role: MemberRole; state: "invited" | "active" };
export type ProjectDetail = { project: Project; entries: ProjectEntry[]; members: Member[] };
export type ProjectInvite = {
  id: string;
  projectId: string;
  title: string;
  role: MemberRole;
  owner: ProjectPerson;
};
export type ProjectIndex = { projects: Project[]; invitations: ProjectInvite[] };

export const projectPath = (id: string) => `/projects/${encodeURIComponent(id)}`;
export const projectUrl = (id: string) => `/projects/?id=${encodeURIComponent(id)}`;

// The preview may have been open for some time. Recheck live access and its
// revision before reading any additional pages or releasing the snapshot.
export async function readFullHandoff(
  projectId: string,
  expectedRevision: number,
): Promise<ProjectHandoff> {
  const path = projectPath(projectId) + "/handoff";
  const first = await api<ProjectHandoff>(path);
  const entries: ProjectEntry[] = [];
  const ids = new Set<string>();
  const total = first.entries.length + first.omittedCount;
  let page = first;
  let previousBefore = Infinity;
  const incomplete = () => new Error("The service returned an incomplete handoff. Try again.");
  while (true) {
    if (page.projectId !== projectId || page.revision !== expectedRevision) {
      throw new ApiError("This project changed. Refresh the preview before exporting.", 409);
    }
    for (const entry of page.entries) {
      if (ids.has(entry.id)) throw incomplete();
      entries.push(entry);
      ids.add(entry.id);
    }
    if (entries.length + page.omittedCount !== total) throw incomplete();
    if (!page.omittedCount) return { ...first, entries, omittedCount: 0, nextCursor: null };
    const cursor = page.nextCursor;
    if (
      !cursor ||
      !page.entries.length ||
      cursor.atRevision !== expectedRevision ||
      cursor.beforeRevision >= previousBefore
    )
      throw incomplete();
    previousBefore = cursor.beforeRevision;
    const query = new URLSearchParams({
      beforeRevision: String(cursor.beforeRevision),
      atRevision: String(cursor.atRevision),
    });
    page = await api<ProjectHandoff>(path + "?" + query.toString());
  }
}
