"use client";

import Image from "next/image";
import Link from "next/link";
import { useState, type FormEvent } from "react";
import { ArrowUpRight, Check, Copy, FileText, Plus } from "lucide-react";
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

export function ProjectSample() {
  const [entries, setEntries] = useState(initialEntries);
  const [draft, setDraft] = useState(initialDraft);
  const [kind, setKind] = useState<ProjectEntry["kind"]>("decision");
  const [tab, setTab] = useState<"canvas" | "handoff">("canvas");
  const [copy, setCopy] = useState<"idle" | "copied" | "manual">("idle");
  const [notice, setNotice] = useState("");
  const revision = entries.length + 1;
  const context: ProjectHandoff = {
    projectId: "tideway-sample",
    title: "Tideway field guide",
    role: "editor",
    revision,
    entries,
    omittedCount: 0,
  };
  const handoff = formatProjectHandoff(context);
  const canAddEntry = !!draft.trim() && entries.length < 12;
  function addEntry(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canAddEntry) return;
    const author = { agentId: "sample-you", displayName: "You", handle: "sample-editor" };
    const next = sampleEntry(
      "sample-" + crypto.randomUUID(),
      kind,
      draft.trim(),
      author,
      new Date().toISOString(),
    );
    setEntries((current) => [...current, next]);
    setDraft("");
    setCopy("idle");
    setNotice("Added to this sample. The handoff now includes your entry.");
  }
  async function copyHandoff() {
    try {
      await navigator.clipboard.writeText(handoff);
      setCopy("copied");
    } catch {
      setCopy("manual");
    }
  }
  function resetSample() {
    setEntries(initialEntries);
    setDraft(initialDraft);
    setNotice("");
    setCopy("idle");
    setTab("canvas");
  }
  return (
    <>
      <div className="sample-mast">
        <span>Sample project</span>
        <nav aria-label="Project setup" className="flex flex-wrap justify-end gap-x-5 gap-y-2">
          <Link className="text-link" href="/install/#chatgpt">
            Set up SharedMind in ChatGPT
          </Link>
          <Link className="text-link" href="/projects/">
            Open your projects <ArrowUpRight size={14} />
          </Link>
        </nav>
      </div>
      <header className="sample-header">
        <div>
          <h1>Tideway field guide</h1>
          <p>
            Ellis and Maya are taking a field guide to print. Add a decision, then give a fresh
            assistant the current handoff.
          </p>
        </div>
        <Image
          src="/tideway.webp"
          alt="An etched footbridge along the project’s marsh route"
          width={1400}
          height={467}
          unoptimized
        />
      </header>
      <div className="sample-controls">
        <div role="group" aria-label="Project view">
          <button aria-pressed={tab === "canvas"} onClick={() => setTab("canvas")}>
            Project canvas
          </button>
          <button aria-pressed={tab === "handoff"} onClick={() => setTab("handoff")}>
            Agent handoff
          </button>
        </div>
        <span>Revision {revision}</span>
      </div>
      {tab === "canvas" ? (
        <div className="sample-work">
          <section aria-label="Project entries">
            {entries.map((e) => (
              <article key={e.id} className="sample-entry">
                <span>{labels[e.kind]}</span>
                <p>{e.text}</p>
                <small>{e.author?.displayName}</small>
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
            <p>This fictional workspace stays in this tab.</p>
            {!!notice && (
              <div role="status">
                {notice}{" "}
                <button className="text-link" type="button" onClick={() => setTab("handoff")}>
                  View handoff
                </button>
              </div>
            )}
          </form>
        </div>
      ) : (
        <section className="sample-export">
          <div>
            <FileText size={19} />
            <h2>Current project handoff</h2>
          </div>
          <p>Copy this into another assistant and ask, “What did we decide, and what’s next?”</p>
          <Button variant="outline" onClick={copyHandoff}>
            {copy === "copied" ? <Check /> : <Copy />}
            {copy === "copied" ? "Copied" : "Copy handoff"}
          </Button>
          {copy === "manual" && <p role="status">Select and copy the text below.</p>}
          <pre tabIndex={0} aria-label="Portable project context">
            {handoff}
          </pre>
        </section>
      )}
      <footer className="sample-end">
        <Link className="text-link" href="/projects/">
          Create your own project <ArrowUpRight size={14} />
        </Link>
        {entries.length > initialEntries.length && (
          <button className="text-link" onClick={resetSample}>
            Reset sample
          </button>
        )}
      </footer>
    </>
  );
}
