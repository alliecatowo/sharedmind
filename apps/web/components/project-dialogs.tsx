"use client";

import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Copy, Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { ProjectWritingField } from "@/components/project-writing";
import { CopyButton, ErrorBox, errorText } from "@/components/shared";
import { api, ApiError, useResource, type Connection, type Profile } from "@/lib/api";
import {
  formatProjectHandoff,
  type ProjectEntry,
  type ProjectHandoff,
  type ProjectKind,
} from "@/lib/project-handoff";
import {
  projectPath,
  projectUrl,
  readFullHandoff,
  type Member,
  type MemberRole,
  type Project,
  type ProjectDetail,
} from "@/lib/projects";
import { webEnvironment } from "@/lib/site-environment";

export function ProjectDialog({
  title,
  description,
  onClose,
  onCloseAutoFocus,
  busy,
  children,
}: {
  title: string;
  description: string;
  busy?: boolean;
  onClose: () => void;
  onCloseAutoFocus?: (event: Event) => void;
  children: ReactNode;
}) {
  const [trigger] = useState(() =>
    document.activeElement instanceof HTMLElement ? document.activeElement : null,
  );
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogContent
        className="project-dialog"
        showCloseButton={!busy}
        onCloseAutoFocus={(event) => {
          onCloseAutoFocus?.(event);
          if (event.defaultPrevented) return;
          if (trigger?.isConnected) {
            event.preventDefault();
            trigger.focus();
          }
        }}
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        {children}
      </DialogContent>
    </Dialog>
  );
}

export function useWriteKey() {
  const last = useRef({ payload: "", key: "" });
  return (payload: unknown) => {
    const serialized = JSON.stringify(payload);
    if (last.current.payload !== serialized)
      last.current = { payload: serialized, key: crypto.randomUUID() };
    return last.current.key;
  };
}

export function NewProject({ onOpen, onClose }: { onOpen: (id: string) => void; onClose: () => void }) {
  const [title, setTitle] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const key = useWriteKey();
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!title.trim() || busy) return;
    setBusy(true);
    setError("");
    try {
      const name = title.trim();
      const { project } = await api<{ project: Project }>("/projects", {
        title: name,
        idempotencyKey: key(name),
      });
      onOpen(project.id);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <ProjectDialog
      title="New project"
      description="Start with a name. You can invite people once the project is open."
      busy={busy}
      onClose={onClose}
    >
      <form onSubmit={submit} className="project-form">
        <Label htmlFor="project-title">Project name</Label>
        <Input
          id="project-title"
          required
          autoFocus
          value={title}
          maxLength={100}
          onChange={(e) => setTitle(e.target.value)}
        />
        {error && <ErrorBox message={error} />}
        <DialogFooter>
          <Button disabled={busy || !title.trim()}>{busy ? "Creating…" : "Create project"}</Button>
        </DialogFooter>
      </form>
    </ProjectDialog>
  );
}

