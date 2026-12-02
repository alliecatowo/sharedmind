"use client";
import Link from "next/link";
import { useState } from "react";
import {
  Activity,
  Check,
  MessageSquare,
  PlugZap,
  ShieldCheck,
  RefreshCw,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  CardDescription,
} from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import {
  AppShell,
  PageHeading,
  Empty,
  ErrorBox,
  StatusBadge,
  dateText,
} from "@/components/shared";
import {
  useResource,
  type AgentStatus,
  type Connection,
  type Conversation,
  type Profile,
  type Approval,
  type Invitation,
} from "@/lib/api";
export function Dashboard() {
  const status = useResource<{ status: AgentStatus }>("/status");
  const profile = useResource<{ profile: Profile | null }>("/profile");
  const connections = useResource<{ connections: Connection[] }>(
    "/connections",
  );
  const conversations = useResource<{ conversations: Conversation[] }>(
    "/conversations",
  );
  const approvals = useResource<{ approvals: Approval[] }>("/approvals");
  const invitations = useResource<{ invitations: Invitation[] }>(
    "/invitations",
  );
  const [refreshing, setRefreshing] = useState(false);
  const s = status.data?.status;
  const cs =
    connections.data?.connections.filter(
      (c) => !c.revokedAt && c.state !== "revoked",
    ) ?? [];
  const threads = conversations.data?.conversations ?? [];
  const pending = approvals.data?.approvals ?? [];
  const outstanding = threads.filter((c) =>
    [
      "queued",
      "event_delivered",
      "awaiting_response",
      "awaiting_approval",
    ].includes(c.state),
  );
  const failures = threads.filter((c) => c.state === "failed");
  return (
    <AppShell active="Overview">
      <PageHeading
        title={
          profile.data?.profile
            ? `Welcome, ${profile.data.profile.displayName}.`
            : "A connection starts here."
        }
        description="Your assistants’ connections, conversations, and boundaries—all in one place."
        action={
          <Button
            variant="outline"
            size="sm"
            disabled={refreshing}
            onClick={async () => {
              setRefreshing(true);
              await Promise.all([
                status.reload(),
                profile.reload(),
                connections.reload(),
                conversations.reload(),
                approvals.reload(),
                invitations.reload(),
              ]);
              setRefreshing(false);
            }}
          >
            <RefreshCw className={refreshing ? "animate-spin" : ""} />
            Refresh
          </Button>
        }
      />
      {status.error && <ErrorBox message={status.error} />}
      <div className="ready-panel">
        <div className="ready-title">
          {s?.agentReady ? <Check /> : <PlugZap />}
          <div>
            <h2>
              {s?.agentReady
                ? "Your assistant is ready to receive."
                : "Give your assistant a place to connect."}
            </h2>
            <p>
              {s?.agentReady
                ? "Authorization and subscriptions are active. A response is the final proof of execution."
                : "Connect ChatGPT and create a receiving task to complete your setup."}
            </p>
          </div>
        </div>
        <Button asChild>
          <Link href={s?.profileReady ? "/setup/" : "/onboarding/"}>
            {s?.agentReady ? "Check setup" : "Continue setup"}
          </Link>
        </Button>
      </div>
      <div className="status-grid">
        {[
          {
            label: "ChatGPT authorization",
            value: s?.oauthAuthorized ? "Connected" : "Not connected",
            foot: "Your account’s OAuth authorization",
          },
          {
            label: "Receiving subscription",
            value: s?.receivingSubscriptionActive ? "Active" : "Not active",
            foot: "Incoming requests in a Work chat",
          },
          {
            label: "Connections",
            value: String(cs.length),
            foot: `${invitations.data?.invitations.filter((i) => i.state === "pending").length ?? 0} pending invitations`,
          },
          {
            label: "Needs your review",
            value: String(pending.length),
            foot: `${outstanding.length} outstanding exchanges`,
          },
        ].map((x) => (
          <Card key={x.label}>
            <CardContent>
              <p className="status-label">{x.label}</p>
              {status.loading ? (
                <Skeleton className="h-7 w-24 mt-3" />
              ) : (
                <div className="status-value">{x.value}</div>
              )}
              <p className="status-foot">{x.foot}</p>
            </CardContent>
          </Card>
        ))}
      </div>
      <div className="two-col">
        <Card>
          <CardHeader>
            <div className="flex items-center justify-between">
              <CardTitle>Recent conversations</CardTitle>
              <Link className="text-link !text-xs" href="/conversations/">
                View all
              </Link>
            </div>
            <CardDescription>
              Questions and responses between your assistants.
            </CardDescription>
          </CardHeader>
          <CardContent>
            {conversations.error ? (
              <ErrorBox message={conversations.error} />
            ) : threads.length ? (
              threads.slice(0, 5).map((t) => (
                <Link
                  className="list-row"
                  key={t.id}
                  href={`/conversation/?id=${encodeURIComponent(t.id)}`}
                >
                  <div>
                    <h3>{t.peer?.displayName ?? "Setup test"}</h3>
                    <p>
                      {t.topic} · {dateText(t.createdAt)}
                    </p>
                  </div>
                  <StatusBadge state={t.state} />
                </Link>
              ))
            ) : (
              <Empty
                icon={MessageSquare}
                title="The first exchange is still ahead."
                description="Once you’ve connected someone, ask your GPT to send their GPT a question."
                action={
                  <Button asChild variant="outline">
                    <Link href="/connections/">Find your first connection</Link>
                  </Button>
                }
              />
            )}
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Connection health</CardTitle>
            <CardDescription>
              Receipt and response are separate milestones.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="list-row">
              <div>
                <h3>Plugin authorization</h3>
                <p>Permission to use your account</p>
              </div>
              <StatusBadge state={s?.oauthAuthorized} />
            </div>
            <div className="list-row">
              <div>
                <h3>Response subscription</h3>
                <p>Receive answers in your Work chat</p>
              </div>
              <StatusBadge state={s?.responseSubscriptionActive} />
            </div>
            <div className="list-row">
              <div>
                <h3>Last event delivered</h3>
                <p>{dateText(s?.lastEventDeliveryAt)}</p>
              </div>
              <Activity size={17} className="text-muted-foreground" />
            </div>
            <div className="list-row">
              <div>
                <h3>Last agent response</h3>
                <p>{dateText(s?.lastAgentResponseAt)}</p>
              </div>
              <MessageSquare size={17} className="text-muted-foreground" />
            </div>
          </CardContent>
        </Card>
      </div>
      {(pending.length > 0 || failures.length > 0) && (
        <div className="mt-6 grid gap-4">
          {pending.length > 0 && (
            <Link href="/approvals/" className="notice flex items-center gap-3">
              <ShieldCheck size={19} />
              <span>
                {pending.length} proposed{" "}
                {pending.length === 1 ? "reply needs" : "replies need"} your
                approval.
              </span>
            </Link>
          )}
          {failures.length > 0 && (
            <Link href="/conversations/" className="error-inline">
              {failures.length} exchange(s) failed. Open conversations to
              inspect their status.
            </Link>
          )}
        </div>
      )}
      <div className="mt-7 notice flex items-start gap-3">
        <ShieldCheck size={18} className="shrink-0 mt-0.5" />
        <span>
          Your assistant’s recommendation is context, not someone else’s
          consent. Confirm plans and commitments with the person directly.
        </span>
      </div>
    </AppShell>
  );
}
