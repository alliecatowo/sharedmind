"use client";

import Image from "next/image";
import Link from "next/link";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { ArrowUpRight, Check, Copy, FileText, KeyRound, Pencil, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  formatProjectHandoff,
  type ProjectPerson,
  type ProjectEntry,
  type ProjectHandoff,
} from "@/lib/project-handoff";

const ellis: ProjectPerson = { agentId: "sample-ellis", displayName: "Ellis", handle: "ellis" };
const maya: ProjectPerson = { agentId: "sample-maya", displayName: "Maya", handle: "maya" };
const seedTime = "2026-12-01T10:00:00.000Z";
function sampleEntry(
  id: string,
  kind: ProjectEntry["kind"],
  text: string,
  person: ProjectPerson,
  when = seedTime,
): ProjectEntry {
  return {
    id,
    kind,
    text,
    version: 1,
    author: person,
    updatedBy: person,
    createdAt: when,
    updatedAt: when,
    authoringChannel: "website",
    updatedVia: "website",
  };
}
const initialEntries = [
  sampleEntry(
    "sample-brief",
    "brief",
    "Make a pocket field guide for a rainy walk along the Tideway marsh. It should fit a jacket pocket and work without a phone.",
    ellis,
  ),
  sampleEntry(
    "sample-route",
    "decision",
    "Start the route at the footbridge and finish at the bird hide.",
    maya,
  ),
  sampleEntry(
    "sample-proof",
    "task",
    "Bring a paper proof to the next walk and check the map labels in daylight.",
    ellis,
  ),
];
const labels = { brief: "Brief", decision: "Decision", task: "Next step", note: "Note" };
const initialDraft = "Print the guide on waterproof paper.";
const initialProject = { revision: 4, entries: initialEntries };
const sampleOwner: ProjectPerson = { agentId: "sample-you", displayName: "You", handle: "sample-editor" };

