"use client";

import Link from "next/link";
import { useState } from "react";
import { FileText, History, LockKeyhole, Pencil, Pin, Trash2, Users } from "lucide-react";
import { toast } from "sonner";
import { api, useResource, type Connection } from "@/lib/api";
import type { MemoryBank, MemoryRecord } from "@/lib/memories";
import { dateText, ErrorBox, errorText } from "@/components/shared";
import { BankChoice } from "@/components/bank-choice";
import { FileMemory } from "@/components/memory-banks";
import { MemoryAccessHistory } from "@/components/memory-access-history";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";

type EditProps = {
  memory?: MemoryRecord;
  onSaved: () => void;
  onCancel: () => void;
};

function MemoryForm({ memory, conversationId, onSaved, onCancel, bankChoice = "default", banks = [] }: EditProps & { conversationId?: string; bankChoice?: string; banks?: MemoryBank[] }) {
  const [destination, setDestination] = useState(bankChoice);
  const [title, setTitle] = useState(memory?.title ?? "");
  const [text, setText] = useState(memory?.text ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [key] = useState(() => crypto.randomUUID());
  return (
    <form
      className="form-stack"
      onSubmit={async (event) => {
        event.preventDefault();
        if (busy) return;
        setBusy(true);
        setError("");
        try {
          if (memory) {
            await api(
              "/memories/" + memory.id,
              { title, text, revision: memory.revision },
              "PATCH",
            );
          } else {
            await api("/memories", {
              title,
              text,
              source: { kind: "manual" },
              ...(conversationId ? {conversationId} : {}),
              ...(destination === "default" ? {} : { bankId: destination === "unfiled" ? null : destination }),
              idempotencyKey: key,
            });
          }
          toast.success("Private memory saved.");
          onSaved();
        } catch (e) {
          setError(errorText(e));
        } finally {
          setBusy(false);
        }
      }}
    >
      <div className="field">
        <Label htmlFor="memory-title">Title</Label>
        <Input
          id="memory-title"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          maxLength={100}
          required
          placeholder="Weekend food preferences"
        />
      </div>
      <div className="field">
        <Label htmlFor="memory-text">Memory</Label>
        <Textarea
          id="memory-text"
          value={text}
          onChange={(e) => setText(e.target.value)}
          maxLength={4000}
          rows={7}
          required
          placeholder="Write the exact wording you want to keep."
        />
      </div>
      {!memory && banks.length > 0 && <BankChoice banks={banks} value={destination} onChange={setDestination} label="Save in bank" withDefault defaultLabel={conversationId ? "Use topic rule, then my default bank" : undefined} />}
      <p className="text-sm text-muted-foreground">
        {memory
          ? "Changing the wording withdraws existing shares and exchange attachments and removes the board pin. After saving, you can review the new wording and grant access again."
          : "Only you can see this memory until you grant access to your assistant or a connection."}
      </p>
      {error && <ErrorBox message={error} />}
      <div className="flex flex-wrap gap-2">
        <Button disabled={busy || !title.trim() || !text.trim()}>
          {busy ? "Saving…" : "Save private memory"}
        </Button>
        <Button type="button" variant="outline" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

export function NewMemory({
  bankChoice, banks, onClose, conversationId,
  onSaved,
}: {
  bankChoice: string; banks: MemoryBank[]; conversationId?:string;
  onClose: () => void;
  onSaved: () => void;
}) {
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Add a memory</DialogTitle>
          <DialogDescription>
            {conversationId ? "Write the wording you choose to keep from this exchange." : "Save a note in your private library."}
          </DialogDescription>
        </DialogHeader>
        <MemoryForm
          bankChoice={bankChoice} banks={banks} conversationId={conversationId}
          onCancel={onClose}
          onSaved={() => {
            onSaved();
            onClose();
          }}
        />
      </DialogContent>
    </Dialog>
  );
}

function ShareMemory({ memory, onCancel, onSaved, onHistory }: Required<EditProps> & { onHistory: () => void }) {
  const peers = useResource<{ connections: Connection[] }>("/connections");
  const [selected, setSelected] = useState(memory.sharedConnectionIds);
  const [assistantAccess, setAssistantAccess] = useState(
    memory.assistantAccess,
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const active =
    peers.data?.connections.filter((c) => c.state === "active") ?? [];
  return (
    <form
      className="form-stack"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setError("");
        try {
          await api(
            "/memories/" + memory.id + "/shares",
            {
              connectionIds: active
                .filter((c) => selected.includes(c.id))
                .map((c) => c.id),
              assistantAccess,
              revision: memory.revision,
            },
            "PUT",
          );
          toast.success("Memory access updated.");
          onSaved();
        } catch (e) {
          setError(errorText(e));
        } finally {
          setBusy(false);
        }
      }}
    >
      <blockquote className="vault-excerpt">{memory.text}</blockquote>
      <fieldset className="space-y-2">
        <legend className="mb-2 text-sm font-medium">
          Who can read this wording?
        </legend>
        <label className="vault-person">
          <input
            type="checkbox"
            checked={assistantAccess}
            onChange={(e) => setAssistantAccess(e.target.checked)}
          />
          <span>
            My connected assistant{" "}
            <small>Read from my ChatGPT conversations</small>
          </span>
        </label>
        {active.map((c) => (
          <label key={c.id} className="vault-person">
            <input
              type="checkbox"
              checked={selected.includes(c.id)}
              onChange={(e) =>
                setSelected(
                  e.target.checked
                    ? [...selected, c.id]
                    : selected.filter((id) => id !== c.id),
                )
              }
            />
            <span>
              {c.displayName} <small>@{c.handle}</small>
            </span>
          </label>
        ))}
        {peers.loading && <p>Loading connections…</p>}
        {peers.data && !active.length && (
          <p className="text-sm">
            Connect with someone first.{" "}
            <Link href="/connections/" className="text-link">
              Manage connections
            </Link>
          </p>
        )}
      </fieldset>
      <p className="text-sm text-muted-foreground">
        Each selected reader can see the title and text. A selected connection
        can use their assistant to read it. Source details stay private.
        Clearing access stops future reads.
      </p>
      {(error || peers.error) && <ErrorBox message={error || peers.error!} />}
      <div className="flex flex-wrap gap-2">
        <Button disabled={busy || !peers.data || !!peers.error}>
          {busy ? "Saving…" : "Save access"}
        </Button>
        <Button type="button" variant="outline" onClick={onCancel}>
          Back
        </Button>
        <Button type="button" variant="ghost" onClick={onHistory}>
          Access history and exchange attachments
        </Button>
      </div>
    </form>
  );
}

export function MemoryDetail({
  id,
  onClose,
  onChanged,
}: {
  id: string;
  onClose: () => void;
  onChanged: () => void;
}) {
  const detail = useResource<{ memory: MemoryRecord }>("/memories/" + id);
  const [view, setView] = useState<"read" | "edit" | "share" | "history" | "delete">(
    "read",
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const m = detail.data?.memory;
  const dialogTitle = {
    read: m?.title ?? "Memory",
    edit: "Edit memory",
    share: "Manage memory access",
    history: "Access history",
    delete: "Delete this memory?",
  }[view];
  const saved = () => {
    setView("read");
    void detail.reload();
    onChanged();
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="break-words">
            {dialogTitle}
          </DialogTitle>
          <DialogDescription>
            {view === "delete"
              ? "Deletion removes this note and its access history from your library and ends access through memory sharing. Any excerpt you published in a project stays there until it is withdrawn."
              : view === "read"
                ? "Your saved wording and its access settings."
                : m?.title}
          </DialogDescription>
        </DialogHeader>
        {detail.error && <ErrorBox message={detail.error} />}
        {!m && detail.loading && <p>Loading memory…</p>}
        {m && view === "read" && (
          <>
            <blockquote className="vault-excerpt">{m.text}</blockquote>
            <FileMemory memory={m} saved={saved} />
            <div className="vault-meta">
              <div>
                <FileText />
                <span>
                  {m.source.kind === "import"
                    ? (m.source.label ?? "Imported excerpt")
                    : "Written by you"}
                  {m.source.reference && <small>{m.source.reference}</small>}
                  {m.source.capturedAt && (
                    <small>Source date {dateText(m.source.capturedAt)}</small>
                  )}
                </span>
              </div>
              <div>
                <LockKeyhole />
                <span>
                  {m.sharedConnectionIds.length
                    ? "Shared with " +
                      m.sharedConnectionIds.length +
                      (m.sharedConnectionIds.length === 1
                        ? " connection"
                        : " connections")
                    : m.assistantAccess
                      ? "Available to your assistant"
                      : "Private in library"}
                  {m.assistantAccess && m.sharedConnectionIds.length > 0 && (
                    <small>Also available to your assistant</small>
                  )}
                </span>
              </div>
              <p>
                Saved {dateText(m.createdAt)} · Expires {dateText(m.expiresAt)}
              </p>
            </div>
            {error && <ErrorBox message={error} />}
            <p className="text-sm text-muted-foreground">{m.pinned
              ? "Pinned to your bulletin board. Readers with access to this wording can see the pin."
              : "Pin this wording to your bulletin board for its current and future readers."}</p>
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" disabled={busy} onClick={async () => {
                setBusy(true); setError("");
                try {
                  await api("/memories/" + id + "/pin", { pinned: !m.pinned, revision: m.revision }, "PUT");
                  saved(); toast.success(m.pinned ? "Pin removed." : "Pinned to board.");
                } catch (e) { setError(errorText(e)); } finally { setBusy(false); }
              }}><Pin />{m.pinned ? "Unpin from board" : "Pin to board"}</Button>
              <Button onClick={() => setView("share")}>
                <Users />
                Manage access
              </Button>
              <Button variant="outline" onClick={() => setView("history")}>
                <History />
                Access history
              </Button>
              <Button variant="outline" onClick={() => setView("edit")}>
                <Pencil />
                Edit
              </Button>
              <Button variant="ghost" onClick={() => setView("delete")}>
                <Trash2 />
                Delete
              </Button>
            </div>
          </>
        )}
        {m && view === "edit" && (
          <MemoryForm
            memory={m}
            onCancel={() => setView("read")}
            onSaved={saved}
          />
        )}
        {m && view === "share" && (
          <ShareMemory
            memory={m}
            onCancel={() => setView("read")}
            onSaved={saved}
            onHistory={() => setView("history")}
          />
        )}
        {m && view === "history" && (
          <>
            <div className="flex flex-wrap gap-2">
              <Button type="button" onClick={() => setView("share")}>Manage assistant and connection access</Button>
              <Button type="button" variant="outline" onClick={() => setView("read")}>Back to note</Button>
            </div>
            <MemoryAccessHistory id={m.id} />
          </>
        )}
        {m && view === "delete" && (
          <>
            <p className="break-words">{m.title}</p>
            {error && <ErrorBox message={error} />}
            <div className="flex gap-2">
              <Button
                variant="destructive"
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  setError("");
                  try {
                    await api("/memories/" + id, undefined, "DELETE");
                    toast.success("Memory deleted.");
                    onChanged();
                    onClose();
                  } catch (e) {
                    setError(errorText(e));
                    setBusy(false);
                  }
                }}
              >
                {busy ? "Deleting…" : "Delete memory"}
              </Button>
              <Button
                variant="outline"
                disabled={busy}
                onClick={() => setView("read")}
              >
                Keep memory
              </Button>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

export function SaveConversationMemory({conversationId}:{conversationId:string}) {
  const [open,setOpen] = useState(false);
  const banks = useResource<{banks:MemoryBank[]}>(open ? "/memory-banks" : null);
  return <>
    <Button variant="outline" onClick={()=>setOpen(true)}>Save a private note</Button>
    {open && <NewMemory conversationId={conversationId} bankChoice="default" banks={banks.data?.banks ?? []} onClose={()=>setOpen(false)} onSaved={()=>setOpen(false)} />}
  </>;
}
