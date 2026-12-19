"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowRight, Bookmark, History, RefreshCw } from "lucide-react";
import { ProjectDialog } from "@/components/project-dialogs";
import { ErrorBox, errorText } from "@/components/shared";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { api, useResource } from "@/lib/api";
import { projectPath } from "@/lib/projects";

type Activity = {
  historyStartsAt: number;
  completeFromRequestedRevision: boolean;
  changes: {
    revision: number;
    entryId: string;
    entryVersion: number;
    kind: string;
    action: "added" | "edited" | "withdrawn";
    actorHandle: string | null;
    changedAt: string;
    currentEntryUrl: string | null;
    currentEntryPreview?: { text: string; version: number; truncated: boolean; editorHandle?: string | null } | null;
  }[];
};
type Catchup = Activity & {
  projectId: string;
  reviewedThrough: number | null;
  projectRevision: number;
  throughRevision: number;
  nextCursor: string | null;
  reviewToken: string;
};
type ActivityProps = { id: string; revision: number; close: () => void; openEntry: (id: string) => void; focusEntry: (id: string) => void };

function ChangeList({ activity, openEntry, showWording = false }: { activity: Activity; openEntry: ActivityProps["openEntry"]; showWording?: boolean }) {
  return <>
    {!activity.completeFromRequestedRevision && (
      <p className="text-sm text-muted-foreground">Entry history begins at revision {activity.historyStartsAt} for this project.</p>
    )}
    {activity.changes.length > 0 && (
      <ol aria-label="Entry changes" className="max-h-[38dvh] overflow-y-auto divide-y border-y">
        {activity.changes.map(change => {
          const preview = showWording && change.currentEntryUrl && change.action !== "withdrawn" ? change.currentEntryPreview : null;
          const letters = Array.from(preview?.text ?? "");
          const words = letters.slice(0, 160).join("").trimEnd();
          return <li key={change.revision} className="grid gap-2 py-3">
            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
              <p className="text-sm font-medium">
                {change.actorHandle ? "@" + change.actorHandle : "A former contributor"} {change.action === "withdrawn" ? "withdrew" : change.action} a {change.kind}
              </p>
              <p className="text-xs text-muted-foreground">
                Revision {change.revision} · <time dateTime={change.changedAt}>{new Date(change.changedAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}</time>
              </p>
            </div>
            {preview && words && <div className="border-l-2 pl-3">
              <p className="text-xs text-muted-foreground">
                {preview.version !== change.entryVersion
                  ? "Current wording · v" + preview.version + " (this change was v" + change.entryVersion + ")"
                  : "Current wording · v" + preview.version}
                {preview.version !== change.entryVersion && preview.editorHandle && " · edited by @" + preview.editorHandle}
              </p>
              <p className="mt-1 text-sm leading-relaxed wrap-anywhere">{words}{(preview.truncated || letters.length > 160) && !words.endsWith("…") ? "…" : ""}</p>
            </div>}
            {change.currentEntryUrl && change.action !== "withdrawn" && (
              <button className="text-link inline-flex items-center gap-1 py-1 justify-self-start" onClick={() => openEntry(change.entryId)}>
                Read current entry <ArrowRight aria-hidden="true" size={13} />
              </button>
            )}
          </li>;
        })}
      </ol>
    )}
  </>;
}

function PersonalReview({ id, openEntry }: Pick<ActivityProps, "id" | "openEntry">) {
  const [cursor, setCursor] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [saved, setSaved] = useState<number | null>(null);
  const mounted = useRef(false);
  const submitting = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const base = projectPath(id);
  const { data, loading, error, reload } = useResource<Catchup>(base + "/catchup" + (cursor ? "?cursor=" + encodeURIComponent(cursor) : ""));
  const failure = saveError || error || (data && data.projectId !== id ? "This review could not be verified for this project." : "");
  const page = failure || loading ? null : data;
  function refresh() {
    setSaveError("");
    setSaved(null);
    if (cursor) setCursor(null);
    else void reload();
  }
  async function save() {
    if (!page || !page.reviewToken || submitting.current) return;
    submitting.current = true;
    setSaving(true);
    try {
      const result = await api<{ projectId: string; reviewedThrough: number }>(base + "/reviewed", { reviewToken: page.reviewToken, throughRevision: page.throughRevision });
      if (!mounted.current) return;
      if (result.projectId !== id || !Number.isSafeInteger(result.reviewedThrough) || result.reviewedThrough < page.throughRevision)
        throw new Error("Your saved place could not be verified. Refresh to check it.");
      setSaved(result.reviewedThrough);
      if (cursor) setCursor(null);
      else await reload();
    } catch (cause) {
      if (mounted.current) setSaveError(errorText(cause));
    } finally {
      submitting.current = false;
      if (mounted.current) setSaving(false);
    }
  }

  return <section aria-label="Your project review" className="grid min-w-0 gap-4">
    {loading && <p role="status" className="text-sm text-muted-foreground">Loading changes…</p>}
    {failure && <><ErrorBox message={failure} /><Button variant="outline" className="justify-self-start" onClick={refresh}>Refresh review</Button></>}
    {page && <>
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold">
            {page.reviewedThrough === null ? "No saved review yet" : "Your place · Revision " + page.reviewedThrough}
          </h3>
          <p className="mt-1 text-sm text-muted-foreground">
            {page.changes.length
              ? "Showing changes through revision " + page.throughRevision + (page.nextCursor ? " of " + page.projectRevision + "." : ".")
              : page.reviewedThrough !== null && page.reviewedThrough >= page.projectRevision
                ? "You’re caught up through revision " + page.projectRevision + "."
                : "No entry changes through revision " + page.throughRevision + "."}
          </p>
        </div>
        <Button variant="ghost" size="icon" aria-label="Refresh review" disabled={saving} onClick={refresh}><RefreshCw /></Button>
      </div>
      <ChangeList activity={page} openEntry={openEntry} showWording />
      {saved !== null && <p role="status" className="text-sm">Your place is saved through revision {saved}.</p>}
      <div className="flex flex-wrap gap-2">
        {page.reviewToken && (page.reviewedThrough === null || page.reviewedThrough < page.throughRevision) && (
          <Button disabled={saving} onClick={save}><Bookmark />{saving ? "Saving…" : "Save my place through revision " + page.throughRevision}</Button>
        )}
        {page.nextCursor && (
          <Button variant="outline" disabled={saving} onClick={() => { setSaved(null); setCursor(page.nextCursor); }}>
            Next changes <ArrowRight />
          </Button>
        )}
      </div>
    </>}
  </section>;
}

function RevisionHistory({ id, revision, openEntry }: Pick<ActivityProps, "id" | "revision" | "openEntry">) {
  const initial = Math.max(1, revision - 10);
  const [after, setAfter] = useState(initial);
  const [draft, setDraft] = useState(String(initial));
  const { data, error, loading, reload } = useResource<Activity & { nextAfterRevision: number | null }>(
    projectPath(id) + "/changes?afterRevision=" + after,
  );
  return <section aria-label="Revision history" className="grid min-w-0 gap-4">
    <form className="flex flex-wrap items-end gap-2" onSubmit={event => {
      event.preventDefault();
      if (after === Number(draft)) void reload();
      else setAfter(Number(draft));
    }}>
      <label className="grid min-w-0 flex-1 gap-1 text-sm">Changes after revision
        <Input type="number" required min={1} max={revision} value={draft} onChange={event => setDraft(event.target.value)} />
      </label>
      <Button type="submit" variant="outline">Show changes</Button>
    </form>
    {loading && <p role="status" className="text-sm">Loading changes…</p>}
    {error && <ErrorBox message={error} />}
    {data && !error && !loading && <>
      <ChangeList activity={data} openEntry={openEntry} />
      {!data.changes.length && <p className="text-sm">No entry changes after revision {after}.</p>}
      {data.nextAfterRevision !== null && (
        <Button variant="outline" className="justify-self-start" onClick={() => {
          const next = data.nextAfterRevision;
          if (next !== null) { setAfter(next); setDraft(String(next)); }
        }}>Next changes <ArrowRight /></Button>
      )}
    </>}
  </section>;
}

export function ProjectActivity({ id, revision, close, openEntry, focusEntry }: ActivityProps) {
  const [manual, setManual] = useState(false);
  const destination = useRef<string | null>(null);
  function selectEntry(entryId: string) {
    destination.current = entryId;
    openEntry(entryId);
  }
  return <ProjectDialog title={manual ? "Revision history" : "Since your last review"}
    description={manual ? "Look up changes after a particular project revision." : "Your place is private to your account. Your connected assistants can pick up here."}
    onClose={close} onCloseAutoFocus={event => {
      const entryId = destination.current;
      if (!entryId) return;
      event.preventDefault();
      if (new URLSearchParams(window.location.search).get("id") === id && window.location.hash === "#entry-" + encodeURIComponent(entryId))
        focusEntry(entryId);
    }}>
    {manual
      ? <RevisionHistory id={id} revision={revision} openEntry={selectEntry} />
      : <PersonalReview id={id} openEntry={selectEntry} />}
    <div className="border-t pt-2">
      <Button variant="ghost" size="sm" onClick={() => setManual(!manual)}>
        {manual ? <Bookmark /> : <History />}{manual ? "Back to my review" : "Look up a revision"}
      </Button>
    </div>
  </ProjectDialog>;
}