export function EntryEditor({
  project,
  kind,
  original,
  onClose,
  onSaved,
}: {
  project: Project;
  kind: ProjectKind;
  original?: ProjectEntry;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const [text, setText] = useState(original?.text ?? "");
  const [version, setVersion] = useState(original?.version);
  const profile = useResource<{ profile: Profile | null }>(
    original && project.role === "editor" ? "/profile" : null,
  );
  const mayWithdraw =
    !!original &&
    (project.role === "owner" ||
      (original.author?.agentId && original.author.agentId === profile.data?.profile?.agentId));
  const [withdraw, setWithdraw] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const key = useWriteKey();
  const path = projectPath(project.id);
  const current = useResource<ProjectDetail>(conflict ? path : null);
  const latest = current.data?.entries.find((e) => e.id === original?.id);
  async function save(event: FormEvent) {
    event.preventDefault();
    if (busy || conflict || (!withdraw && !text.trim())) return;
    setBusy(true);
    setError("");
    const body = original
      ? withdraw
        ? { expectedVersion: version }
        : { text: text.trim(), expectedVersion: version }
      : { kind, text: text.trim() };
    try {
      await api(
        path + "/entries" + (original ? "/" + encodeURIComponent(original.id) : ""),
        {
          ...body,
          idempotencyKey: key(body),
        },
        withdraw ? "DELETE" : original ? "PATCH" : "POST",
      );
      await onSaved();
      onClose();
    } catch (e) {
      if (original && e instanceof ApiError && e.status === 409) {
        setWithdraw(false);
        setConflict(true);
      } else setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <ProjectDialog
      title={withdraw ? "Withdraw this entry?" : `${original ? "Edit" : "Add"} ${kind}`}
      description={
        withdraw
          ? "This removes the entry from the project and future handoffs. Copies already exported can still be read."
          : `Everyone in ${project.title} can read this entry.`
      }
      onClose={onClose}
      busy={busy}
    >
      <form onSubmit={save} className="project-form">
        {withdraw ? (
          <p className="project-entry-text">{original?.text}</p>
        ) : (
          <ProjectWritingField label={original ? "Your edit" : "Entry text"} value={text} onChange={setText} />
        )}
        {error && <ErrorBox message={error} />}
        {conflict && (
          <div className="project-conflict" role="alert">
            <strong>Someone updated this entry.</strong>
            <p>Your edit is above. Compare it with the latest version before saving.</p>
            {current.error && (
              <>
                <ErrorBox message={current.error} />
                <Button type="button" variant="outline" onClick={current.reload}>
                  Retry comparison
                </Button>
              </>
            )}
            {current.loading && <p>Loading current version…</p>}
            {current.data && !latest && (
              <p>This entry was withdrawn. You can copy your draft above before closing.</p>
            )}
            {latest && (
              <>
                <p className="project-entry-text">{latest.text}</p>
                {current.data?.project.role !== "viewer" && (
                  <Button
                    variant="outline"
                    type="button"
                    onClick={() => {
                      setVersion(latest.version);
                      setConflict(false);
                    }}
                  >
                    Continue editing from v{latest.version}
                  </Button>
                )}
              </>
            )}
          </div>
        )}
        <DialogFooter>
          {withdraw ? (
            <>
              <Button type="button" variant="outline" disabled={busy} onClick={() => setWithdraw(false)}>
                Keep entry
              </Button>
              <Button variant="destructive" disabled={busy}>
                Confirm withdrawal
              </Button>
            </>
          ) : (
            <>
              {mayWithdraw && (
                <Button
                  type="button"
                  variant="ghost"
                  disabled={busy || conflict}
                  onClick={() => setWithdraw(true)}
                >
                  Withdraw entry
                </Button>
              )}
              <Button disabled={!text.trim() || conflict || busy}>{busy ? "Saving…" : "Save entry"}</Button>
            </>
          )}
        </DialogFooter>
      </form>
    </ProjectDialog>
  );
}

export function InviteMember({
  project,
  members,
  onInviteByLink,
  onSaved,
  onClose,
}: {
  project: Project;
  members: Member[];
  onInviteByLink: () => void;
  onSaved: () => Promise<void>;
  onClose: () => void;
}) {
  const key = useWriteKey();
  const connections = useResource<{ connections: Connection[] }>("/connections");
  const accepted = connections.data?.connections.filter((c) => c.state === "active") ?? [];
  const options = accepted.filter((c) => !members.some((m) => m.person.agentId === c.agentId));
  const [selected, setSelected] = useState("");
  const [role, setRole] = useState<MemberRole>("editor");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!selected || busy) return;
    setBusy(true);
    setError("");
    try {
      await api(projectPath(project.id) + "/members", {
        connectionId: selected,
        role,
        idempotencyKey: key([selected, role]),
      });
      await onSaved();
      onClose();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <ProjectDialog
      title="Invite a connection"
      description="They’ll find your invitation under Invitations in Projects. Accepting it opens the project."
      onClose={onClose}
      busy={busy}
    >
      <form className="project-form" onSubmit={submit}>
        {connections.error && <ErrorBox message={connections.error} />}
        {connections.loading && <p role="status">Loading connections…</p>}
        {connections.data && !options.length ? (
          <div className="space-y-3 text-sm leading-relaxed">
            <p>{accepted.length
              ? "Every accepted connection is already a member or has a pending invitation."
              : "You don’t have an accepted connection yet."}</p>
            <Button type="button" variant="outline" onClick={onInviteByLink}>Invite by link</Button>
            <p>To add a personal connection first, follow these steps.</p>
            <ol className="list-decimal space-y-2 pl-5">
              <li>Open <a className="text-link" href="/connections/">Connections</a>, create a connection invitation, and send its link to the person you want to invite.</li>
              <li>After they accept, return to this project and choose <strong>Invite a connection</strong> to give them a role.</li>
            </ol>
          </div>
        ) : (
          <>
            <Label htmlFor="connection-choice">Connection</Label>
            <select
              required
              id="connection-choice"
              value={selected}
              onChange={(e) => setSelected(e.target.value)}
            >
              <option value="">Choose a connection</option>
              {options.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.displayName} (@{c.handle})
                </option>
              ))}
            </select>
            <RoleSelect value={role} onChange={setRole} />
            {error && <ErrorBox message={error} />}
            <DialogFooter>
              <Button disabled={!selected || busy}>{busy ? "Inviting…" : "Send invitation"}</Button>
            </DialogFooter>
          </>
        )}
      </form>
    </ProjectDialog>
  );
}

