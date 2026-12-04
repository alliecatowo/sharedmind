import type { ProjectEntry, ProjectPerson, ProjectRole } from "./project-handoff";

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
