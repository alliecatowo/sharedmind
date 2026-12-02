"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useSyncExternalStore, useRef } from "react";
import { Plus, ShieldCheck, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  CardDescription,
} from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { ExchangeAttachments } from "@/components/exchange-attachments";
import { ExchangePlan } from "@/components/exchange-plan";
import { RequestRecovery } from "@/components/request-recovery";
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
  type Connection,
  type Approval,
} from "@/lib/api";
export function Conversations() {
  const router = useRouter();
  const threads = useResource<{ conversations: Conversation[] }>(
    "/conversations",
  );
  const connections = useResource<{ connections: Connection[] }>(
    "/connections",
  );
  const [filter, setFilter] = useState("all");
  const [open, setOpen] = useState(false);
  const [agentId, setAgentId] = useState("");
  const [topic, setTopic] = useState("food");
  const [question, setQuestion] = useState("");
  const requestKey = useRef<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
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
        description="Follow each exchange from saved request to your assistant’s response."
        action={
          <Dialog open={open} onOpenChange={setOpen}>
            <DialogTrigger asChild>
              <Button>
                <Plus />
                New request
              </Button>
            </DialogTrigger>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>Ask a connected assistant</DialogTitle>
                <DialogDescription>
                  This sends one request through the same bridge your GPT uses.
                  It doesn’t start a standalone chatbot.
                </DialogDescription>
              </DialogHeader>
              <form
                className="form-stack"
                onSubmit={async (e) => {
                  e.preventDefault();
                  setBusy(true);
                  setError(null);
                  try {
                    const r = await api<{
                      receipt: { conversationId: string };
                    }>("/conversations", {
                      agentId,
                      topic,
                      question,
                      idempotencyKey: (requestKey.current ??=
                        crypto.randomUUID()),
                    });
                    router.push(
                      `/conversation/?id=${encodeURIComponent(r.receipt.conversationId)}`,
                    );
                  } catch (e) {
                    setError(errorText(e));
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                <div className="field">
                  <Label htmlFor="recipient">Connection</Label>
                  <Select
                    value={agentId}
                    onValueChange={(value) => {
                      requestKey.current = null;
                      setAgentId(value);
                    }}
                  >
                    <SelectTrigger id="recipient">
                      <SelectValue placeholder="Choose someone" />
                    </SelectTrigger>
                    <SelectContent>
                      {connections.data?.connections
                        .filter((c) => c.state === "active" && !c.revokedAt)
                        .map((c) => (
                          <SelectItem key={c.id} value={c.agentId}>
                            {c.displayName} · @{c.handle}
                          </SelectItem>
                        ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="field">
                  <Label htmlFor="topic">Topic</Label>
                  <Select
                    value={topic}
                    onValueChange={(value) => {
                      requestKey.current = null;
                      setTopic(value);
                    }}
                  >
                    <SelectTrigger id="topic">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="food">Food preferences</SelectItem>
                      <SelectItem value="hobbies">Hobbies</SelectItem>
                      <SelectItem value="entertainment">
                        Entertainment
                      </SelectItem>
                      <SelectItem value="other">
                        Other · approval required
                      </SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="field">
                  <Label htmlFor="question">Your question</Label>
                  <Textarea
                    id="question"
                    value={question}
                    onChange={(e) => {
                      requestKey.current = null;
                      setQuestion(e.target.value);
                    }}
                    maxLength={1200}
                    required
                    placeholder="What kind of restaurant would they enjoy this weekend?"
                    className="min-h-28"
                  />
                  <small>
                    Keep it specific and low risk. Their sharing permissions
                    apply.
                  </small>
                </div>
                {error && <ErrorBox message={error} />}
                <Button
                  type="submit"
                  disabled={busy || !agentId || !question.trim()}
                >
                  {busy ? "Saving request…" : "Send request"}
                </Button>
              </form>
            </DialogContent>
          </Dialog>
        }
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
                      · {t.topic}
                    </span>
                  </h3>
                  <p>
                    {t.direction === "incoming"
                      ? "Incoming request"
                      : t.direction === "setup"
                        ? "Connection test"
                        : "Outgoing request"}{" "}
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
                  ? "There’s room for a good question."
                  : "No exchanges here yet."
              }
              description="Connect someone and ask your GPT a question, or send a request here."
              action={
                <Button variant="outline" onClick={() => setOpen(true)}>
                  Start an exchange
                </Button>
              }
            />
          )}
        </CardContent>
      </Card>
      <p className="text-xs text-muted-foreground leading-relaxed mt-5">
        Delivery receipt, assistant execution, and human approval are distinct
        steps. Conversations expire and support one request and one response.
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
  const detail = useResource<{ conversation: Conversation; localReply?: "start" | "manage" | null }>(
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
          <div className="flex flex-wrap items-center gap-3 mb-5">
            <StatusBadge state={c.state} />
            <span className="text-xs text-muted-foreground capitalize">
              {c.topic} · Expires {dateText(c.expiresAt)}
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
                    {m.kind}
                  </strong>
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
              Event delivery confirms receipt. A submitted response confirms
              that an assistant completed the exchange.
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
                      {a.topic} · Expires {dateText(a.expiresAt)}
                    </CardDescription>
                  </div>
                  <StatusBadge state="awaiting_approval" />
                </div>
              </CardHeader>
              <CardContent>
                <div className="prompt !font-sans !text-sm">
                  {a.proposedText}
                </div>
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
