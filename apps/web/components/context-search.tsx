"use client";

import { useState, type FormEvent } from "react";
import { ArrowUpRight, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ProjectDialog } from "@/components/project-dialogs";
import { errorText } from "@/components/shared";
import { api } from "@/lib/api";
import { searchFallbackMessages } from "../../../shared/search-feedback";

type Match = {
  id: string; title: string; text: string; kind: string;
  authorHandle: string | null; editorHandle?: string | null; version: number | string;
};
type SearchResults = {
  results: Match[]; method: "hybrid" | "keyword"; semanticCount: number; searchedCount: number; partialSemanticCount?: number; semanticFallback?: keyof typeof searchFallbackMessages;
};

export function ContextSearch({ endpoint, scope, onSelect }: {
  endpoint: string; scope: "project" | "memories"; onSelect: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const label = scope === "project" ? "Search project" : "Find in assistant-enabled notes";
  return <>
    <Button type="button" variant="outline" onClick={() => setOpen(true)}><Search />{label}</Button>
    {open && <SearchDialog endpoint={endpoint} scope={scope} label={label} onClose={() => setOpen(false)}
      onSelect={id => { setOpen(false); onSelect(id); }} />}
  </>;
}

function SearchDialog({ endpoint, scope, label, onSelect, onClose }: {
  endpoint: string; scope: "project" | "memories"; label: string;
  onSelect: (id: string) => void; onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [response, setResponse] = useState<SearchResults | null>(null);
  const fallback = response?.semanticFallback;
  const retry = fallback === "timed_out" || fallback === "temporarily_unavailable";
  async function search(e: FormEvent) {
    e.preventDefault();
    if (busy || !query.trim()) return;
    setBusy(true);
    setError("");
    setResponse(null);
    try { setResponse(await api<SearchResults>(endpoint, { query: query.trim(), limit: 8 })); }
    catch (e) { setError(errorText(e)); }
    finally { setBusy(false); }
  }
  return <ProjectDialog title={label} description={scope === "project"
    ? "Ask about a decision, task or note. Open a result to read the original entry."
    : "Search the wording of memories you have given your assistant permission to read."} onClose={onClose}>
    <form onSubmit={search} className="flex gap-2">
      <Input autoFocus aria-label="Search wording" placeholder={scope === "project" ? "What did we decide about…" : "What do I remember about…"}
        value={query} maxLength={240} disabled={busy} onChange={e => { setQuery(e.target.value); setResponse(null); setError(""); }} />
      <Button type="submit" disabled={busy || !query.trim()}>{retry ? "Retry search" : "Search"}</Button>
    </form>
    <div role="status" className="text-sm text-muted-foreground">
      {busy && "Searching…"}
      {response && (response.results.length
        ? (response.method === "hybrid" ? "Ranked by meaning and wording" : "Ranked by wording") +
          (response.method === "hybrid" && (response.semanticCount < response.searchedCount || (response.partialSemanticCount ?? 0) > 0)
            ? " · some passages use wording only" : "")
        : fallback ? "No wording matches." : "No matching entries. Try another phrase.")}
      {fallback && <p>{searchFallbackMessages[fallback]}</p>}
    </div>
    {error && <p role="alert">{error}</p>}
    {response && response.results.length > 0 && <ul className="max-h-[45dvh] overflow-y-auto divide-y">
      {response.results.map(result => <li key={result.id}><button type="button" className="w-full text-left py-3 px-1 hover:bg-muted focus-visible:outline-2"
        onClick={() => onSelect(result.id)}>
        <span className="flex items-baseline justify-between gap-2 font-semibold">{result.title}<ArrowUpRight size={15} aria-hidden="true" /></span>
        <span className="block text-sm text-muted-foreground line-clamp-3 whitespace-pre-line">{result.text}</span>
        {scope === "project" && <span className="block mt-1 text-xs text-muted-foreground">{result.kind} · {result.authorHandle ? "@" + result.authorHandle : "Former member"} · v{result.version}
          {result.editorHandle && result.editorHandle !== result.authorHandle && " · edited by @" + result.editorHandle}
          {typeof result.version === "number" && result.version > 1 && result.editorHandle === null && " · edited by a former member"}</span>}
      </button></li>)}
    </ul>}
  </ProjectDialog>;
}
