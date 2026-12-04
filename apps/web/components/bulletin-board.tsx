"use client";

import Link from "next/link";
import { useState } from "react";
import { BookOpen, ChevronRight, Pin } from "lucide-react";
import { AppShell, Empty, ErrorBox, PageHeading } from "@/components/shared";
import { Button } from "@/components/ui/button";
import { MemoryDetail } from "@/components/memory-editor";
import { SharedNote } from "@/components/shared-memory-note";
import { type Connection, useResource } from "@/lib/api";

function BoardContents() {
  const peers = useResource<{ connections: Connection[] }>("/connections", 30_000);
  const [selection, setSelection] = useState("");
  const [opened, setOpened] = useState<string | null>(() => typeof window !== "undefined" ? new URLSearchParams(window.location.search).get("note") : null);
  const active = peers.data?.connections.filter(peer => peer.state === "active") ?? [];
  const path = "/memory-board" + (selection ? "?connectionId=" + encodeURIComponent(selection) : "");
  type PinSummary = { id: string; title: string; bankName?: string };
  const notes = useResource<{ memories: PinSummary[] }>(path, 30_000);
  const peer = active.find(p => p.id === selection);
  const groups = new Map<string, PinSummary[]>();
  for (const note of notes.data?.memories ?? []) {
    const group = groups.get(note.bankName ?? "") ?? [];
    group.push(note);
    groups.set(note.bankName ?? "", group);
  }
  return <div className="workspace-ui">
    <div className="workspace-page-head"><PageHeading title="Bulletin board"
      description="Pin notes from your library and read the notes your connections have pinned for you."
      action={<Button asChild variant="outline"><Link href="/memories/"><BookOpen />Memory library</Link></Button>} /></div>
    <section className="workspace-sheet">
      <div className="workspace-section-heading"><h2>{peer ? peer.displayName + "’s board" : selection ? "Connection’s board" : "Your pins"}</h2>
        <label className="grid gap-1 text-sm">Whose board?
          <select className="rounded border bg-background p-2" value={selection} onChange={event => {
            setOpened(null); setSelection(event.target.value);
          }}>
            <option value="">My board</option>
            {active.map(p => <option key={p.id} value={p.id}>{p.displayName} · @{p.handle}</option>)}
          </select>
        </label>
      </div>
      <div className="workspace-sheet-body">
        {(notes.error || peers.error) && <ErrorBox message={notes.error || peers.error!} />}
        {notes.loading && <p>Loading pins…</p>}
        {Array.from(groups, ([name, items]) => <section key={name} className="mb-4">
          {name && <h3 className="mb-2 break-words font-semibold">{name}</h3>}
          {items.map(note => <button className="vault-row" key={note.id} onClick={() => setOpened(note.id)}>
          <span className="workspace-row-mark"><Pin /></span><span className="vault-row-copy"><strong>{note.title}</strong></span><ChevronRight />
        </button>)}
        </section>)}
        {notes.data && !notes.data.memories.length && <Empty icon={Pin} title={selection ? "No shared pins yet" : "Pin your first note"}
          description={selection ? "This person’s pinned notes appear here when they grant you access." : "Open a memory and choose Pin to board. Its readers stay the same."}
          action={!selection ? <Button asChild variant="outline"><Link href="/memories/">Open memory library</Link></Button> : undefined} />}
      </div>
    </section>
    {opened && (selection ? <SharedNote id={opened} path={"/connections/" + selection + "/shared-memories"} close={() => setOpened(null)} />
      : <MemoryDetail id={opened} onClose={() => setOpened(null)} onChanged={() => void notes.reload()} />)}
  </div>;
}

export function BulletinBoard() {
  return <AppShell active="Bulletin board"><BoardContents /></AppShell>;
}
