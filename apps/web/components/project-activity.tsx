"use client";

import { useState } from "react";
import { ProjectDialog } from "@/components/project-dialogs";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ErrorBox } from "@/components/shared";
import { useResource } from "@/lib/api";
import { projectPath } from "@/lib/projects";

type Changes = {
  projectRevision: number; historyStartsAt: number; completeFromRequestedRevision: boolean;
  nextAfterRevision: number | null;
  changes: { revision: number; entryId: string; entryVersion: number; kind: string;
    action: "added" | "edited" | "withdrawn"; actorHandle: string | null; changedAt: string; currentEntryUrl: string | null }[];
};

export function ProjectActivity({ id, revision, close, openEntry }: {
  id: string; revision: number; close: () => void; openEntry: (id: string) => void;
}) {
  const initial = Math.max(1, revision - 10);
  const [after, setAfter] = useState(initial);
  const [draft, setDraft] = useState(String(initial));
  const { data, error, loading } = useResource<Changes>(projectPath(id) + "/changes?afterRevision=" + after);
  return <ProjectDialog title="Project activity" description="See who added, edited or withdrew an entry after a handoff." onClose={close}>
    <form className="flex flex-wrap items-end gap-2" onSubmit={e => { e.preventDefault(); setAfter(Number(draft)); }}>
      <label className="grid gap-1 text-sm">Changes after revision
        <Input type="number" required min={1} max={revision} value={draft} onChange={e => setDraft(e.target.value)} /></label>
      <Button type="submit" variant="outline">Show changes</Button>
    </form>
    {loading && <p role="status">Loading changes…</p>}
    {error && <ErrorBox message={error} />}
    {data && <>
      {!data.completeFromRequestedRevision && <p className="text-sm">Entry history begins at revision {data.historyStartsAt} for this project.</p>}
      {data.changes.length ? <ol className="max-h-[45dvh] overflow-y-auto divide-y">{data.changes.map(c =>
        <li key={c.revision} className="py-3">
          <div className="font-medium">{c.actorHandle ? "@" + c.actorHandle : "A former contributor"} {c.action === "withdrawn" ? "withdrew" : c.action} a {c.kind}</div>
          <div className="text-sm text-muted-foreground">Revision {c.revision} · {new Date(c.changedAt).toLocaleString()}</div>
          {c.currentEntryUrl && <button className="text-link text-sm" onClick={() => openEntry(c.entryId)}>Read current entry</button>}
        </li>)}</ol> : <p>No entry changes after revision {after}.</p>}
      {data.nextAfterRevision !== null && <Button onClick={() => {
        setAfter(data.nextAfterRevision!); setDraft(String(data.nextAfterRevision));
      }}>Next changes</Button>}
    </>}
  </ProjectDialog>;
}
