"use client";

import { useState } from "react";
import Link from "next/link";
import { toast } from "sonner";
import { ProjectDialog, useWriteKey } from "@/components/project-dialogs";
import { ErrorBox, errorText } from "@/components/shared";
import { Button } from "@/components/ui/button";
import { DialogFooter } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { api, ApiError, useResource } from "@/lib/api";
import type { MemoryRecord, MemorySummary } from "@/lib/memories";
import type { ProjectKind } from "@/lib/project-handoff";
import { projectPath, type ProjectDetail } from "@/lib/projects";

type Draft = { wording: string; kind: ProjectKind };

type Props = {
  detail: ProjectDetail;
  onClose: () => void;
  reloadProject: () => Promise<void>;
};

export function ProjectMemory({ detail, onClose, reloadProject }: Props) {
  const library = useResource<{ memories: MemorySummary[] }>("/memories");
  const [id, setId] = useState("");
  const [busy, setBusy] = useState(false);
  const [previous, setPrevious] = useState<Draft | null>(null);
  const selected = useResource<{ memory: MemoryRecord }>(id ? "/memories/" + encodeURIComponent(id) : null);
  return (
    <ProjectDialog
      title="Add from my memories"
      description="Choose wording from one of your notes to share in this project."
      onClose={onClose}
      busy={busy}
    >
      {library.loading && <p role="status">Opening your memory list…</p>}
      {library.error && (
        <>
          <ErrorBox message={library.error} />
          <Button variant="outline" onClick={library.reload}>
            Retry memory list
          </Button>
        </>
      )}
      {library.data?.memories.length === 0 && (
        <p>
          You haven’t saved a memory yet.{" "}
          <Link className="text-link" href="/memories/">
            Open memories
          </Link>
        </p>
      )}
      {!!library.data?.memories.length && (
        <div className="project-form">
          <Label htmlFor="memory-source">Your memory</Label>
          <select
            id="memory-source"
            disabled={busy}
            value={id}
            onChange={(e) => {
              setPrevious(null);
              setId(e.target.value);
            }}
          >
            <option value="">Select a memory</option>
            {library.data.memories.map((m) => (
              <option key={m.id} value={m.id}>
                {m.title}
              </option>
            ))}
          </select>
        </div>
      )}
      {selected.loading && <p role="status">Loading selected note…</p>}
      {selected.error && (
        <>
          <ErrorBox message={selected.error} />
          <Button variant="outline" onClick={selected.reload}>
            Reload note
          </Button>
        </>
      )}
      {selected.data && !selected.loading && !selected.error && (
        <Contribution
          key={id + ":" + selected.data.memory.revision}
          detail={detail}
          onClose={onClose}
          reloadProject={reloadProject}
          memory={selected.data.memory}
          setBusy={setBusy}
          busy={busy}
          previous={previous}
          reloadNote={(draft) => {
            setPrevious(draft);
            return selected.reload();
          }}
        />
      )}
    </ProjectDialog>
  );
}

function Contribution({
  detail,
  onClose,
  reloadProject,
  memory,
  busy,
  setBusy,
  reloadNote,
  previous,
}: Props & {
  memory: MemoryRecord;
  busy: boolean;
  setBusy: (value: boolean) => void;
  previous: Draft | null;
  reloadNote: (draft: Draft) => Promise<void>;
}) {
  const [wording, setWording] = useState(previous?.wording ?? memory.text);
  const [kind, setKind] = useState<ProjectKind>(previous?.kind ?? "note");
  const [review, setReview] = useState(false);
  const [stale, setStale] = useState(false);
  const [error, setError] = useState("");
  const key = useWriteKey();
  const { project, members } = detail;
  const readers = [project.owner, ...members.filter((m) => m.state === "active").map((m) => m.person)];
  // HTML textareas display CRLF and CR as LF. Map the reviewed characters
  // back to the exact stored substring, preserving its original line endings.
  const characters = memory.text.match(/\r\n|[\s\S]/g) ?? [];
  const visible = memory.text.replace(/\r\n?/g, "\n");
  const candidate = wording.replace(/\r\n?/g, "\n");
  const start = visible.indexOf(candidate);
  const exact = start !== -1;
  const excerpt = exact ? characters.slice(start, start + candidate.length).join("") : "";
  const valid = !!excerpt.trim() && excerpt.length <= 1200 && exact;
  async function share() {
    if (!valid || !review || stale || busy) return;
    setBusy(true);
    setError("");
    try {
      const content = { memoryId: memory.id, memoryRevision: memory.revision, kind, text: excerpt };
      await api(projectPath(project.id) + "/from-memory", { ...content, idempotencyKey: key(content) });
      await reloadProject();
      onClose();
      toast.success("Added your wording to the project.");
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        setError(errorText(e));
        setStale(true);
      } else if (e instanceof ApiError && [401, 403, 404, 410].includes(e.status)) {
        toast.error(errorText(e));
        await reloadProject();
        onClose();
      } else setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="project-form">
      {review ? (
        <>
          <h3>Review your contribution</h3>
          <p className="text-sm">
            Add a <strong>{kind}</strong> to <strong>{project.title}</strong> with this exact wording.
          </p>
          <p className="project-memory-preview">{excerpt}</p>
          <p className="text-sm">
            <strong>Current readers</strong> ·{" "}
            {readers
              .slice(0, 4)
              .map((p) => p.displayName)
              .join(", ")}
            {readers.length > 4 && ` and ${readers.length - 4} more`}.
          </p>
          <p className="text-sm text-muted-foreground">
            Current and future members and authorized project readers can read this separate copy. Editing
            or deleting your original memory leaves the project copy intact.
          </p>
          {error && <ErrorBox message={error} />}
          {stale ? (
            <Button variant="outline" disabled={busy} onClick={() => reloadNote({ wording, kind })}>
              Review current note
            </Button>
          ) : (
            <DialogFooter>
              <Button variant="outline" disabled={busy} onClick={() => setReview(false)}>
                Edit wording
              </Button>
              <Button disabled={busy} onClick={share}>
                {busy ? "Adding…" : "Add to project"}
              </Button>
            </DialogFooter>
          )}
        </>
      ) : (
        <>
          <Label htmlFor="copy-kind">Project section</Label>
          <select id="copy-kind" value={kind} onChange={(e) => setKind(e.target.value as ProjectKind)}>
            <option value="brief">Project brief</option>
            <option value="decision">Decisions</option>
            <option value="task">Tasks</option>
            <option value="note">Notes</option>
          </select>
          {previous && (
            <details open className="text-sm">
              <summary>Current original note</summary>
              <p className="project-memory-preview">{memory.text}</p>
            </details>
          )}
          <Label htmlFor="memory-wording">Wording to share</Label>
          <p className="text-sm text-muted-foreground" id="wording-help">
            Keep the full note or trim it to one continuous passage of up to 1,200 characters.
          </p>
          <Textarea
            id="memory-wording"
            aria-describedby="wording-help"
            rows={5}
            value={wording}
            onChange={(e) => setWording(e.target.value)}
          />
          <p className="text-sm text-muted-foreground">
            {exact
              ? `${excerpt.length.toLocaleString()} / 1,200 characters`
              : "Choose wording that appears together in the original note."}
          </p>
          <DialogFooter>
            {wording !== memory.text && (
              <Button variant="ghost" onClick={() => setWording(memory.text)}>
                Restore original
              </Button>
            )}
            <Button disabled={!valid || busy} onClick={() => setReview(true)}>
              Review contribution
            </Button>
          </DialogFooter>
        </>
      )}
    </div>
  );
}