export function RoleSelect({
  value,
  onChange,
}: {
  value: MemberRole;
  onChange: (role: MemberRole) => void;
}) {
  return (
    <>
      <Label htmlFor="member-role">Project role</Label>
      <select id="member-role" value={value} onChange={(e) => onChange(e.target.value as MemberRole)}>
        <option value="editor">Editor — can add and edit entries</option>
        <option value="viewer">Viewer — can read and export</option>
      </select>
    </>
  );
}

export function ProjectChat({ project, onClose }: { project: Project; onClose: () => void }) {
  const plugin = webEnvironment === "staging" ? "SharedMind Staging" : "SharedMind";
  const prompt = `Use ${plugin} to call open_project_workspace with ${JSON.stringify({ projectId: project.id })}. If that tool is unavailable, call get_project_context for the same project. What was the latest decision, and what is the next task? Credit the contributors and link the entries you used. If either is missing, say so. If you cannot access this project, stop.`;
  return (
    <ProjectDialog
      title="Ask in ChatGPT"
      description="Ask about the current project in a regular chat. SharedMind checks your access when ChatGPT opens it."
      onClose={onClose}
    >
      <div className="space-y-3 text-sm">
        <p>Source project · <a className="text-link break-words" href={projectUrl(project.id)}>{project.title}</a></p>
        <p>Open a new ChatGPT chat, type <strong>@</strong> and select your {plugin} plugin. Paste the request below and send it when you’re ready.</p>
        <Label htmlFor="project-chat-request">Project request</Label>
        <Textarea id="project-chat-request" rows={5} className="mt-2" readOnly value={prompt} />
        <div className="flex flex-wrap items-center gap-2">
          <CopyButton text={prompt} label="Copy project request" />
          <Button asChild size="sm">
            <a href="https://chatgpt.com/" target="_blank" rel="noopener noreferrer">Open ChatGPT <span className="sr-only">(new tab)</span></a>
          </Button>
        </div>
        <p className="border-t pt-3 text-muted-foreground">
          Need the plugin? <a className="text-link" href="/install/#chatgpt" target="_blank" rel="noopener noreferrer">Open the install guide in a new tab</a>, connect the SharedMind account you use for this project, then return here.
        </p>
      </div>
    </ProjectDialog>
  );
}

