"use client";

import Link from "next/link";
import { useState } from "react";
import { api, useResource, type Connection } from "@/lib/api";
import { ErrorBox, errorText } from "@/components/shared";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";

type Scope = "connection" | "exchange";
type Disclosure = {
  id: string;
  title: string;
  conversationId: string | null;
  expiresAt: string;
};

type PreviewPage = { disclosures: Disclosure[]; next: string | null; checkedAt: string };
type Wording = { disclosure: Disclosure & { text: string }; checkedAt: string };

const utcDate = new Intl.DateTimeFormat("en", {
  dateStyle: "medium", timeStyle: "long", timeZone: "UTC",
});
const duration = new Intl.RelativeTimeFormat("en", { style: "long" });

function remaining(expiresAt: string, checkedAt: string) {
  const minutes = Math.max(0, Math.floor((Date.parse(expiresAt) - Date.parse(checkedAt)) / 60_000));
  if (minutes >= 1440) return duration.format(Math.floor(minutes / 1440), "day");
  if (minutes >= 60) return duration.format(Math.floor(minutes / 60), "hour");
  if (minutes >= 1) return duration.format(minutes, "minute");
  return "in less than a minute";
}

function DisclosureContext({ item, checkedAt }: { item: Disclosure; checkedAt: string }) {
  return (
    <div className="space-y-1 break-words text-sm text-muted-foreground">
      {item.conversationId ? (
        <p>
          Only this exchange{" · "}
          <Link className="text-link" href={"/conversation/?id=" + encodeURIComponent(item.conversationId)}>
            View exchange
          </Link>
        </p>
      ) : <p>Across this connection</p>}
      <p>
        Expires {remaining(item.expiresAt, checkedAt)}{" · "}
        <time dateTime={item.expiresAt}>{utcDate.format(new Date(item.expiresAt))}</time>
      </p>
    </div>
  );
}

function WordingPreview({
  base, id, goBack, revoked,
}: {
  base: string;
  id: string;
  goBack: () => void;
  revoked: () => void;
}) {
  const detailPath = base + "/" + encodeURIComponent(id);
  const result = useResource<Wording>(detailPath);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const current = result.data;
  const item = current?.disclosure;

  async function revoke() {
    if (!item) return;
    setBusy(true);
    setError("");
    const path = item.conversationId
      ? "/conversations/" + encodeURIComponent(item.conversationId) + "/memory-attachments/" + encodeURIComponent(item.id)
      : detailPath;
    try {
      await api(path, undefined, "DELETE");
      revoked();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-3">
      <Button type="button" variant="outline" size="sm" disabled={busy} onClick={goBack}>Back to shares</Button>
      {result.loading ? <p role="status">Loading shared wording…</p> : null}
      {result.error || error ? <ErrorBox message={result.error || error} /> : null}
      {item && current && !result.error ? (
        <>
          <h3 className="break-words font-semibold">{item.title}</h3>
          <blockquote className="vault-excerpt">{item.text}</blockquote>
          <DisclosureContext item={item} checkedAt={current.checkedAt} />
          <Button type="button" variant="destructive" disabled={busy} onClick={() => void revoke()}>
            {busy ? "Revoking…" : item.conversationId ? "Revoke this attachment" : "Revoke this connection share"}
          </Button>
        </>
      ) : null}
    </div>
  );
}

function DisclosurePage({
  base, cursors, onNext, onPrevious,
}: {
  base: string;
  cursors: string[];
  onNext: (after: string) => void;
  onPrevious: () => void;
}) {
  const after = cursors.at(-1);
  const resource = useResource<PreviewPage>(base + (after ? "?after=" + encodeURIComponent(after) : ""));
  const [openId, setOpen] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const page = resource.data;
  if (openId) {
    return <WordingPreview
      base={base}
      id={openId}
      goBack={() => setOpen(null)}
      revoked={() => {
        setOpen(null);
        setNotice("Access revoked for this share.");
        void resource.reload();
      }}
    />;
  }
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">Open a share to see its exact wording.</p>
        <Button type="button" variant="ghost" size="sm" disabled={resource.loading} onClick={resource.reload}>Refresh</Button>
      </div>
      <p aria-live="polite" className="text-sm">{notice}</p>
      {resource.loading ? <p role="status">Checking current access…</p> : null}
      {resource.error ? <ErrorBox message={resource.error} /> : null}
      {page && !resource.error && !resource.loading ? (
        <>
          {page.disclosures.length ? (
            <ul className="workspace-disclosure-list">
              {page.disclosures.map(item => (
                <li key={item.id} className="workspace-disclosure-row">
                  <h3 className="break-words text-sm font-semibold">{item.title}</h3>
                  <DisclosureContext item={item} checkedAt={page.checkedAt} />
                  <Button type="button" variant="outline" size="sm" aria-label={"Open wording for " + item.title}
                    onClick={() => {
                      setNotice("");
                      setOpen(item.id);
                    }}>
                    Open wording
                  </Button>
                </li>
              ))}
            </ul>
          ) : <p className="text-sm">There are no active shares on this page.</p>}
          {after || page.next ? (
            <div className="flex flex-wrap gap-2">
              {after ? <Button type="button" variant="outline" size="sm" onClick={onPrevious}>Previous page</Button> : null}
              {page.next ? <Button type="button" variant="outline" size="sm" onClick={() => onNext(page.next!)}>Next page</Button> : null}
            </div>
          ) : null}
        </>
      ) : null}
    </div>
  );
}

function ScopedDisclosures({ connectionId, scope }: { connectionId: string; scope: Scope }) {
  const [cursors, setCursors] = useState<string[]>([]);
  const base = "/connections/" + encodeURIComponent(connectionId) + "/outgoing-memories/" + scope;
  return <DisclosurePage
    key={cursors.at(-1) ?? "first"}
    base={base}
    cursors={cursors}
    onNext={after => setCursors(previous => [...previous, after])}
    onPrevious={() => setCursors(previous => previous.slice(0, -1))}
  />;
}

export function ConnectionDisclosures({ peer }: { peer: Connection }) {
  const [scope, setScope] = useState<Scope>("connection");
  return (
    <Dialog onOpenChange={open => { if (!open) setScope("connection"); }}>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm">Preview shares</Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg workspace-dialog">
        <DialogHeader>
          <DialogTitle className="break-words">What {peer.displayName} can read</DialogTitle>
          <DialogDescription>Preview the notes you chose to share with this connection.</DialogDescription>
        </DialogHeader>
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant={scope === "connection" ? "default" : "outline"} aria-pressed={scope === "connection"}
            onClick={() => setScope("connection")}>Connection shares</Button>
          <Button type="button" variant={scope === "exchange" ? "default" : "outline"} aria-pressed={scope === "exchange"}
            onClick={() => setScope("exchange")}>Exchange attachments</Button>
        </div>
        <ScopedDisclosures key={scope} scope={scope} connectionId={peer.id} />
      </DialogContent>
    </Dialog>
  );
}
