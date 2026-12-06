"use client";
import { ContextSearch } from "@/components/context-search";

import { useEffect, useState } from "react";
import Link from "next/link";
import {
  BookOpen,
  ChevronRight,
  Download,
  FileInput,
  FilePenLine,
  FolderLock,
  Folders,
  LockKeyhole,
  Plus,
  Search,
  Users,
} from "lucide-react";
import {
  AppShell,
  Empty,
  ErrorBox,
  PageHeading,
  dateText,
} from "@/components/shared";
import { Button } from "@/components/ui/button";
import { SharedNote } from "@/components/shared-memory-note";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { MemoryDetail, NewMemory } from "@/components/memory-editor";
import { MemoryBanks } from "@/components/memory-banks";
import { MemoryImport } from "@/components/memory-import";
import { useResource, type Connection } from "@/lib/api";
import type { MemoryBank, MemorySummary } from "@/lib/memories";

function PeerMemories({ peer }: { peer: Connection }) {
  const path = "/connections/" + peer.id + "/shared-memories";
  const result = useResource<{ memories: { id: string; title: string }[] }>(
    path,
  );
  const [opened, setOpened] = useState<string | null>(null);
  return (
    <div className="workspace-peer-notes">
      {result.error && <ErrorBox message={result.error} />}
      {result.loading && <p>Loading shared memories…</p>}
      {result.data?.memories.map((m) => (
        <button
          className="vault-row"
          key={m.id}
          onClick={() => setOpened(m.id)}
        >
          <span className="workspace-row-mark" aria-hidden="true">
            <Users />
          </span>
          <span className="vault-row-copy">
            <strong>{m.title}</strong>
            <small>Shared by {peer.displayName}</small>
          </span>
          <ChevronRight />
        </button>
      ))}
      {result.data && !result.data.memories.length && (
        <Empty
          icon={FolderLock}
          title="No memories shared with you"
          description={
            peer.displayName +
            " can grant you access to individual memories from their library."
          }
        />
      )}
      {opened && (
        <SharedNote path={path} id={opened} close={() => setOpened(null)} />
      )}
    </div>
  );
}

