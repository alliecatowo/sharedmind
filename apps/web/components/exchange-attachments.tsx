"use client";

import Link from "next/link";
import { useRef, useState } from "react";
import { ChevronRight, FileText, Paperclip } from "lucide-react";
import { api, useResource, type Conversation } from "@/lib/api";
import type { MemoryRecord, MemorySummary } from "@/lib/memories";
import { ErrorBox, errorText } from "@/components/shared";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

type Attachment = { id: string; title: string; mine: boolean };
type Wording = { id: string; title: string; text: string };

function AttachMemory({
  path,
  peer,
  onSaved,
}: {
  path: string;
  peer: Conversation["peer"];
  onSaved: () => void;
}) {
  const library = useResource<{ memories: MemorySummary[] }>("/memories");
  const [selected, setSelected] = useState("");
  const preview = useResource<{ memory: MemoryRecord }>(
    selected ? "/memories/" + encodeURIComponent(selected) : null,
  );
  const current = preview.data?.memory;
  const memory = current?.id === selected && !preview.loading ? current : null;
  const retry = useRef<{ id: string; revision: string; key: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <DialogContent className="max-h-[90vh] overflow-y-auto">
      <DialogHeader>
        <DialogTitle>Attach a memory</DialogTitle>
        <DialogDescription>
          Share the title and text with {peer.displayName} (@{peer.handle}) and
          their connected assistant in this exchange.
        </DialogDescription>
      </DialogHeader>
      <form
        className="form-stack"
        onSubmit={async (event) => {
          event.preventDefault();
          if (!memory || busy) return;
          setBusy(true);
          setError(null);
          if (retry.current?.id !== memory.id || retry.current.revision !== memory.revision) {
            retry.current = { id: memory.id, revision: memory.revision, key: crypto.randomUUID() };
          }
          try {
            await api(path, {
              memoryId: memory.id,
              revision: memory.revision,
              idempotencyKey: retry.current.key,
            });
            onSaved();
          } catch (e) {
            setError(errorText(e));
            void preview.reload();
          } finally {
            setBusy(false);
          }
        }}
      >
        <div className="field">
          <Label htmlFor="exchange-memory-note">Your memory</Label>
          <Select
            value={selected}
            disabled={busy || !library.data?.memories.length}
            onValueChange={(id) => {
              setSelected(id);
              setError(null);
            }}
          >
            <SelectTrigger id="exchange-memory-note">
              <SelectValue placeholder="Choose a memory" />
            </SelectTrigger>
            <SelectContent>
              {library.data?.memories.map(({ id, title }) => (
                <SelectItem key={id} value={id}>
                  {title}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        {library.loading && <p className="text-sm">Loading your memories…</p>}
        {library.data && !library.data.memories.length && (
          <p className="text-sm">
            Save a note in{" "}
            <Link className="text-link" href="/memories/">your memory library</Link>
            {" "}first.
          </p>
        )}
        {selected && preview.loading && <p className="text-sm">Loading wording…</p>}
        {memory && (
          <div className="space-y-2">
            <p className="break-words font-medium">{memory.title}</p>
            <blockquote className="vault-excerpt">{memory.text}</blockquote>
            <p className="text-sm text-muted-foreground">
              Revoke the attachment to stop future reads. Readers may keep a
              copy of wording they already received.
            </p>
          </div>
        )}
        {(error || library.error || preview.error) && (
          <ErrorBox message={error || library.error || preview.error || ""} />
        )}
        <Button type="submit" disabled={busy || !memory || !!preview.error}>
          {busy ? "Attaching…" : "Share in this exchange"}
        </Button>
      </form>
    </DialogContent>
  );
}

function AttachmentWording({ mine, path, onRevoked }: { mine: boolean; path: string; onRevoked: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const detail = useResource<{ attachment: Wording }>(path);
  return (
    <>
      {detail.loading && <p>Loading wording…</p>}
      {(detail.error || error) && <ErrorBox message={detail.error || error || ""} />}
      {detail.data && <blockquote className="vault-excerpt">{detail.data.attachment.text}</blockquote>}
      {mine && (
        <Button
          type="button"
          variant="outline"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            setError(null);
            try {
              await api(path, undefined, "DELETE");
              onRevoked();
            } catch (e) {
              setError(errorText(e));
            } finally {
              setBusy(false);
            }
          }}
        >
          {busy ? "Revoking…" : "Revoke attachment"}
        </Button>
      )}
    </>
  );
}

function OpenAttachment({
  attachment,
  path,
  onRevoked,
}: {
  attachment: Attachment;
  path: string;
  onRevoked: () => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <button type="button" className="vault-row">
          <span className="vault-icon"><FileText aria-hidden="true" /></span>
          <span className="vault-row-copy">
            <strong>{attachment.title}</strong>
            <small>{attachment.mine ? "Shared by you" : "Shared with you"}</small>
          </span>
          <ChevronRight aria-hidden="true" />
        </button>
      </DialogTrigger>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="break-words">{attachment.title}</DialogTitle>
          <DialogDescription>
            Wording shared in this exchange.
          </DialogDescription>
        </DialogHeader>
        {open && (
          <AttachmentWording
            mine={attachment.mine}
            path={path + "/" + encodeURIComponent(attachment.id)}
            onRevoked={() => {
              setOpen(false);
              onRevoked();
            }}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

export function ExchangeAttachments({ conversation }: { conversation: Conversation }) {
  const path = "/conversations/" + encodeURIComponent(conversation.id) + "/memory-attachments";
  const list = useResource<{ attachments: Attachment[] }>(path);
  const [open, setOpen] = useState(false);
  const attached = list.data?.attachments ?? [];
  return (
    <Card className="mt-6">
      <CardHeader>
        <CardTitle>Attached memories</CardTitle>
        <CardDescription>Notes shared by the people in this exchange.</CardDescription>
      </CardHeader>
      <CardContent>
        {list.error ? (
          <ErrorBox message={list.error} />
        ) : (
          <>
            {list.loading && <p className="text-sm">Loading attachments…</p>}
            {list.data && !attached.length && (
              <p className="text-sm text-muted-foreground">No attached memories yet.</p>
            )}
            {attached.map((attachment) => (
              <OpenAttachment key={attachment.id} attachment={attachment} path={path} onRevoked={list.reload} />
            ))}
            <Dialog open={open} onOpenChange={setOpen}>
              <DialogTrigger asChild>
                <Button className="mt-4" variant="outline" type="button">
                  <Paperclip aria-hidden="true" />
                  Attach a memory
                </Button>
              </DialogTrigger>
              {open && (
                <AttachMemory
                  path={path}
                  peer={conversation.peer}
                  onSaved={() => {
                    setOpen(false);
                    void list.reload();
                  }}
                />
              )}
            </Dialog>
          </>
        )}
      </CardContent>
    </Card>
  );
}
