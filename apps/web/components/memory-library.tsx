"use client";

import { useState } from "react";
import Link from "next/link";
import {
  BookOpen,
  ChevronRight,
  Download,
  FileInput,
  FilePenLine,
  FolderLock,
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
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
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
import { MemoryImport } from "@/components/memory-import";
import { useResource, type Connection } from "@/lib/api";
import type { MemorySummary } from "@/lib/memories";

function SharedNote({
  path,
  id,
  close,
}: {
  path: string;
  id: string;
  close: () => void;
}) {
  const data = useResource<{ memory: { title: string; text: string } }>(
    path + "/" + id,
  );
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>
            {data.data?.memory.title ?? "Shared memory"}
          </DialogTitle>
          <DialogDescription>
            Wording this connection chose to share with you.
          </DialogDescription>
        </DialogHeader>
        {data.loading && <p>Loading memory…</p>}
        {data.error && <ErrorBox message={data.error} />}
        {data.data && (
          <blockquote className="vault-excerpt">
            {data.data.memory.text}
          </blockquote>
        )}
      </DialogContent>
    </Dialog>
  );
}

function PeerMemories({ peer }: { peer: Connection }) {
  const path = "/connections/" + peer.id + "/shared-memories";
  const result = useResource<{ memories: { id: string; title: string }[] }>(
    path,
  );
  const [opened, setOpened] = useState<string | null>(null);
  return (
    <div className="mt-4">
      {result.error && <ErrorBox message={result.error} />}
      {result.loading && <p>Loading shared memories…</p>}
      {result.data?.memories.map((m) => (
        <button
          className="vault-row"
          key={m.id}
          onClick={() => setOpened(m.id)}
        >
          <span className="vault-icon">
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
    <Card>
      <CardHeader>
        <CardTitle>Shared with you</CardTitle>
      </CardHeader>
      <CardContent>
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
      </CardContent>
    </Card>
  );
}

function LibraryContents() {
  const vault = useResource<{ memories: MemorySummary[] }>("/memories");
  const [opened, setOpened] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [filter, setFilter] = useState("all");
  const [query, setQuery] = useState("");
  const [tab, setTab] = useState("mine");
  const items = vault.data?.memories ?? [];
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
    setTab("mine");
    setQuery("");
    setFilter("all");
    void vault.reload();
  };
  return (
    <>
      <PageHeading
        title="Your memory library"
        description="Keep the things you want your assistants to know. Choose the exact wording and who can read it."
        action={
          <div className="flex flex-wrap gap-2">
            {items.length > 0 && (
              <Button asChild variant="outline">
                <a href="/api/memories/export" download="sharedmind-memories.json">
                  <Download />
                  Export my memories
                </a>
              </Button>
            )}
            <MemoryImport onSaved={saved} />
            <Button onClick={() => setCreating(true)}>
              <Plus />
              Add memory
            </Button>
          </div>
        }
      />
      <p className="mb-5 text-sm text-muted-foreground">
        For complete conversation archives and source-linked review on your computer, open the{" "}
        <Link className="text-link" href="/vault/">local vault guide</Link>.
      </p>
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList aria-label="Memory libraries">
          <TabsTrigger value="mine">
            <BookOpen />
            My memories
          </TabsTrigger>
          <TabsTrigger value="peers">
            <Users />
            Shared with me
          </TabsTrigger>
        </TabsList>
        <TabsContent value="mine" className="mt-4">
          <Card>
            <CardHeader>
              <div className="flex items-center justify-between gap-2">
                <CardTitle>Saved memories</CardTitle>
                {vault.data && (
                  <span className="text-sm text-muted-foreground">
                    {items.length} / 200
                  </span>
                )}
              </div>
            </CardHeader>
            <CardContent>
              {vault.error && <ErrorBox message={vault.error} />}
              {vault.loading && <p>Loading memories…</p>}
              {!!items.length && (
                <>
                  <div className="vault-filter">
                    <div className="relative min-w-0 flex-1">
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
                  {filtered.map((m) => (
                    <button
                      type="button"
                      key={m.id}
                      className="vault-row"
                      onClick={() => setOpened(m.id)}
                    >
                      <span className="vault-icon">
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
                      <span className="vault-access">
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
                      <ChevronRight />
                    </button>
                  ))}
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
            </CardContent>
          </Card>
        </TabsContent>
        <TabsContent value="peers" className="mt-4">
          <FromConnections />
        </TabsContent>
      </Tabs>
      {opened && (
        <MemoryDetail
          key={opened}
          id={opened}
          onClose={() => setOpened(null)}
          onChanged={() => void vault.reload()}
        />
      )}
      {creating && (
        <NewMemory onClose={() => setCreating(false)} onSaved={saved} />
      )}
    </>
  );
}

export function MemoryLibrary() {
  return (
    <AppShell active="Memories">
      <LibraryContents />
    </AppShell>
  );
}