function FromConnections() {
  const peers = useResource<{ connections: Connection[] }>("/connections");
  const [selected, setSelected] = useState("");
  const active =
    peers.data?.connections.filter((c) => c.state === "active") ?? [];
  const peer = active.find((c) => c.id === selected) ?? active[0];
  return (
    <section
      className="workspace-sheet workspace-peer-sheet"
      aria-labelledby="peer-library-heading"
    >
      <div className="workspace-section-heading">
        <h2 id="peer-library-heading">Shared with you</h2>
        <p>Only the memories each person chooses to share.</p>
      </div>
      <div className="workspace-sheet-body">
        {peers.error && <ErrorBox message={peers.error} />}
        {peers.loading && <p>Loading connections…</p>}
        {peer ? (
          <>
            <Label htmlFor="memory-peer">Connection</Label>
            <Select value={peer.id} onValueChange={setSelected}>
              <SelectTrigger id="memory-peer" className="mt-2">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {active.map((c) => (
                  <SelectItem key={c.id} value={c.id}>
                    {c.displayName} · @{c.handle}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <PeerMemories key={peer.id} peer={peer} />
          </>
        ) : (
          peers.data && (
            <Empty
              icon={Users}
              title="Connect with someone first"
              description="Once you connect, each of you can choose specific memories to share."
              action={
                <Button asChild variant="outline">
                  <Link href="/connections/">Open connections</Link>
                </Button>
              }
            />
          )
        )}
      </div>
    </section>
  );
}

function LibraryContents() {
  const vault = useResource<{ memories: MemorySummary[] }>("/memories", 30000);
  const banks = useResource<{ banks: MemoryBank[] }>("/memory-banks");
  const [opened, setOpened] = useState<string | null>(null);
  const [creating, setCreating] = useState<string | null>(null);
  const [filter, setFilter] = useState("all");
  const [query, setQuery] = useState("");
  const [tab, setTab] = useState("mine");
  const items = vault.data?.memories ?? [];
  const availableMemories = vault.data?.memories;
  useEffect(() => {
    if (!availableMemories) return;
    let active = true;
    const followCitation = () => {
      const hash = window.location.hash;
      if (!hash.startsWith("#memory-")) return;
      const id = hash.slice("#memory-".length);
      if (active && availableMemories.some(memory => memory.id === id)) setOpened(id);
    };
    queueMicrotask(followCitation);
    window.addEventListener("hashchange", followCitation);
    return () => { active = false; window.removeEventListener("hashchange", followCitation); };
  }, [availableMemories]);
  const closeMemory = () => {
    if (window.location.hash.startsWith("#memory-")) {
      window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search);
    }
    setOpened(null);
  };
  const needle = query.trim().toLocaleLowerCase();
  const filtered = items.filter((m) => {
    const matchesText = (m.title + " " + (m.source.label ?? ""))
      .toLocaleLowerCase()
      .includes(needle);
    const shared = m.sharedConnectionIds.length > 0 || m.assistantAccess;
    return (
      matchesText &&
      (filter === "all" || (filter === "shared" ? shared : !shared))
    );
  });
  const saved = () => {
    if (tab !== "banks") setTab("mine");
    setQuery("");
    setFilter("all");
    void vault.reload();
  };
  return (
    <div className="workspace-ui workspace-library">
      <div className="workspace-page-head">
        <PageHeading
          title="Your memory library"
          description="Save useful details. Choose who can read them."
          action={
            <div className="workspace-heading-actions">
              {items.length > 0 && (
                <Button asChild variant="outline">
                  <a
                    href="/api/memories/export"
                    download="sharedmind-memories.json"
                  >
                    <Download />
                    Export my memories
                  </a>
                </Button>
              )}
              <Button asChild variant="outline"><Link href="/board/">Bulletin board</Link></Button>
              <MemoryImport onSaved={saved} banks={banks.data?.banks} />
              <Button onClick={() => setCreating("default")}>
                <Plus />
                Add memory
              </Button>
            </div>
          }
        />
      </div>
      <Tabs value={tab} onValueChange={setTab} className="workspace-tabs">
        <TabsList aria-label="Memory libraries">
          <TabsTrigger value="mine">
            <BookOpen />
            My memories
          </TabsTrigger>
          <TabsTrigger value="banks"><Folders />Banks</TabsTrigger>
          <TabsTrigger value="peers">
            <Users />
            Shared with me
          </TabsTrigger>
        </TabsList>
        <TabsContent value="mine" className="mt-4">
          <section
            className="workspace-sheet"
            aria-labelledby="saved-library-heading"
          >
            <div className="workspace-section-heading">
              <div>
                <h2 id="saved-library-heading">Saved memories</h2>
                <p>Private until you choose an assistant or connection.</p>
              </div>
              {items.some(m => m.assistantAccess) && <ContextSearch
                key={items.filter(m => m.assistantAccess).map(m => m.id + m.revision).join("/")}
                endpoint="/memories/search" scope="memories" onSelect={setOpened} />}
              {vault.data && (
                <span className="workspace-tally">{items.length} saved</span>
              )}
            </div>
            <div className="workspace-sheet-body">
              {vault.error && <ErrorBox message={vault.error} />}
              {vault.loading && <p>Loading memories…</p>}
              {!!items.length && (
                <>
                  <div className="vault-filter workspace-filter">
                    <div className="relative min-w-0 flex-1 workspace-search">
                      <Search
                        aria-hidden="true"
                        className="absolute left-3 top-2.5 size-4 text-muted-foreground"
                      />
                      <Input
                        aria-label="Search saved memories by title or source"
                        placeholder="Search title or source"
                        className="pl-9"
                        value={query}
                        onChange={(e) => setQuery(e.target.value)}
                      />
                    </div>
                    <Select value={filter} onValueChange={setFilter}>
                      <SelectTrigger aria-label="Filter by access">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="all">All access</SelectItem>
                        <SelectItem value="private">Private only</SelectItem>
                        <SelectItem value="shared">Shared by me</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="workspace-column-head" aria-hidden="true">
                    <span>Memory / source</span>
                    <span>Access</span>
                  </div>
                  <div className="workspace-register">
                    {filtered.map((m) => (
                      <button
                        id={"memory-" + m.id}
                        type="button"
                        key={m.id}
                        className="vault-row workspace-memory-row"
                        onClick={() => setOpened(m.id)}
                      >
                        <span className="workspace-row-mark" aria-hidden="true">
                          {m.source.kind === "import" ? (
                            <FileInput />
                          ) : (
                            <FilePenLine />
                          )}
                        </span>
                        <span className="vault-row-copy">
                          <strong>{m.title}</strong>
                          <small>
                            {m.source.kind === "import"
                              ? (m.source.label ?? "Imported")
                              : "Written by you"}{" "}
                            · {dateText(m.updatedAt)}
                          </small>
                        </span>
                        <span
                          className={`vault-access workspace-access ${m.sharedConnectionIds.length || m.assistantAccess ? "workspace-access-shared" : ""}`}
                        >
                          {m.sharedConnectionIds.length || m.assistantAccess ? (
                            <Users />
                          ) : (
                            <LockKeyhole />
                          )}
                          {m.sharedConnectionIds.length
                            ? "Shared · " + m.sharedConnectionIds.length
                            : m.assistantAccess
                              ? "My assistant"
                              : "Private in library"}
                        </span>
                        <ChevronRight aria-hidden="true" />
                      </button>
                    ))}
                  </div>
                  {!filtered.length && (
                    <Empty
                      icon={Search}
                      title="No matching memories"
                      description="Try a different title, source or access filter."
                    />
                  )}
                </>
              )}
              {vault.data && !items.length && (
                <Empty
                  icon={BookOpen}
                  title="Save your first memory"
                  description="Write a preference, instruction or useful fact. You can also import specific excerpts from a conversation export."
                />
              )}
            </div>
            <div className="workspace-sheet-foot">
              <span>Looking for complete conversation archives?</span>
              <Link className="text-link" href="/vault/">
                Open the local vault guide <ChevronRight aria-hidden="true" />
              </Link>
            </div>
          </section>
        </TabsContent>
        <TabsContent value="banks" className="mt-4">
          <MemoryBanks memories={items} openMemory={setOpened} addMemory={setCreating} banks={banks.data?.banks ?? []}
            loading={banks.loading} loadError={banks.error} reload={banks.reload} />
        </TabsContent>
        <TabsContent value="peers" className="mt-4">
          <FromConnections />
        </TabsContent>
      </Tabs>
      {opened && (
        <MemoryDetail
          key={opened}
          id={opened}
          onClose={closeMemory}
          onChanged={() => void vault.reload()}
        />
      )}
      {creating && (
        <NewMemory bankChoice={creating} banks={banks.data?.banks ?? []} onClose={() => setCreating(null)} onSaved={saved} />
      )}
    </div>
  );
}

export function MemoryLibrary() {
  return (
    <AppShell active="Memories">
      <LibraryContents />
    </AppShell>
  );
}
