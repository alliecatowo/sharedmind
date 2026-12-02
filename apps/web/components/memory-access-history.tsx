"use client";

import Link from "next/link";
import { useState } from "react";
import { api, useResource } from "@/lib/api";
import { ErrorBox, errorText } from "@/components/shared";
import { Button } from "@/components/ui/button";

type Peer = { handle: string; displayName: string };

type Receipt = {
  id: string;
  scope: "owner_assistant" | "connection" | "exchange";
  channel: "assistant" | "website";
  conversationId: string | null;
  returnedAt: string;
  peer: Peer | null;
};

type ExchangeAccess = {
  id: string;
  conversationId: string;
  attachedAt: string;
  peer: Peer;
};

type History = {
  receipts: Receipt[];
  attachments: ExchangeAccess[];
  nextAttachment: string | null;
};

const utcDate = new Intl.DateTimeFormat("en", {
  dateStyle: "medium",
  timeStyle: "long",
  timeZone: "UTC",
});

function UtcTime({ value }: { value: string }) {
  return <time dateTime={value}>{utcDate.format(new Date(value))}</time>;
}

function exchangeLink(id: string) {
  return "/conversation/?id=" + encodeURIComponent(id);
}

function ReceiptItem({ receipt }: { receipt: Receipt }) {
  const { scope, channel, peer, conversationId, returnedAt } = receipt;
  const label = scope === "owner_assistant"
    ? "Your connected assistant"
    : scope === "exchange"
      ? "One exchange"
      : "Connection share";
  return (
    <li className="border-t border-border py-2.5 text-sm">
      <p className="font-medium">{label}</p>
      {peer ? (
        <p className="break-words">
          {peer.displayName} <span className="text-muted-foreground">@{peer.handle}</span>
          {" · "}{channel === "assistant" ? "Connected assistant" : "SharedMind website"}
        </p>
      ) : null}
      <p className="text-muted-foreground"><UtcTime value={returnedAt} /></p>
      {scope === "exchange" && conversationId ? (
        <Link className="text-link text-xs" href={exchangeLink(conversationId)}>
          View exchange
        </Link>
      ) : null}
    </li>
  );
}

function AccessPage({
  path, after, updatePage,
}: {
  path: string;
  after: string | null;
  updatePage: (cursor: string | null) => void;
}) {
  const history = useResource<History>(path);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const data = history.data;

  async function revoke(attachment: ExchangeAccess) {
    setBusy(attachment.id);
    setError("");
    setNotice("");
    try {
      await api(
        "/conversations/" + attachment.conversationId + "/memory-attachments/" + attachment.id,
        undefined,
        "DELETE",
      );
      await history.reload();
      setNotice("Attachment revoked. This exchange can no longer retrieve the wording from that attachment.");
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(null);
    }
  }

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">Current exchange attachments</h3>
        <Button type="button" variant="ghost" size="sm" disabled={history.loading || !!busy} onClick={history.reload}>
          Refresh
        </Button>
      </div>
      {history.loading ? <p className="text-sm" role="status">Loading access history…</p> : null}
      {history.error || error ? <ErrorBox message={history.error || error} /> : null}
      <p aria-live="polite" className="text-sm">{notice}</p>
      {data && !history.error ? (
        <>
          {data.attachments.length ? (
            <ul className="space-y-2">
              {data.attachments.map(attachment => (
                <li key={attachment.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border p-2.5 text-sm">
                  <div className="min-w-0 break-words">
                    <p className="font-medium">{attachment.peer.displayName} <span className="text-muted-foreground">@{attachment.peer.handle}</span></p>
                    <p className="text-muted-foreground">Attached <UtcTime value={attachment.attachedAt} /></p>
                    <Link className="text-link text-xs" href={exchangeLink(attachment.conversationId)}>View exchange</Link>
                  </div>
                  <Button type="button" size="sm" variant="outline" disabled={!!busy}
                    aria-label={"Revoke attachment for " + attachment.peer.displayName}
                    onClick={() => void revoke(attachment)}>
                    {busy === attachment.id ? "Revoking…" : "Revoke attachment"}
                  </Button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted-foreground">{after ? "No further active attachments." : "This note has no active exchange attachments."}</p>
          )}
          {after || data.nextAttachment ? (
            <div className="flex flex-wrap gap-2">
              {after ? (
                <Button type="button" variant="outline" size="sm" onClick={() => updatePage(null)}>First attachments</Button>
              ) : null}
              {data.nextAttachment ? (
                <Button type="button" variant="outline" size="sm" onClick={() => updatePage(data.nextAttachment)}>More attachments</Button>
              ) : null}
            </div>
          ) : null}
          <div className="mt-3">
            <h3 className="text-sm font-semibold">Recent wording reads</h3>
            <p className="mb-2 text-sm text-muted-foreground">
              Each receipt records when SharedMind returned the wording. Whether a person saw it is unknown.
            </p>
            {data.receipts.length ? (
              <ol>{data.receipts.map(receipt => <ReceiptItem key={receipt.id} receipt={receipt} />)}</ol>
            ) : (
              <p className="text-sm">No recorded wording reads for this note in the past 30 days.</p>
            )}
            <p className="mt-2 text-xs text-muted-foreground">Showing up to 100 receipts from the past 30 days.</p>
          </div>
        </>
      ) : null}
    </>
  );
}

export function MemoryAccessHistory({ id }: { id: string }) {
  const [after, setAfter] = useState<string | null>(null);
  const path = "/memories/" + encodeURIComponent(id) + "/access-history"
    + (after ? "?attachmentAfter=" + encodeURIComponent(after) : "");
  return <AccessPage key={path} path={path} after={after} updatePage={setAfter} />;
}
