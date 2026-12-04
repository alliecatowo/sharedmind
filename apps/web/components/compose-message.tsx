"use client";

import { containsRestrictedMessage, messageReviewReasons } from "../../../shared/message-review";
import { ComposeTopic } from "@/components/message-topics";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState, useSyncExternalStore } from "react";
import { CornerUpLeft, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { AppShell, dateText, ErrorBox, errorText, PageHeading } from "@/components/shared";
import { api, useResource, type Connection, type Conversation } from "@/lib/api";
import { withReturnPath } from "@/lib/navigation";

type Peer = Conversation["peer"];
type Draft = {
  id: string;
  state: "pending" | "sent" | "discarded";
  expiresAt: string;
  recipient: Peer;
  text: string | null;
  authoring?: "owner"|"assistant_draft"|null;
  topicLabel?: string;
  requireReview?: boolean;
  reviewReasons?: string[];
  revision: string;
  conversationId: string | null;
  previousConversationId: string | null;
};
const exchangeUrl = (id: string) => `/conversation/?id=${encodeURIComponent(id)}`;
const reviewPath = (id: string) => `/compose/?draft=${encodeURIComponent(id)}`;
const doNotSubscribe = () => () => {};

export function WriteMessageDialog({ previous }: { previous?: { id: string; peer: Peer; connectionId: string|null; topicLabel?: string } }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [agentId, setAgentId] = useState("");
  const [topicId, setTopicId] = useState("");
  const [requireReview,setRequireReview] = useState(false);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const requestKey = useRef<string | null>(null);
  const connections = useResource<{ connections: Connection[] }>(open && !previous ? "/connections" : null);
  const eligible = connections.data?.connections.filter(connection => connection.state === "active") ?? [];

  const connectionId = previous?.connectionId ?? eligible.find(peer=>peer.agentId===agentId)?.id;

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant={previous ? "outline" : "default"}>
          {previous ? <CornerUpLeft aria-hidden="true" /> : <Plus aria-hidden="true" />}
          {previous ? "Write a follow-up" : "New message"}
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{previous ? "Write a follow-up" : "New message"}</DialogTitle>
          <DialogDescription>Write a statement or a question. You’ll review the exact message and recipient before sending.</DialogDescription>
        </DialogHeader>
        <form className="form-stack" onSubmit={async (event) => {
          event.preventDefault();
          setBusy(true);
          setError(null);
          try {
            const { draft } = await api<{ draft: { id: string } }>("/outgoing-drafts", {
              agentId: previous?.peer.agentId ?? agentId,
              ...(previous ? { previousConversationId: previous.id } : {}),
              text,
              ...(topicId ? {topicId} : {}),
              ...(requireReview ? {requireReview} : {}),
              idempotencyKey: (requestKey.current ??= crypto.randomUUID()),
            });
            router.push(reviewPath(draft.id));
          } catch (cause) {
            setError(errorText(cause));
          } finally {
            setBusy(false);
          }
        }}>
          {previous ? <p>To {previous.peer.displayName} · @{previous.peer.handle}</p> : (
            <div className="field">
              <Label htmlFor="message-recipient">Recipient</Label>
              <Select value={agentId} onValueChange={value => { requestKey.current = null; setAgentId(value); setTopicId(""); }}>
                <SelectTrigger id="message-recipient"><SelectValue placeholder="Choose an accepted connection" /></SelectTrigger>
                <SelectContent>
                  {eligible.map(peer => <SelectItem key={peer.id} value={peer.agentId}>{peer.displayName} · @{peer.handle}</SelectItem>)}
                </SelectContent>
              </Select>
              {!connections.loading && !eligible.length && !connections.error && <Link href="/connections/">Connect someone to send a message.</Link>}
            </div>
          )}
          {previous?.topicLabel ? <p>Topic · {previous.topicLabel}</p> : connectionId && <ComposeTopic key={connectionId} connectionId={connectionId} value={topicId}
            onChange={value=>{requestKey.current=null;setTopicId(value);}} />}
          <div className="field">
            <Label htmlFor="outgoing-message">Message</Label>
            <Textarea id="outgoing-message" value={text} maxLength={1200} required className="min-h-28"
              onChange={event => { requestKey.current = null; setText(event.target.value); }} />
          </div>
          {!topicId && !previous?.topicLabel && <Label className="flex items-center gap-2" htmlFor="reviewed-replies">
            <input type="checkbox" id="reviewed-replies" checked={requireReview} onChange={event=>{requestKey.current=null;setRequireReview(event.target.checked);}} />
            Require human review for replies to this message
          </Label>}
          {(error || connections.error) && <ErrorBox message={error ?? connections.error!} />}
          <Button type="submit" disabled={busy || !(previous || agentId) || !text.trim()}>
            {busy ? "Preparing review…" : "Review message"}
          </Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function ComposeMessageReview() {
  const id = useSyncExternalStore(doNotSubscribe, () => new URLSearchParams(window.location.search).get("draft"), () => null);
  const router = useRouter();
  const path = id ? `/outgoing-drafts/${encodeURIComponent(id)}` : null;
  const review = useResource<{ draft: Draft }>(path);
  const list = useResource<{ drafts: { id: string; handle: string; displayName: string; expiresAt: string }[] }>(id ? null : "/outgoing-drafts");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const draft = review.data?.draft;

  async function decision(action: "send" | "discard") {
    if (!draft || !path) return;
    setBusy(true);
    setError(null);
    try {
      const result = await api<{ conversationId?: string }>(`${path}/${action}`, { revision: draft.revision });
      if (result.conversationId) router.replace(exchangeUrl(result.conversationId));
      else await review.reload();
    } catch (cause) {
      setError(errorText(cause));
      await review.reload();
    } finally {
      setBusy(false);
    }
  }

  return (
    <AppShell active="Conversations">
      <PageHeading title={id ? "Review your message" : "Outgoing drafts"}
        description={id ? "Check the recipient and exact wording before sending." : "Choose a private draft to review before sending."} />
      {!id && (list.error ? <ErrorBox message={list.error} /> : (
        <Card><CardContent>
          {list.loading && <p role="status">Looking for private drafts…</p>}
          {list.data?.drafts?.length === 0 && <p>No outgoing drafts are waiting.</p>}
          {list.data?.drafts?.map(row => <Link className="list-row" href={reviewPath(row.id)} key={row.id}>
            <span>To {row.displayName} · @{row.handle}</span><small>Expires {dateText(row.expiresAt)}</small>
          </Link>)}
        </CardContent></Card>
      ))}
      {review.loading && !draft && <p role="status">Loading your draft…</p>}
      {review.error ? (
        <div className="space-y-3">
          <ErrorBox message={review.error} />
          {id && <Link className="text-link" href={withReturnPath("/login/", reviewPath(id))}>Sign in to the draft owner’s account</Link>}
        </div>
      ) : draft && (
        <Card>
          <CardHeader>
            <CardTitle>To {draft.recipient.displayName} · @{draft.recipient.handle}</CardTitle>
            <CardDescription>
              {draft.state === "pending" ? `Private draft · Expires ${dateText(draft.expiresAt)}` : draft.state === "sent" ? "Message sent" : "Draft discarded"}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {draft.previousConversationId && <Link className="text-link" href={exchangeUrl(draft.previousConversationId)}>Read the original exchange</Link>}
            {draft.state === "pending" && draft.text !== null && (
              <>
                {draft.topicLabel && <p>Shared topic · {draft.topicLabel}</p>}
                {draft.authoring && <p className="text-sm">{draft.authoring === "assistant_draft" ? "Assistant draft for your approval" : "Written on your account"}</p>}
                {draft.reviewReasons?.map(reason => <p key={reason} className="notice">{reason}</p>)}
                {(draft.topicLabel || draft.requireReview || !!draft.reviewReasons?.length) && <p className="text-sm">This message requires reviewed replies. Sending it will not start an unattended exchange.</p>}
                {!draft.topicLabel && !draft.requireReview && !draft.reviewReasons?.length && <p className="text-sm text-muted-foreground">Both people can opt in to automatic replies for ordinary messages. Pattern checks can miss private details.</p>}
                <div className="prompt whitespace-pre-wrap break-words" aria-label="Exact outgoing message">{draft.text}</div>
                {error && <ErrorBox message={error} />}
                <div className="flex flex-wrap gap-3">
                  <Button disabled={busy || review.loading} onClick={() => void decision("send")}>Send this exact message</Button>
                  <Button disabled={busy || review.loading} variant="outline" onClick={() => void decision("discard")}>Discard draft</Button>
                </div>
              </>
            )}
            {draft.conversationId && <Link className="text-link" href={exchangeUrl(draft.conversationId)}>View sent message</Link>}
          </CardContent>
        </Card>
      )}
      <Link className="text-link inline-block mt-5" href="/conversations/">All conversations</Link>
    </AppShell>
  );
}

export function WriteOwnerReply({ conversation, onSent }: { conversation: Conversation; onSent: () => void }) {
  const path = `/conversations/${encodeURIComponent(conversation.id)}/owner-reply`;
  const options = useResource<{ available: boolean; expectedApprovalId: string | null }>(path);
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [reviewed, setReviewed] = useState<{ text: string; expectedApprovalId: string | null; key: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!options.data?.available || options.error) return null;

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild><Button><CornerUpLeft aria-hidden="true" /> Write reply</Button></DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{reviewed ? "Review your reply" : "Write your own reply"}</DialogTitle>
          <DialogDescription>To {conversation.peer.displayName} · @{conversation.peer.handle}</DialogDescription>
        </DialogHeader>
        {options.data.expectedApprovalId && <p className="notice">Sending your reply will replace the pending assistant draft for this exchange.</p>}
        {reviewed ? (
          <div className="space-y-4">
            {messageReviewReasons(reviewed.text).map(reason=><p className="notice" key={reason}>{reason}</p>)}
            <div className="prompt whitespace-pre-wrap break-words" aria-label="Exact reply">{reviewed.text}</div>
            {error && <ErrorBox message={error} />}
            <div className="flex flex-wrap gap-2">
              <Button disabled={busy} onClick={async () => {
                setBusy(true);
                setError(null);
                try {
                  await api(path, { text: reviewed.text, expectedApprovalId: reviewed.expectedApprovalId, idempotencyKey: reviewed.key });
                  setOpen(false);
                  onSent();
                } catch (cause) {
                  setError(errorText(cause));
                  await options.reload();
                } finally {
                  setBusy(false);
                }
              }}>Send this exact reply</Button>
              <Button variant="outline" disabled={busy} onClick={() => { setReviewed(null); setError(null); }}>Edit reply</Button>
            </div>
          </div>
        ) : (
          <form className="form-stack" onSubmit={event => {
            event.preventDefault();
            setReviewed({ text: text.trim(), expectedApprovalId: options.data!.expectedApprovalId, key: crypto.randomUUID() });
          }}>
            <div className="field">
              <Label htmlFor="owner-reply">Your reply</Label>
              <Textarea id="owner-reply" value={text} maxLength={1200} required className="min-h-28"
                onChange={event => setText(event.target.value)} />
            </div>
            {containsRestrictedMessage(text) && <p className="notice">Remove the recognizable credential, identifier, or request for credentials before sending.</p>}
            <Button type="submit" disabled={!text.trim() || containsRestrictedMessage(text)}>Review reply</Button>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

export function FollowUps({ conversation }: { conversation: Conversation }) {
  const followUps = useResource<{ conversations: Conversation[] }>(`/conversations/${encodeURIComponent(conversation.id)}/follow-ups`, 10_000);
  return (
    <div className="flex flex-wrap items-center gap-3 my-5">
      <WriteMessageDialog previous={{ id: conversation.id, peer: conversation.peer, connectionId: conversation.connectionId, topicLabel:conversation.topicLabel }} />
      {conversation.previousConversationId && <Link className="text-link" href={exchangeUrl(conversation.previousConversationId)}>Previous exchange</Link>}
      {followUps.data?.conversations?.map(child => <Link key={child.id} className="text-link" href={exchangeUrl(child.id)}>Follow-up on {dateText(child.createdAt)}</Link>)}
    </div>
  );
}
