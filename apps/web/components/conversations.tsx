"use client";
import { SaveConversationMemory } from "@/components/memory-editor";
import Link from "next/link";
import { useState, useSyncExternalStore } from "react";
import { ShieldCheck, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  CardDescription,
} from "@/components/ui/card";
import { FollowUps, WriteMessageDialog, WriteOwnerReply } from "@/components/compose-message";
import { ExchangeAttachments } from "@/components/exchange-attachments";
import { ExchangePlan } from "@/components/exchange-plan";
import { RequestRecovery } from "@/components/request-recovery";
import { UnattendedStatus, type UnattendedSummary } from "@/components/unattended-status";
import {
  AppShell,
  PageHeading,
  Empty,
  ErrorBox,
  errorText,
  StatusBadge,
  dateText,
} from "@/components/shared";
import {
  api,
  useResource,
  type Conversation,
  type Approval,
} from "@/lib/api";
export function Conversations() {
  const threads = useResource<{ conversations: Conversation[] }>("/conversations");
  const [filter, setFilter] = useState("all");
  const filtered =
    threads.data?.conversations.filter(
      (c) =>
        filter === "all" ||
        (filter === "waiting" &&
          [
            "queued",
            "event_delivered",
            "awaiting_response",
            "awaiting_approval",
          ].includes(c.state)) ||
        c.state === filter,
    ) ?? [];
  return (
    <AppShell active="Conversations">
      <PageHeading
        title="A little more understanding."
        description="Write a message, reply yourself, or review a draft from your assistant."
        action={<div className="flex flex-wrap items-center gap-3"><Link className="text-link" href="/compose/">Outgoing drafts</Link><WriteMessageDialog /></div>}
      />
      <div
        role="group"
        aria-label="Filter conversations"
        className="flex flex-wrap gap-2 mb-6"
      >
        {Object.entries({
          all: "All exchanges",
          waiting: "In progress",
          responded: "Responded",
          failed: "Failed",
        }).map(([value, label]) => (
          <Button
            key={value}
            variant={filter === value ? "secondary" : "ghost"}
            size="sm"
            aria-pressed={filter === value}
            onClick={() => setFilter(value)}
          >
            {label}
          </Button>
        ))}
      </div>
      {threads.data?.conversations.some((thread) => thread.direction === "incoming" && thread.state === "queued") && (
        <p className="notice mb-5">A request from before receiving setup may still be waiting. Open an incoming queued exchange to check whether you can handle it in ChatGPT.</p>
      )}
      <Card>
        <h2 className="sr-only">Conversations</h2>
        <CardContent>
          {threads.error ? (
            <ErrorBox message={threads.error} />
          ) : filtered.length ? (
            filtered.map((t) => (
              <Link
                className="list-row"
                href={`/conversation/?id=${encodeURIComponent(t.id)}`}
                key={t.id}
              >
                <div>
                  <h3>
                    {t.peer?.displayName ?? "Your assistant"}
                    <span className="ml-2 text-muted-foreground font-normal">
                      · {t.topicLabel ?? (t.topic === "other" ? "General" : t.topic)}
                    </span>
                  </h3>
                  <p>
                    {t.direction === "incoming"
                      ? "Incoming message"
                      : t.direction === "setup"
                        ? "Connection test"
                        : "Outgoing message"}{" "}
                    · {dateText(t.createdAt)}
                  </p>
                </div>
                <StatusBadge state={t.state} />
              </Link>
            ))
          ) : (
            <Empty
              title={
                filter === "all"
                  ? "Your messages will appear here."
                  : "No exchanges here yet."
              }
              description="Choose New message to write to an accepted connection."
            />
          )}
        </CardContent>
      </Card>
      <p className="text-xs text-muted-foreground leading-relaxed mt-5">
        Each exchange has one message and one reply. Write a linked follow-up to continue it.
      </p>
    </AppShell>
  );
}
export function ConversationDetail() {
  const id = useSyncExternalStore(
    () => () => {},
    () => new URLSearchParams(window.location.search).get("id"),
    () => null,
  );
  const detail = useResource<{ conversation: Conversation; localReply?: "start" | "manage" | null; unattended?: UnattendedSummary | null }>(
    id ? `/conversations/${encodeURIComponent(id)}` : null,
    10_000,
  );
  const [busy, setBusy] = useState(false);
  const [detailRefresh, setDetailRefresh] = useState(0);
  const c = detail.data?.conversation;
  return (
    <AppShell active="Conversations">
      <Link className="text-link inline-block mb-6" href="/conversations/">
        All conversations
      </Link>
      <PageHeading
        title={
          c
            ? `Exchange with ${c.peer?.displayName ?? "your assistant"}`
            : "Conversation"
        }
        description="The exact request, response, and current state of this exchange."
        action={
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              void detail.reload();
              setDetailRefresh((version) => version + 1);
            }}
          >
            <RefreshCw />
            Refresh status
          </Button>
        }
      />
      {detail.error ? (
        <ErrorBox message={detail.error} />
      ) : c ? (
        <>
          {detail.data?.unattended && <UnattendedStatus summary={detail.data.unattended} />}
          <div className="flex flex-wrap items-center gap-3 mb-5">
            {detail.data?.unattended && <span className="text-xs text-muted-foreground">Message delivery:</span>}
            <StatusBadge state={c.state} />
            <span className="text-xs text-muted-foreground capitalize">
              {c.topicLabel ?? (c.topic === "other" ? "General" : c.topic)} · Expires {dateText(c.expiresAt)}
            </span>
          </div>
          {c.direction === "incoming" && c.state === "queued" && c.messages?.some(message => message.kind === "request") && (
            <RequestRecovery key={`${c.id}:${detailRefresh}`} conversationId={c.id} />
          )}
          {c.messages?.length ? (
            c.messages.map((m) => (
              <article key={m.id} className="message">
                <div className="message-meta">
                  <strong className="font-medium text-foreground capitalize">
                    {m.kind === "request" ? "Message" : "Reply"}
                  </strong>
                  {m.authoring && <span>{{owner:"Written by the sender",assistant_draft:"Owner-approved assistant draft",automatic:"Automatic send",reviewed:"Owner-reviewed message"}[m.authoring]}</span>}
                  <span>{dateText(m.createdAt)}</span>
                </div>
                <p>{m.text}</p>
              </article>
            ))
          ) : (
            <Empty
              title="No message content available."
              description="Refresh to retrieve the authorized messages for this exchange."
            />
          )}
          {c.connectionId && !!c.messages?.length && c.state !== "expired" && c.state !== "cancelled" && (
            <>
              {c.direction === "incoming" && ["queued", "event_delivered", "awaiting_response", "awaiting_approval", "failed"].includes(c.state) && (
                <div className="mt-5">
                  <WriteOwnerReply key={c.id} conversation={c} onSent={() => { void detail.reload(); }} />
                </div>
              )}
              <SaveConversationMemory conversationId={c.id} />
              <FollowUps key={c.id + ":" + detailRefresh} conversation={c} />
            </>
          )}
          {c.connectionId && !!c.messages?.length && [
            "queued", "event_delivered", "awaiting_response", "awaiting_approval", "failed", "responded",
          ].includes(c.state) && (
            <ExchangeAttachments key={`${c.id}:${detailRefresh}`} conversation={c} />
          )}
          {c.connectionId && c.state === "responded" && c.messages?.some(message => message.kind === "response") ? (
            <ExchangePlan key={`${c.id}:${detailRefresh}`} conversation={c} />
          ) : null}
          <div className="notice mt-6">
            <p>
              A reply may come from the other account owner or their assistant. Sharing rules apply to assistant replies.
            </p>
            {c.state === "awaiting_approval" && (
              <Link className="text-link inline-block mt-3" href="/approvals/">
                Review proposed response
              </Link>
            )}
            {detail.data?.localReply && (
              <a className="text-link block mt-3" href={`/local-reply?exchange=${encodeURIComponent(c.id)}`}>
                {detail.data.localReply === "manage"
                  ? "Manage local Vault draft"
                  : "Reply from a Vault on this computer"}
              </a>
            )}
          </div>
          {[
            "queued",
            "event_delivered",
            "awaiting_response",
            "awaiting_approval",
          ].includes(c.state) && (
            <Button
              className="mt-6"
              variant="outline"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                try {
                  await api(`/conversations/${c.id}/cancel`, {});
                  toast.success("Exchange cancelled.");
                  void detail.reload();
                } catch (e) {
                  toast.error(errorText(e));
                } finally {
                  setBusy(false);
                }
              }}
            >
              Cancel exchange
            </Button>
          )}
          <p className="mt-6 text-xs text-muted-foreground font-mono break-all">
            Conversation {c.id}
          </p>
        </>
      ) : (
        <Empty
          title={id ? "Loading your conversation…" : "Choose a conversation."}
          description={
            id
              ? "Checking your access and retrieving the exchange."
              : "Open a conversation from your account to inspect its messages."
          }
        />
      )}
    </AppShell>
  );
}
export function Approvals() {
  const pending = useResource<{ approvals: Approval[] }>("/approvals", 10_000);
  const [busy, setBusy] = useState<string | null>(null);
  return (
    <AppShell active="Approvals">
      <PageHeading
        title="The final word is yours."
        description="Review the exact wording before sending. Approval applies only to this reply."
        action={<Button variant="outline" disabled={pending.loading} onClick={() => void pending.reload()}>
          <RefreshCw aria-hidden="true" /> Refresh approvals
        </Button>}
      />
      {pending.error && <ErrorBox message={pending.error} />}
      {!pending.data && pending.loading && <p role="status">Checking for pending replies…</p>}
      <div className="space-y-5">
        {pending.data?.approvals.length ? (
          pending.data.approvals.map((a) => (
            <Card key={a.id}>
              <CardHeader>
                <div className="flex justify-between items-start gap-3">
                  <div>
                    <CardTitle>{a.peerHandle ? `Reply to @${a.peerHandle}` : "Proposed outgoing response"}</CardTitle>
                    <CardDescription className="mt-2 capitalize">
                      {a.topicLabel ?? (a.topic === "other" ? "General" : a.topic)} · Expires {dateText(a.expiresAt)}
                    </CardDescription>
                  </div>
                  <StatusBadge state="awaiting_approval" />
                </div>
              </CardHeader>
              <CardContent>
                <div className="prompt !font-sans !text-sm">
                  {a.proposedText}
                </div>
                {a.reviewReasons?.map(reason => <p key={reason} className="notice">{reason}</p>)}
                <Link
                  className="text-link !text-xs inline-block mt-4"
                  href={`/conversation/?id=${encodeURIComponent(a.conversationId)}`}
                >
                  Inspect the original exchange
                </Link>
                <div className="flex gap-3 mt-5">
                  {(["approve", "deny"] as const).map((decision) => (
                    <Button
                      key={decision}
                      variant={decision === "approve" ? "default" : "outline"}
                      disabled={busy === a.id}
                      onClick={async () => {
                        setBusy(a.id);
                        try {
                          await api(`/approvals/${a.id}`, { decision });
                          toast.success(
                            decision === "approve"
                              ? "This exact reply was approved."
                              : "Reply declined.",
                          );
                          void pending.reload();
                        } catch (e) {
                          toast.error(errorText(e));
                        } finally {
                          setBusy(null);
                        }
                      }}
                    >
                      {decision === "approve"
                        ? "Approve this exact reply"
                        : "Don’t share"}
                    </Button>
                  ))}
                </div>
              </CardContent>
            </Card>
          ))
        ) : pending.data && !pending.error ? (
          <Card>
            <Empty
              icon={ShieldCheck}
              title="Nothing waiting on your say-so."
              description="Drafts saved by your assistant appear here automatically. You choose which replies to share."
            />
          </Card>
        ) : null}
      </div>
      <p className="text-xs text-muted-foreground leading-relaxed mt-6">
        Approving does not expand future permissions. Declining keeps this
        proposed reply from being sent. Previously delivered information cannot
        necessarily be removed from another account.
      </p>
    </AppShell>
  );
}
