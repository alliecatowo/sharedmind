"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  CheckCheck,
  ChevronRight,
  ClipboardList,
  FileOutput,
  FolderOpen,
  History,
  ListTodo,
  Mail,
  MessageCircle,
  NotebookPen,
  Pencil,
  Plus,
  Share2,
  UserPlus,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { dateText, ErrorBox, errorText } from "@/components/shared";
import { ContextSearch } from "@/components/context-search";
import { ProjectActivity } from "@/components/project-activity";
import { ProjectEntryBody } from "@/components/project-writing";
import { ProjectMemory } from "@/components/project-memory";
import { ProjectSourceAccess, respondToProjectInvite } from "@/components/project-source-access";
import { projectSourcePath } from "@/lib/navigation";
import { ProjectInviteLinks } from "@/components/project-invite-links";
import { ProjectFollow } from "@/components/project-follow";
import { ProjectReaders } from "@/components/project-readers";
import { DialogFooter } from "@/components/ui/dialog";
import {
  EntryEditor,
  Handoff,
  InviteMember,
  NewProject,
  ProjectChat,
  ProjectDialog,
  RoleSelect,
} from "@/components/project-dialogs";
import { api, useResource } from "@/lib/api";
import { webEnvironment } from "@/lib/site-environment";
import type { ProjectEntry, ProjectKind, ProjectPerson, ProjectRole } from "@/lib/project-handoff";
import {
  projectPath,
  projectUrl,
  type Member,
  type MemberRole,
  type ProjectDetail,
  type ProjectIndex,
  type ProjectInvite,
} from "@/lib/projects";

const sections = [
  {
    kind: "brief",
    title: "Project brief",
    icon: BookOpen,
    empty: "Set out the goal and what a good outcome looks like.",
  },
  {
    kind: "decision",
    title: "Decisions",
    icon: CheckCheck,
    empty: "Record a choice and the reason behind it.",
  },
  { kind: "task", title: "Tasks", icon: ListTodo, empty: "Write down the next step and who will take it." },
  {
    kind: "note",
    title: "Notes",
    icon: NotebookPen,
    empty: "Keep a reference or an observation for the group.",
  },
] as const;

const roleLabel: Record<ProjectRole, string> = { owner: "Owner", editor: "Editor", viewer: "Viewer" };

function PersonMark({ person }: { person: ProjectPerson }) {
  const initials = person.displayName
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((s) => Array.from(s)[0])
    .join("");
  return (
    <span aria-hidden="true" className="project-person-mark">
      {initials}
    </span>
  );
}