export function Handoff({ project, onClose, onAskInChat }: {
  project: Project; onClose: () => void; onAskInChat: () => void;
}) {
  const resource = useResource<ProjectHandoff>(projectPath(project.id) + "/handoff");
  const snapshot = resource.data;
  const preview = snapshot && formatProjectHandoff(snapshot, window.location.origin);
  const [busy, setBusy] = useState(false);
  const [stale, setStale] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const open = useRef(false);
  useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
    };
  }, []);
  async function copyHandoff(file: Promise<Blob>) {
    if (typeof ClipboardItem !== "undefined" && navigator.clipboard?.write) {
      // Reserve the clipboard during the gesture, even when later pages are slow.
      await navigator.clipboard.write([new ClipboardItem({ "text/plain": file })]);
    } else {
      const text = await (await file).text();
      if (open.current) await navigator.clipboard.writeText(text);
    }
  }
  async function exportFull(action: "download" | "copy") {
    if (!snapshot || busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const file = readFullHandoff(project.id, snapshot.revision).then(full => {
        if (!open.current) throw new DOMException("Export closed.", "AbortError");
        return new Blob([formatProjectHandoff(full, window.location.origin)], {
          type: action === "copy" ? "text/plain" : "text/markdown;charset=utf-8",
        });
      });
      if (action === "copy") {
        // Keep an expired revision or revoked access distinguishable from clipboard denial.
        const [, copied] = await Promise.all([file, copyHandoff(file).then(() => true, () => false)]);
        if (!open.current) return;
        if (copied) setNotice("Full handoff copied.");
        else setError("Clipboard access is unavailable. Download the full handoff to keep all entries.");
      } else {
        const blob = await file;
        if (!open.current) return;
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download =
          (project.title.replace(/[^\p{L}\p{N} _-]/gu, "").trim() || "Project") + " - handoff.md";
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
    } catch (e) {
      if (!open.current) return;
      if (e instanceof ApiError && e.status === 409) {
        setError("The project changed while preparing the handoff. Refresh the preview before exporting.");
        setStale(true);
      } else {
        setError(errorText(e));
        if (e instanceof ApiError && [401, 403, 404, 410].includes(e.status)) await resource.reload();
      }
    } finally {
      if (open.current) setBusy(false);
    }
  }
  async function refresh() {
    setError("");
    setNotice("");
    await resource.reload();
    setStale(false);
  }
  return (
    <ProjectDialog
      title="Project handoff"
      description="Export the shared entries and their authors as Markdown. Anyone with a copy can keep it after their project access ends."
      onClose={onClose}
      busy={busy}
    >
      {webEnvironment !== "development" && <p className="text-sm">
        To read the live project, <button type="button" className="text-link" onClick={onAskInChat}>ask in ChatGPT</button>.
      </p>}
      {resource.loading && <p role="status">Preparing handoff…</p>}
      {resource.error && <ErrorBox message={resource.error} />}
      {error && <ErrorBox message={error} />}
      {(resource.error || stale) && (
        <Button variant="outline" disabled={resource.loading} onClick={refresh}>
          Refresh preview
        </Button>
      )}
      {preview && snapshot && (
        <>
          {!!snapshot.omittedCount && (
            <p className="text-sm">
              Previewing the {snapshot.entries.length} most recently updated entries. The full handoff
              includes all {snapshot.entries.length + snapshot.omittedCount} entries.
            </p>
          )}
          <Label htmlFor="project-handoff">Markdown preview</Label>
          <Textarea
            id="project-handoff"
            className="project-handoff-preview"
            rows={10}
            readOnly
            value={preview}
          />
          {notice && <p role="status">{notice}</p>}
          {busy && <p role="status">Collecting all entries…</p>}
          <DialogFooter>
            <Button
              variant="outline"
              disabled={busy || stale || resource.loading || !!resource.error}
              onClick={() => exportFull("download")}
            >
              <Download />
              Download full handoff
            </Button>
            <Button
              disabled={busy || stale || resource.loading || !!resource.error}
              onClick={() => exportFull("copy")}
            >
              <Copy />
              Copy full handoff
            </Button>
          </DialogFooter>
        </>
      )}
    </ProjectDialog>
  );
}
