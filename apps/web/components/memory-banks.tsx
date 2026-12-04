"use client";

import { useState } from "react";
import { BookOpen, ChevronRight, Folder, FolderPlus } from "lucide-react";
import { toast } from "sonner";
import { api, useResource } from "@/lib/api";
import type { MemoryBank, MemorySummary } from "@/lib/memories";
import { Empty, ErrorBox, errorText } from "@/components/shared";
import { Button } from "@/components/ui/button";
import { BankChoice } from "@/components/bank-choice";
import { Input } from "@/components/ui/input";

export function MemoryBanks({ memories, openMemory, addMemory, banks, reload, loading, loadError }: {
  memories: MemorySummary[]; openMemory: (id: string) => void; addMemory: (bankId: string) => void;
  banks: MemoryBank[]; reload: () => Promise<void>; loading: boolean; loadError: string | null;
}) {
  const [selection, select] = useState("");
  const [name, setName] = useState("");
  const [showForm, setShowForm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const bankId = selection || banks.find(b => b.isDefault)?.id || banks[0]?.id || "unfiled";
  const bank = banks.find(b => b.id === bankId);
  const notes = memories.filter(memory => (memory.bankId ?? "unfiled") === bankId);
  async function change(action: () => Promise<unknown>) {
    setBusy(true);
    setError("");
    try { await action(); await reload(); } catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  }

  return <section className="workspace-sheet">
    <div className="workspace-section-heading">
      <div><h2>Memory banks</h2><p>Group notes by project, person or topic. Each note keeps its own readers.</p></div>
      <Button variant="outline" onClick={() => setShowForm(!showForm)}><FolderPlus />New bank</Button>
    </div>
    <div className="workspace-sheet-body space-y-5">
      {showForm && <form className="flex flex-wrap items-end gap-2" onSubmit={event => {
        event.preventDefault();
        void change(async () => {
          const created = await api<{ id: string }>("/memory-banks", { name });
          select(created.id); setName(""); setShowForm(false); toast.success("Bank created.");
        });
      }}>
        <label className="grid flex-1 gap-2 text-sm font-medium">Bank name
          <Input required maxLength={80} value={name} onChange={event => setName(event.target.value)} autoFocus />
        </label>
        <Button disabled={busy || !name.trim()}>Create bank</Button>
      </form>}
      {(error || loadError) && <ErrorBox message={error || loadError!} />}
      {loading && <p>Loading banks…</p>}
      <div className="grid gap-5 sm:grid-cols-[minmax(0,13rem)_minmax(0,1fr)]">
        <nav aria-label="Memory banks" className="flex flex-col items-stretch gap-1">
          {[...banks, { id: "unfiled", name: "Unfiled", isDefault: !banks.some(b => b.isDefault) }].map(b =>
            <Button key={b.id} variant={bankId === b.id ? "secondary" : "ghost"} aria-pressed={bankId === b.id}
              className="h-auto justify-start whitespace-normal break-words text-left" onClick={() => select(b.id)}>
              <Folder /><span className="min-w-0">{b.name}{b.isDefault && <small className="block">Default destination</small>}</span>
            </Button>)}
        </nav>
        <div className="min-w-0 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="break-words text-lg font-semibold">{bank?.name ?? "Unfiled"}</h3>
            <Button variant="outline" onClick={() => addMemory(bankId)}>Add note here</Button>
          </div>
          {notes.map(note => <button key={note.id} className="vault-row" onClick={() => openMemory(note.id)}>
            <span className="workspace-row-mark"><BookOpen /></span>
            <span className="vault-row-copy"><strong>{note.title}</strong><small>{note.sharedConnectionIds.length ? "Shared with connections" : note.assistantAccess ? "Available to your assistant" : "Private"}</small></span><ChevronRight />
          </button>)}
          {!notes.length && <Empty icon={Folder} title="No notes here yet" description="Add a note here, or open a saved memory and choose a bank." />}
          <fieldset className="space-y-3 border-t pt-4 text-sm" disabled={busy || !!loadError}>
            <legend className="sr-only">Destination settings</legend>
            {bank && <label className="flex items-start gap-2"><input type="checkbox" checked={bank.assistantVisible} onChange={e => {
              const assistantVisible = e.target.checked;
              void change(() => api("/memory-banks/" + bank.id + "/visibility", { assistantVisible }, "PUT"));
            }} />Show this bank’s name in ChatGPT so I can choose it by name.</label>}
            {bank && <label className="flex items-start gap-2"><input type="checkbox" checked={!!bank.boardLabel} onChange={e => {
              const boardLabel = e.target.checked;
              void change(() => api("/memory-banks/" + bank.id + "/board-label", { boardLabel }, "PUT"));
            }} />Show this bank’s name beside pinned notes to connections who can read them.</label>}
            {bankId !== (banks.find(b => b.isDefault)?.id ?? "unfiled") && <Button variant="outline" disabled={busy}
              onClick={() => void change(() => api("/memory-banks/default", { bankId: bank?.id ?? null }, "PUT"))}>Use as default for new notes</Button>}
            <p className="text-muted-foreground">The default applies when you save a note on the web or ask ChatGPT to save wording. Existing notes stay where you filed them.</p>
          </fieldset>
        </div>
      </div>
    </div>
  </section>;
}

export function FileMemory({ memory, saved }: { memory: MemorySummary; saved: () => void }) {
  const banks = useResource<{ banks: MemoryBank[] }>("/memory-banks");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  if (!banks.data?.banks.length) return null;
  return <fieldset disabled={busy} className="grid gap-2">
    <BankChoice banks={banks.data.banks} value={memory.bankId ?? "unfiled"} label="File in bank"
      onChange={async selected => {
        setBusy(true); setError("");
        try {
          await api("/memories/" + memory.id + "/bank", { bankId: selected === "unfiled" ? null : selected, revision: memory.revision }, "PUT");
          saved(); toast.success("Memory filed.");
        } catch (e) { setError(errorText(e)); } finally { setBusy(false); }
      }} />
    {error && <ErrorBox message={error} />}
  </fieldset>;
}