function Invitation({ invite, reload }: { invite: ProjectInvite; reload: () => Promise<void> }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function respond(decision: "accept" | "decline") {
    setBusy(true);
    setError("");
    try {
      await respondToProjectInvite(invite, decision);
      if (decision === "accept") router.push(projectUrl(invite.projectId));
      else await reload();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="project-invite-row">
      <Mail size={20} aria-hidden="true" />
      <div>
        <h3>{invite.title}</h3>
        <p>
          {invite.owner.displayName} invited you as {invite.role === "editor" ? "an editor" : "a viewer"}.
        </p>
        {error && <ErrorBox message={error} />}
      </div>
      <div className="project-actions">
        <Button variant="outline" size="sm" disabled={busy} onClick={() => respond("decline")}>
          Decline
        </Button>
        <Button size="sm" disabled={busy} onClick={() => respond("accept")}>
          Accept
        </Button>
      </div>
    </div>
  );
}

function ProjectLibrary() {
  const resource = useResource<ProjectIndex>("/projects", 30000);
  const [creating, setCreating] = useState(false);
  const router = useRouter();
  const projects = resource.data?.projects ?? [];
  const invites = resource.data?.invitations ?? [];
  return (
    <div className="workspace-ui project-workspace">
      <header className="project-library-head">
        <div>
          <h1>Projects</h1>
          <p>Pick up work you share with other people.</p>
        </div>
        <Button onClick={() => setCreating(true)}>
          <Plus />
          New project
        </Button>
      </header>
      {resource.error && (
        <>
          <ErrorBox message={resource.error} />
          <Button variant="outline" onClick={resource.reload}>
            Try again
          </Button>
        </>
      )}
      {resource.loading && !resource.data && <p role="status">Loading projects…</p>}
      {invites.length > 0 && (
        <section className="project-invitations">
          <h2>Invitations</h2>
          {invites.map((i) => (
            <Invitation key={i.id} invite={i} reload={resource.reload} />
          ))}
        </section>
      )}
      {resource.data &&
        (projects.length ? (
          <section aria-labelledby="your-projects">
            <div className="project-index-heading">
              <h2 id="your-projects">Your projects</h2>
              <span>{projects.length}</span>
            </div>
            <div className="project-index">
              {projects.map((p) => (
                <Link href={projectUrl(p.id)} key={p.id} className="project-index-row">
                  <span className="project-index-mark">
                    <FolderOpen aria-hidden="true" />
                  </span>
                  <div>
                    <h3>{p.title}</h3>
                    <p>
                      {p.owner.displayName} · {roleLabel[p.role]} access
                    </p>
                  </div>
                  <span className="project-row-date">{dateText(p.updatedAt)}</span>
                  <ChevronRight size={17} aria-hidden="true" />
                </Link>
              ))}
            </div>
          </section>
        ) : (
          <section className="project-empty-library">
            <FolderOpen aria-hidden="true" size={34} strokeWidth={1.3} />
            <div>
              <h2>Start your first shared project</h2>
              <p>Give the project a name, write a brief, and invite someone to work with you.</p>
              <button className="text-link" onClick={() => setCreating(true)}>
                Create a project <ArrowRight size={15} />
              </button>
            </div>
          </section>
        ))}
      {creating && (
        <NewProject
          onClose={() => setCreating(false)}
          onOpen={(id) => {
            setCreating(false);
            router.push(projectUrl(id));
          }}
        />
      )}
    </div>
  );
}

function ManageMember({
  projectId,
  member,
  onSaved,
  onClose,
}: {
  projectId: string;
  member: Member;
  onSaved: () => Promise<void>;
  onClose: () => void;
}) {
  const [role, setRole] = useState<MemberRole>(member.role);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function submit(remove: boolean) {
    setBusy(true);
    setError("");
    try {
      await api(
        projectPath(projectId) + "/members/" + encodeURIComponent(member.id),
        remove ? undefined : { role },
        remove ? "DELETE" : "PATCH",
      );
      await onSaved();
      onClose();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  const removeAction = member.state === "invited" ? "Cancel invitation" : "Remove access";
  return (
    <ProjectDialog
      title={member.person.displayName}
      description={
        confirm
          ? "They will need another invitation to open this project. Copies they already have can still be read."
          : "Choose what this person can do in the project."
      }
      onClose={onClose}
      busy={busy}
    >
      {error && <ErrorBox message={error} />}
      {confirm ? (
        <DialogFooter>
          <Button variant="outline" onClick={() => setConfirm(false)} disabled={busy}>
            Back
          </Button>
          <Button variant="destructive" onClick={() => submit(true)} disabled={busy}>
            {removeAction}
          </Button>
        </DialogFooter>
      ) : (
        <div className="project-form">
          <RoleSelect value={role} onChange={setRole} />
          <DialogFooter>
            <Button variant="outline" disabled={busy} onClick={() => setConfirm(true)}>
              {removeAction}
            </Button>
            <Button disabled={busy || role === member.role} onClick={() => submit(false)}>
              Save role
            </Button>
          </DialogFooter>
        </div>
      )}
    </ProjectDialog>
  );
}

type Panel =
  | { kind: "entry"; type: ProjectKind; entry?: ProjectEntry }
  | { kind: "share"; entryId: string }
  | { kind: "member"; member: Member }
  | { kind: "activity" | "chat" | "invite" | "handoff" | "leave" | "memory" | "invite-link" }
  | { kind: "delete"; revision: number }
  | null;

function subscribeToFragment(notify: () => void) {
  window.addEventListener("hashchange", notify);
  return () => window.removeEventListener("hashchange", notify);
}

function focusProjectSource(element: HTMLElement | null) {
  if (!element) return;
  element.focus({ preventScroll: true });
  element.scrollIntoView({ block: "center" });
}

function ProjectCanvas({ id }: { id: string }) {
  const router = useRouter();
  const resource = useResource<ProjectDetail>(projectPath(id), 20000);
  const [panel, setPanel] = useState<Panel>(null);
  const [leaving, setLeaving] = useState(false);
  const [leaveError, setLeaveError] = useState("");
  const fragment = useSyncExternalStore(subscribeToFragment, () => window.location.hash, () => "");
  const citedId = fragment.startsWith("#entry-") ? fragment.slice(7) : "";
  const citedEntryAvailable = resource.data?.entries.some(entry => entry.id === citedId);
  const lastCitation = useRef("");
  const unavailableNotice = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (citedEntryAvailable === undefined) return;
    const navigated = lastCitation.current !== citedId;
    lastCitation.current = citedId;
    // On a refresh, leave focus wherever the reader has moved it.
    if (!citedId || (!navigated && document.activeElement !== document.body)) return;
    focusProjectSource(citedEntryAvailable ? document.getElementById("entry-" + citedId) : unavailableNotice.current);
  }, [citedId, citedEntryAvailable]);
  const close = () => {
    setPanel(null);
    if (window.location.hash === "#activity") {
      window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search);
      window.dispatchEvent(new Event("hashchange"));
    }
  };
  function focusEntry(entryId: string) {
    focusProjectSource(document.getElementById("entry-" + entryId) ?? unavailableNotice.current);
  }
  function openEntry(entryId: string) {
    // Replace #activity directly so Next cannot restore an intermediate, fragmentless URL.
    setPanel(null);
    const next = "#entry-" + encodeURIComponent(entryId);
    if (window.location.hash !== next) window.location.replace(next);
    else requestAnimationFrame(() => focusEntry(entryId));
  }
  async function exitProject(expectedRevision?: number) {
    setLeaving(true);
    setLeaveError("");
    try {
      if (expectedRevision !== undefined) await api(projectPath(id), { expectedRevision }, "DELETE");
      else await api(projectPath(id) + "/leave", {});
      router.replace("/projects/");
    } catch (e) {
      setLeaveError(errorText(e));
      setLeaving(false);
      await resource.reload();
    }
  }
  const sharedEntry = panel?.kind === "share" ? resource.data?.entries.find(entry => entry.id === panel.entryId) : null;
  if (panel?.kind === "share" && !sharedEntry) setPanel(null);
  if (panel?.kind === "memory" && (!resource.data || resource.data.project.role === "viewer")) {
    setPanel(null);
  }
  const back = (
    <Link href="/projects/" className="project-back">
      <ArrowLeft size={15} aria-hidden="true" />
      All projects
    </Link>
  );
  const source = projectSourcePath(id, citedId);
  if (!resource.data && source && (resource.status === 404 || resource.status === 401))
    return <div className="project-workspace">{back}<ProjectSourceAccess key={source} id={id} source={source}
      expired={resource.status === 401} reload={resource.reload} /></div>;
  if (!resource.data)
    return (
      <div className="project-workspace">
        {back}
        {resource.error ? (
          <>
            <ErrorBox message={resource.error} />
            <Button variant="outline" onClick={resource.reload}>
              Try again
            </Button>
          </>
        ) : (
          <p role="status">Opening project…</p>
        )}
      </div>
    );
  const { project, entries, members } = resource.data;
  const writable = project.role !== "viewer";
  const owner = project.role === "owner";
  const activeMembers = members.filter((m) => m.state === "active");
  return (
    <div className="workspace-ui project-workspace">
      {back}
      <header className="project-canvas-head">
        <div>
          <h1>{project.title}</h1>
          <p>
            {roleLabel[project.role]} access <span aria-hidden="true">·</span>{" "}
            <a className="project-people-link" href="#project-people-head">
              {activeMembers.length === 1
                ? `With ${project.role === "owner" ? activeMembers[0].person.displayName : project.owner.displayName}`
                : `${1 + activeMembers.length} ${activeMembers.length ? "people" : "person"}`}
            </a>{" "}
            <span aria-hidden="true">·</span> Revision {project.revision}
          </p>
        </div>
        <div className="project-head-actions">
          {webEnvironment !== "development" && (
            <Button onClick={() => setPanel({ kind: "chat" })}><MessageCircle />Ask in ChatGPT</Button>
          )}
          <ContextSearch key={project.id + "-" + project.revision} endpoint={projectPath(id) + "/search"} scope="project"
            onSelect={openEntry} />
          <Button variant="outline" onClick={() => setPanel({ kind: "activity" })}><History />Activity</Button>
          {writable && (
            <Button variant="outline" onClick={() => setPanel({ kind: "memory" })}>
              <BookOpen />
              Add from my memories
            </Button>
          )}
          <Button variant="outline" onClick={() => setPanel({ kind: "handoff" })}>
            <FileOutput />
            Prepare handoff
          </Button>
        </div>
      </header>
      {citedId && !citedEntryAvailable && (
        <p role="status" tabIndex={-1} ref={unavailableNotice} className="project-citation-notice">
          This entry is unavailable in this project.
        </p>
      )}
      {resource.error && <ErrorBox message={resource.error} />}
      <div className="project-layout">
        <div className="project-canvas">
          {sections.map((section) => {
            const items = entries.filter((e) => e.kind === section.kind);
            return (
              <section
                className={"project-section project-section-" + section.kind}
                aria-labelledby={"section-" + section.kind}
                key={section.kind}
              >
                <header className="project-section-head">
                  <section.icon size={18} aria-hidden="true" />
                  <h2 id={"section-" + section.kind}>{section.title}</h2>
                  {writable && (
                    <Button
                      variant="ghost"
                      size="sm"
                      aria-label={"Add " + section.kind}
                      onClick={() => setPanel({ kind: "entry", type: section.kind })}
                    >
                      <Plus size={14} />
                      Add
                    </Button>
                  )}
                </header>
                {items.map((entry) => (
                  <article key={entry.id} id={"entry-" + entry.id} tabIndex={-1} className="project-entry"
                    aria-current={citedId === entry.id ? "location" : undefined}
                    aria-label={citedId === entry.id ? "Cited " + entry.kind : undefined}>
                    <ProjectEntryBody entry={entry} projectId={id} writable={writable} reload={resource.reload} />
                    <footer>
                      <span>
                        {entry.author?.displayName ?? "Unavailable contributor"}
                        {entry.authoringChannel === "assistant" && " via assistant"} ·{" "}
                        {dateText(entry.createdAt)}
                        {entry.version > 1 && (
                          <>
                            {" "}
                            · Edited by {entry.updatedBy?.displayName ?? "unavailable contributor"}
                            {entry.updatedVia === "assistant" && " via assistant"} · v{entry.version}
                          </>
                        )}
                      </span>
                      <div className="flex flex-wrap items-center justify-end gap-x-3">
                        {projectSourcePath(project.id, entry.id) && (
                          <button type="button" className="project-edit"
                            aria-label={"Share " + entry.kind + ": " + entry.text.slice(0, 50)}
                            onClick={() => setPanel({ kind: "share", entryId: entry.id })}>
                            <Share2 size={13} aria-hidden="true" /> Share
                          </button>
                        )}
                        {writable && (
                          <button
                            className="project-edit"
                            aria-label={"Edit " + section.kind + ": " + entry.text.slice(0, 50)}
                            onClick={() => setPanel({ kind: "entry", type: section.kind, entry })}
                          >
                            <Pencil size={13} aria-hidden="true" />
                            Edit
                          </button>
                        )}
                      </div>
                    </footer>
                  </article>
                ))}
                {!items.length && (
                  <p className="project-section-empty">{writable ? section.empty : "No entries yet."}</p>
                )}
              </section>
            );
          })}
        </div>
        <aside className="project-people" aria-labelledby="project-people-head">
          <h2 id="project-people-head">People</h2>
          <div className="project-person">
            <PersonMark person={project.owner} />
            <div>
              <strong>{project.owner.displayName}</strong>
              <small>Owner</small>
            </div>
          </div>
          {members.map((m) => (
            <div className="project-person" key={m.id}>
              <PersonMark person={m.person} />
              <div>
                <strong>{m.person.displayName}</strong>
                <small>
                  {roleLabel[m.role]}
                  {m.state === "invited" && " · Invited"}
                </small>
              </div>
              {owner && (
                <button
                  className="project-edit"
                  aria-label={"Manage " + m.person.displayName}
                  onClick={() => setPanel({ kind: "member", member: m })}
                >
                  <Pencil size={15} aria-hidden="true" />
                </button>
              )}
            </div>
          ))}
          {owner ? (
            <div className="project-head-actions mt-3">
              <Button size="sm" onClick={() => setPanel({ kind: "invite-link" })}>Invite by link</Button>
              <Button variant="outline" size="sm" onClick={() => setPanel({ kind: "invite" })}>
                <UserPlus size={15} />
                Invite a connection
              </Button>
            </div>
          ) : (
            <button
              className="project-leave"
              onClick={() => {
                setLeaveError("");
                setPanel({ kind: "leave" });
              }}
            >
              Leave project
            </button>
          )}
          <p className="project-access-note">
            <ClipboardList aria-hidden="true" size={16} />
            Members can read and export the entries in this project.
          </p>
          <ProjectFollow projectId={project.id} revision={project.revision} openHandoff={() => setPanel({ kind: "handoff" })} />
          <ProjectReaders projectId={project.id} role={project.role} projectRevision={project.revision} />
          {owner && (
            <button
              className="project-leave"
              onClick={() => {
                setLeaveError("");
                setPanel({ kind: "delete", revision: project.revision });
              }}
            >
              Delete project
            </button>
          )}
        </aside>
      </div>
      {(panel?.kind === "activity" || (!panel && fragment === "#activity")) && (
        <ProjectActivity key={project.role} id={id} revision={project.revision} close={close} openEntry={openEntry} focusEntry={focusEntry} />
      )}
      {panel?.kind === "entry" && writable && (
        <EntryEditor
          project={project}
          kind={panel.type}
          original={panel.entry}
          onClose={close}
          onSaved={resource.reload}
        />
      )}
      {panel?.kind === "invite-link" && owner && <ProjectInviteLinks project={project} onClose={close} />}
      {sharedEntry && <ProjectInviteLinks key={sharedEntry.id + project.role} project={project} entry={sharedEntry} onClose={close} refreshProject={resource.reload} />}
      {panel?.kind === "invite" && owner && (
        <InviteMember project={project} members={members} onClose={close} onSaved={resource.reload} onInviteByLink={() => setPanel({ kind: "invite-link" })} />
      )}
      {panel?.kind === "member" && owner && (
        <ManageMember projectId={id} member={panel.member} onClose={close} onSaved={resource.reload} />
      )}
      {panel?.kind === "memory" && writable && (
        <ProjectMemory detail={resource.data} onClose={close} reloadProject={resource.reload} />
      )}
      {panel?.kind === "chat" && <ProjectChat project={project} onClose={close} />}
      {panel?.kind === "handoff" && <Handoff project={project} onClose={close} onAskInChat={() => setPanel({ kind: "chat" })} />}
      {panel?.kind === "delete" && owner && (
        <ProjectDialog
          title="Delete this project?"
          description={`Permanently remove ${project.title}, its entries, and everyone's access. Copies people already exported can still be read.`}
          onClose={close}
          busy={leaving}
        >
          {leaveError && <ErrorBox message={leaveError} />}
          {panel.revision !== project.revision && (
            <p role="status">
              The project changed. Close this dialog to review the new revision before deleting.
            </p>
          )}
          <DialogFooter>
            <Button variant="outline" disabled={leaving} onClick={close}>
              Keep project
            </Button>
            <Button
              variant="destructive"
              disabled={leaving || panel.revision !== project.revision}
              onClick={() => exitProject(panel.revision)}
            >
              Confirm deletion
            </Button>
          </DialogFooter>
        </ProjectDialog>
      )}
      {panel?.kind === "leave" && !owner && (
        <ProjectDialog
          title="Leave this project?"
          description="Your entries will stay with the group. You will need a new invitation to return."
          onClose={close}
          busy={leaving}
        >
          {leaveError && <ErrorBox message={leaveError} />}
          <DialogFooter>
            <Button variant="outline" disabled={leaving} onClick={close}>
              Stay
            </Button>
            <Button variant="destructive" disabled={leaving} onClick={() => exitProject()}>
              Leave project
            </Button>
          </DialogFooter>
        </ProjectDialog>
      )}
    </div>
  );
}

export function Projects() {
  const id = useSearchParams().get("id");
  return id ? <ProjectCanvas key={id} id={id} /> : <ProjectLibrary />;
}