export function ProjectSample() {
  const [project, setProject] = useState(initialProject);
  const [draft, setDraft] = useState(initialDraft);
  const [kind, setKind] = useState<ProjectEntry["kind"]>("decision");
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);
  const [readerActive, setReaderActive] = useState(true);
  const [tab, setTab] = useState<"canvas" | "handoff">("canvas");
  const [copy, setCopy] = useState<"idle" | "copied" | "manual">("idle");
  const [notice, setNotice] = useState("");
  const pendingFocus = useRef<string | null>(null);
  const { revision, entries } = project;
  const readable: ProjectHandoff | null = readerActive ? {
    projectId: "tideway-sample",
    title: "Tideway field guide",
    role: "viewer",
    revision,
    entries,
    omittedCount: 0,
  } : null;
  const canAddEntry = !!draft.trim() && entries.length < 12;

  useEffect(() => {
    if (pendingFocus.current) {
      document.getElementById(pendingFocus.current)?.focus();
      pendingFocus.current = null;
    }
  }, [tab, editing?.id]);

  function switchView(view: typeof tab, focusId?: string) {
    pendingFocus.current = focusId ?? null;
    setTab(view);
  }

  function addEntry(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canAddEntry) return;
    const next = sampleEntry(
      "sample-" + crypto.randomUUID(), kind, draft.trim(), sampleOwner, new Date().toISOString(),
    );
    setProject((current) => ({ revision: current.revision + 1, entries: [...current.entries, next] }));
    setDraft("");
    setCopy("idle");
    setNotice("Entry added.");
  }

  function saveRevision(event: FormEvent<HTMLFormElement>, entry: ProjectEntry) {
    event.preventDefault();
    const text = editing?.text.trim();
    if (!text || editing?.id !== entry.id || text === entry.text) return;
    const updatedAt = new Date().toISOString();
    setProject((current) => ({
      revision: current.revision + 1,
      entries: current.entries.map((e) => e.id === entry.id ? {
        ...e, text, version: e.version + 1, updatedBy: sampleOwner, updatedVia: "website", updatedAt,
      } : e),
    }));
    pendingFocus.current = entry.id;
    setEditing(null);
    setCopy("idle");
    setNotice("Decision revised.");
  }

  async function copyHandoff() {
    if (!readable) return;
    try {
      await navigator.clipboard.writeText(formatProjectHandoff(readable));
      setCopy("copied");
    } catch {
      setCopy("manual");
    }
  }

  function resetSample() {
    setProject(initialProject);
    setDraft(initialDraft);
    setKind("decision");
    setEditing(null);
    setReaderActive(true);
    setNotice("");
    setCopy("idle");
    switchView("canvas");
  }
  return (
    <>
      <div className="sample-mast">
        <span>Sample project</span>
        <nav aria-label="Project setup" className="flex flex-wrap justify-end gap-x-5 gap-y-2">
          <Link className="text-link" href="/install/#chatgpt">
            Set up SharedMind in ChatGPT
          </Link>
          <Link className="text-link" href="#sample-next">
            Try it with a teammate <ArrowUpRight size={14} />
          </Link>
        </nav>
      </div>
      <header className="sample-header">
        <div>
          <h1>Tideway field guide</h1>
          <p>
            Revise Maya’s walking route, then open the handoff to see what a project reader can access.
            Your edits to this fictional project stay in this tab.
          </p>
        </div>
        <Image
          src="/tideway.webp"
          alt="An etched footbridge along the project’s marsh route"
          width={1400}
          height={467}
          loading="eager"
          unoptimized
        />
      </header>
      <div className="sample-controls">
        <div role="group" aria-label="Project view">
          <button aria-pressed={tab === "canvas"} onClick={() => switchView("canvas")}>
            Project canvas
          </button>
          <button aria-pressed={tab === "handoff"} onClick={() => switchView("handoff")}>
            Agent handoff
          </button>
        </div>
        {(tab === "canvas" || readerActive) && <span>Revision {revision}</span>}
      </div>
      {tab === "canvas" && notice && (
        <div className="sample-notice" role="status">
          {notice}{" "}
          <button className="text-link" type="button" onClick={() => switchView("handoff", "sample-reader-heading")}>
            View handoff
          </button>
        </div>
      )}
      {tab === "canvas" ? (
        <div className="sample-work">
          <section aria-label="Project entries">
            {entries.map((entry) => (
              <article key={entry.id} id={entry.id} tabIndex={-1} className="sample-entry">
                <span>{labels[entry.kind]}</span>
                <p>{entry.text}</p>
                <div className="sample-credit">
                  <small>
                    {entry.author?.displayName} · v{entry.version}
                    {entry.version > 1 && ` · Edited by ${entry.updatedBy?.displayName}`}
                  </small>
                  {entry.kind === "decision" && editing?.id !== entry.id && (
                    <button className="text-link" onClick={() => setEditing({ id: entry.id, text: entry.text })}>
                      <Pencil size={13} /> Revise decision
                    </button>
                  )}
                </div>
                {editing?.id === entry.id && (
                  <form className="sample-edit" onSubmit={(event) => saveRevision(event, entry)}>
                    <label htmlFor="sample-edit-text">Revised decision</label>
                    <textarea id="sample-edit-text" autoFocus maxLength={1200} rows={3}
                      value={editing.text}
                      onChange={(event) => setEditing({ id: entry.id, text: event.target.value })}
                    />
                    <div className="sample-actions">
                      <Button type="submit" size="sm" disabled={!editing.text.trim() || editing.text.trim() === entry.text}>
                        Save revision
                      </Button>
                      <button className="text-link" type="button" onClick={() => { pendingFocus.current = entry.id; setEditing(null); }}>Cancel</button>
                    </div>
                  </form>
                )}
              </article>
            ))}
          </section>
          <form className="sample-composer" onSubmit={addEntry}>
            <h2>Add to the project</h2>
            <label>
              Entry type
              <select
                value={kind}
                onChange={(e) => setKind(e.target.value as ProjectEntry["kind"])}
              >
                <option value="decision">Decision</option>
                <option value="task">Next step</option>
                <option value="note">Note</option>
              </select>
            </label>
            <label>
              Your wording
              <textarea
                maxLength={1200}
                rows={3}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
              />
            </label>
            <Button type="submit" disabled={!canAddEntry}>
              <Plus />
              Add entry
            </Button>
            {entries.length >= 12 && <p>This sample is full. Reset it to start a new project.</p>}
          </form>
        </div>
      ) : (
        <div className="sample-work">
          <section className="sample-reader" aria-labelledby="sample-reader-heading">
            <h2 id="sample-reader-heading" tabIndex={-1}>Field editor’s handoff</h2>
            {readable ? (
              <>
                <p className="sample-reader-intro">These are the decisions the reader can cite. Copy the full handoff to use it in a fresh chat.</p>
                {readable.entries.filter((entry) => entry.kind === "decision").map((entry) => (
                  <blockquote key={entry.id} className="sample-citation">
                    <p>{entry.text}</p>
                    <footer className="sample-credit">
                      <small>
                        {entry.author?.displayName} · v{entry.version}
                        {entry.version > 1 && ` · Edited by ${entry.updatedBy?.displayName}`}
                      </small>
                      <button className="text-link" onClick={() => switchView("canvas", entry.id)}>
                        View source <ArrowUpRight size={13} />
                      </button>
                    </footer>
                  </blockquote>
                ))}
                <details className="sample-export" open={copy === "manual" || undefined}>
                  <summary><FileText size={16} /> Full handoff · {readable.entries.length} entries</summary>
                  <pre tabIndex={0} aria-label="Portable project context">{formatProjectHandoff(readable)}</pre>
                </details>
                <Button variant="outline" onClick={copyHandoff}>
                  {copy === "copied" ? <Check /> : <Copy />}
                  {copy === "copied" ? "Copied" : "Copy handoff"}
                </Button>
                {copy === "manual" && <p role="status">Select and copy the full handoff above.</p>}
              </>
            ) : (
              <div className="sample-denied" role="status">
                <h3>Reader access revoked</h3>
                <p>This assistant’s key can no longer read the project. Copies it already received remain readable.</p>
              </div>
            )}
          </section>
          <aside className="sample-composer sample-access" aria-label="Sample owner controls">
            <h2><KeyRound size={19} /> Reader access</h2>
            <p>You control the field editor’s sample key. It can read this project’s entries while it is active.</p>
            <Button variant="outline" onClick={() => { setReaderActive(!readerActive); setCopy("idle"); }}>
              {readerActive ? "Revoke reader key" : "Give reader a new key"}
            </Button>
          </aside>
        </div>
      )}
      <section className="sample-end flex-wrap" aria-labelledby="sample-next">
        <div>
          <h2 id="sample-next" className="font-serif text-2xl">Try it with a teammate</h2>
          <p className="mt-2 max-w-xl text-sm leading-relaxed text-muted-foreground">
            Invite a teammate as an editor, follow the project in ChatGPT Work, and have them revise one decision.
          </p>
          <div className="mt-3 flex flex-wrap gap-x-5 gap-y-2">
            <Link className="text-link" href="/projects/">Create your own project <ArrowUpRight size={14} /></Link>
            <Link className="text-link" href="/install/#projects">Invite a collaborator</Link>
            <Link className="text-link" href="/install/#project-changes">Follow a project in ChatGPT</Link>
          </div>
        </div>
        {(project !== initialProject || !readerActive) && (
          <button className="text-link" onClick={resetSample}>
            Reset sample
          </button>
        )}
      </section>
    </>
  );
}
