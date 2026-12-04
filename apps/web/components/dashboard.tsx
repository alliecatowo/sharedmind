"use client";
import Link from "next/link";
import { ArrowUpRight, FolderOpen, Mail, Pin } from "lucide-react";
import { AppShell, dateText, ErrorBox, PageHeading, StatusBadge } from "@/components/shared";
import { WriteMessageDialog } from "@/components/compose-message";
import { Button } from "@/components/ui/button";
import { useResource, type AgentStatus, type Approval, type Conversation, type Profile } from "@/lib/api";

export function Dashboard() {
  const status = useResource<{ status: AgentStatus }>("/status");
  const profile = useResource<{ profile: Profile | null }>("/profile");
  const conversations = useResource<{ conversations: Conversation[] }>("/conversations");
  const approvals = useResource<{ approvals: Approval[] }>("/approvals");
  const board = useResource<{ memories: { id: string; title: string }[] }>("/memory-board");
  const recent = conversations.data?.conversations ?? [];
  const pending = approvals.data?.approvals ?? [];
  const pins = board.data?.memories ?? [];
  const assistant = status.data?.status;
  const name = profile.data?.profile?.displayName;
  return (
    <AppShell active="Overview">
      <div className="workspace-ui home-workspace">
        <div className="workspace-page-head">
          <PageHeading title={name ? `Welcome, ${name}.` : "Your workspace"}
            description="Pick up a project, revisit a conversation, or find a note you’ve pinned." action={<WriteMessageDialog />} />
        </div>
        {approvals.error && <ErrorBox message={approvals.error} />}
        {pending.length > 0 && <Link className="workspace-review-link" href="/approvals/">
          <Mail size={19} aria-hidden="true" />
          <span>{pending.length} {pending.length === 1 ? "draft is" : "drafts are"} ready for your review</span>
          <ArrowUpRight size={16} aria-hidden="true" />
        </Link>}
        <Link href="/projects/" className="dashboard-project-link">
          <FolderOpen aria-hidden="true" size={23} />
          <div><h2>Projects</h2><p>Open a shared brief, record a decision, or pick up the next task.</p></div>
          <ArrowUpRight aria-hidden="true" size={18} />
        </Link>
        <div className="workspace-columns">
          <section className="workspace-sheet">
            <div className="workspace-section-heading"><h2>Recent conversations</h2><Link className="text-link" href="/conversations/">Inbox</Link></div>
            <div className="workspace-sheet-body">
              {conversations.error && <ErrorBox message={conversations.error} />}
              {conversations.loading && !conversations.data && <p>Loading conversations…</p>}
              {recent.slice(0, 6).map(thread => (
                <Link key={thread.id} className="list-row" href={`/conversation/?id=${encodeURIComponent(thread.id)}`}>
                  <div><h3>{thread.peer?.displayName ?? "Setup test"}</h3><p>{thread.topicLabel ?? (thread.topic === "other" ? "General" : thread.topic)} · {dateText(thread.updatedAt ?? thread.createdAt)}</p></div>
                  <StatusBadge state={thread.state} />
                </Link>
              ))}
              {conversations.data && !recent.length && <div className="home-empty"><h3>Start a conversation</h3>
                <p>Invite someone, then send a message from here or from your connected chat.</p><Link className="text-link" href="/connections/">Invite a connection</Link></div>}
            </div>
          </section>
          <section className="workspace-sheet">
            <div className="workspace-section-heading"><h2>On your board</h2><Link className="text-link" href="/board/">Open board</Link></div>
            <div className="workspace-sheet-body">
              {board.error && <ErrorBox message={board.error} />}
              {board.loading && !board.data && <p>Loading pins…</p>}
              {pins.slice(0, 5).map(pin => <Link className="home-pin" key={pin.id} href={`/board/?note=${encodeURIComponent(pin.id)}`}>
                <Pin size={15} aria-hidden="true" /><span>{pin.title}</span></Link>)}
              {board.data && !pins.length && <div className="home-empty"><h3>Keep something close</h3>
                <p>Pin a memory you come back to. Each note keeps the readers you picked.</p></div>}
              <Link className="text-link" href="/memories/">Browse your memory banks</Link>
            </div>
          </section>
        </div>
        {status.error && <ErrorBox message={status.error} />}
        {assistant && <div className="home-integration"><div><h2>ChatGPT</h2><p>{assistant.agentReady ? "Ready for incoming messages and replies" : assistant.oauthAuthorized ? "Connected · Receiving setup incomplete" : "Not connected"}</p></div>
          <Button asChild variant="outline" size="sm"><Link href="/setup/">{assistant.agentReady ? "Manage setup" : "Set up ChatGPT"}</Link></Button>
        </div>}
      </div>
    </AppShell>
  );
}
