"use client";

import { useEffect, useRef, useState } from "react";
import { CopyButton, dateText, ErrorBox, errorText } from "@/components/shared";
import { ProjectDialog, RoleSelect } from "@/components/project-dialogs";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { api, ApiError, useResource } from "@/lib/api";
import { projectPath, type MemberRole, type Project } from "@/lib/projects";
import { projectSourcePath } from "@/lib/navigation";
import type { ProjectEntry } from "@/lib/project-handoff";

type InviteLink = { id: string; role: MemberRole; expiresAt: string };
type Issued = InviteLink & { token: string };

export function ProjectInviteLinks({ project, entry, onClose, refreshProject }: {
  project: Project; entry?: ProjectEntry; onClose: () => void; refreshProject?: () => Promise<void>;
}) {
  const path = projectPath(project.id) + "/invite-links";
  const list = useResource<{ links: InviteLink[] }>(entry ? null : path);
  const [inviting, setInviting] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const sourceInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (inviting) form.current?.querySelector("select")?.focus();
    else sourceInput.current?.focus();
  }, [inviting]);
  const [role, setRole] = useState<MemberRole>("viewer");
  const [days, setDays] = useState(entry ? 1 : 7);
  const [issued, setIssued] = useState<Issued | null>(null);
  const [revoking, setRevoking] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const request = useRef<{ role: MemberRole; days: number; key: string } | null>(null);
  async function create() {
    if (busy || project.role !== "owner" || (entry && !inviting)) return;
    setBusy(true);
    setError("");
    if (!request.current || request.current.role !== role || request.current.days !== days) {
      request.current = { role, days, key: crypto.randomUUID() };
    }
    try {
      const result = await api<Issued>(path, { role, days, idempotencyKey: request.current.key, ...(entry && { entryId: entry.id }) });
      request.current = null;
      setIssued(result);
      await list.reload();
    } catch (e) {
      setError(errorText(e));
      if (e instanceof ApiError && e.status === 409) {
        request.current = null;
        await list.reload();
      }
      if (entry && e instanceof ApiError && [403, 404, 409, 410].includes(e.status)) await refreshProject?.();
    } finally {
      setBusy(false);
    }
  }
  async function revoke(id: string) {
    setBusy(true);
    setError("");
    try {
      await api(path + "/" + encodeURIComponent(id), undefined, "DELETE");
      if (issued?.id === id) setIssued(null);
      setRevoking(null);
      await list.reload();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  if (entry && !inviting) {
    const sourcePath = projectSourcePath(project.id, entry.id);
    if (!sourcePath) return null;
    const url = window.location.origin + sourcePath;
    return (
      <ProjectDialog title={"Share " + entry.kind} onClose={onClose}
        description={`This link opens the current version in ${project.title}. The recipient needs project access to read it.`}>
        <div className="project-form">
          <Label htmlFor="entry-source-link">Source link</Label>
          <Input ref={sourceInput} id="entry-source-link" readOnly dir="ltr" value={url} onFocus={(e) => e.currentTarget.select()} />
          <div><CopyButton text={url} label="Copy source link" /></div>
        </div>
        {project.role === "owner" && <div className="space-y-2 border-t pt-3">
          <p className="text-sm text-muted-foreground">To give someone access to the whole project, create a separate invitation.</p>
          <Button type="button" size="sm" variant="outline" onClick={() => setInviting(true)}>Invite to project</Button>
        </div>}
      </ProjectDialog>
    );
  }
  const url = issued && window.location.origin + "/projects/#invite=" + encodeURIComponent(issued.token);
  return (
    <ProjectDialog
      title={entry ? "Invite to project" : "Project invitation links"}
      description={entry
        ? `The first eligible person to accept gets the role you choose across all of ${project.title}. After joining, they open this ${entry.kind}.`
        : `Invite someone to ${project.title} without making a personal connection. The first person who joins gets the role you choose. Manage their ongoing access in People.`}
      onClose={onClose}
      busy={busy}
    >
      {error && <ErrorBox message={error} />}
      {issued && url ? (
        <div className="project-form">
          <Label htmlFor="issued-invitation">Your single-use invitation link</Label>
          <Input id="issued-invitation" readOnly value={url} onFocus={(e) => e.currentTarget.select()} />
          <p className="text-sm">
            {issued.role === "editor" ? "Editor" : "Viewer"} · Expires {dateText(issued.expiresAt)}. Copy it
            now and send it privately. The full link is shown once.
          </p>
          <div className="project-head-actions">
            <CopyButton text={url} label="Copy invitation link" />
            <Button variant="ghost" onClick={() => setIssued(null)}>
              Hide link
            </Button>
          </div>
        </div>
      ) : (
        <form ref={form}
          className="project-form"
          onSubmit={(event) => {
            event.preventDefault();
            void create();
          }}
        >
          <RoleSelect value={role} onChange={setRole} />
          <Label htmlFor="link-duration">Link expires in</Label>
          <select id="link-duration" value={days} onChange={(e) => setDays(Number(e.target.value))}>
            <option value={1}>1 day</option>
            <option value={7}>7 days</option>
          </select>
          <Button disabled={busy || list.loading || !!list.error}>
            {busy ? "Working…" : "Create invitation link"}
          </Button>
        </form>
      )}
      {entry && <Button type="button" variant="ghost" className="justify-self-start" disabled={busy} onClick={() => {
        setIssued(null);
        setError("");
        setInviting(false);
      }}>Back to source link</Button>}
      {!entry && <div className="space-y-2 border-t pt-3">
        <h3 className="font-medium">Unused links</h3>
        {list.error && (
          <>
            <ErrorBox message={list.error} />
            <Button variant="outline" onClick={list.reload}>
              Retry list
            </Button>
          </>
        )}
        {list.loading && <p role="status">Loading links…</p>}
        {list.data?.links.length === 0 && (
          <p className="text-sm text-muted-foreground">No unused invitations.</p>
        )}
        {list.data?.links.map((link) => (
          <div className="project-invite-link-row" key={link.id}>
            <span>
              {link.role === "editor" ? "Editor" : "Viewer"} link · {link.id.slice(-6)}
              <small>Expires {dateText(link.expiresAt)}</small>
            </span>
            {revoking === link.id ? (
              <div className="project-head-actions">
                <Button size="sm" variant="destructive" disabled={busy} onClick={() => revoke(link.id)}>
                  Confirm revocation
                </Button>
                <Button size="sm" variant="ghost" disabled={busy} onClick={() => setRevoking(null)}>
                  Keep
                </Button>
              </div>
            ) : (
              <Button size="sm" variant="outline" disabled={busy} onClick={() => setRevoking(link.id)}>
                Revoke
              </Button>
            )}
          </div>
        ))}
      </div>}
    </ProjectDialog>
  );
}
