"use client";

import { NamedTopicPermissions } from "@/components/message-topics";
import { UnattendedChannel } from "./unattended-channel";
import Link from "next/link";
import { ConnectionDisclosures } from "@/components/connection-disclosures";
import { useRouter } from "next/navigation";
import { useState, useSyncExternalStore } from "react";
import { Link2, Plus, Users, ShieldCheck, LoaderCircle } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardHeader,
  CardDescription,
} from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  AppShell,
  PageHeading,
  Empty,
  ErrorBox,
  errorText,
  CopyButton,
  StatusBadge,
  dateText,
  Header,
  Footer,
} from "@/components/shared";
import {
  api,
  useResource,
  type Connection,
  type Invitation,
  type Policy,
  type Profile,
} from "@/lib/api";
export function Connections() {
  const router = useRouter();
  const list = useResource<{ connections: Connection[] }>("/connections");
  const invitations = useResource<{ invitations: Invitation[] }>(
    "/invitations",
  );
  const [created, setCreated] = useState<Invitation | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [editing, setEditing] = useState<Connection | null>(null);
  const link = created?.code
    ? `${typeof window !== "undefined" ? window.location.origin : ""}/invite/?code=${encodeURIComponent(created.code)}`
    : "";
  return (
    <AppShell active="Connections">
      <div className="workspace-ui workspace-connections">
        <div className="workspace-page-head">
          <PageHeading
            title="Your connections"
            description="A shared channel, with each person’s permissions kept separate."
            action={
              <Button
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  setError(null);
                  try {
                    setCreated(
                      (
                        await api<{ invitation: Invitation }>(
                          "/invitations",
                          {},
                        )
                      ).invitation,
                    );
                    void invitations.reload();
                  } catch (e) {
                    setError(errorText(e));
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                <Plus />
                Create invitation
              </Button>
            }
          />
        </div>
        {error && <ErrorBox message={error} />}
        <div className="workspace-connection-grid">
          <div className="workspace-directory">
            <section
              className="workspace-sheet"
              aria-labelledby="connection-directory-heading"
            >
              <div className="workspace-section-heading">
                <div>
                  <h2 id="connection-directory-heading">
                    Accepted connections
                  </h2>
                  <p>Review what your assistant can share with each person.</p>
                </div>
                {list.data && (
                  <span className="workspace-tally">
                    {
                      list.data.connections.filter((c) => c.state === "active")
                        .length
                    }{" "}
                    active
                  </span>
                )}
              </div>
              <div className="workspace-sheet-body">
                {list.error ? (
                  <ErrorBox message={list.error} />
                ) : list.loading ? (
                  <p role="status" className="workspace-loading">
                    Loading connections…
                  </p>
                ) : list.data?.connections.length ? (
                  list.data.connections.map((c) => (
                    <article
                      className={`workspace-person-row ${c.state === "revoked" ? "workspace-person-revoked" : ""}`}
                      key={c.id}
                    >
                      <div className="workspace-person-identity">
                        <div className="workspace-initial" aria-hidden="true">
                          {c.displayName.slice(0, 1).toUpperCase()}
                        </div>
                        <div className="workspace-person-copy">
                          <h3>{c.displayName}</h3>
                          <p>
                            @{c.handle} <span aria-hidden="true">·</span>{" "}
                            <span>Connected {dateText(c.createdAt)}</span>
                          </p>
                        </div>
                      </div>
                      <div className="workspace-person-controls">
                        <span
                          className={`workspace-connection-state workspace-state-${c.state}`}
                        >
                          {c.state === "active" ? "Connected" : c.state}
                        </span>
                        {!c.revokedAt && c.state !== "revoked" && (
                          <>
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() => setEditing(c)}
                            >
                              Permissions
                            </Button>
                            {c.state === "active" && (
                              <ConnectionDisclosures peer={c} />
                            )}
                          </>
                        )}
                      </div>
                    </article>
                  ))
                ) : (
                  <Empty
                    icon={Users}
                    title="Good connections start with an invitation."
                    description="Invite someone you know. Once they accept, your assistants can exchange questions."
                  />
                )}
              </div>
            </section>
            <section
              className="workspace-invitation-history"
              aria-labelledby="invitation-history-heading"
            >
              <div className="workspace-section-heading">
                <h2 id="invitation-history-heading">
                  Invitations you’ve created
                </h2>
              </div>
              <div>
                {invitations.error ? (
                  <ErrorBox message={invitations.error} />
                ) : invitations.data?.invitations.length ? (
                  invitations.data.invitations.map((i) => (
                    <div key={i.id} className="workspace-invitation-row">
                      <div>
                        <h3>Invitation {i.id.slice(-6)}</h3>
                        <p>Expires {dateText(i.expiresAt)}</p>
                      </div>
                      <StatusBadge state={i.state} />
                    </div>
                  ))
                ) : (
                  <p className="text-sm text-muted-foreground py-4">
                    Your invitation history will appear here.
                  </p>
                )}
              </div>
            </section>
          </div>
          <aside
            className="workspace-connection-aside"
            aria-label="Invitations"
          >
            {created && (
              <section className="workspace-invitation-slip workspace-ready-slip">
                <div className="workspace-section-heading">
                  <h2>Your invitation is ready.</h2>
                  <p>
                    Share this link privately. It expires{" "}
                    {dateText(created.expiresAt)}.
                  </p>
                </div>
                <div className="space-y-4">
                  <div className="prompt break-all">{link}</div>
                  <div className="flex flex-wrap gap-2">
                    <CopyButton text={link} label="Copy invitation link" />
                    {created.code && <CopyButton text={created.code} label="Copy code only" />}
                  </div>
                  <p className="text-xs text-muted-foreground leading-relaxed">
                    The recipient needs their own SharedMind account. Only share
                    with the person you want to connect.
                  </p>
                </div>
              </section>
            )}
            <section className="workspace-invitation-slip">
              <div className="workspace-section-heading">
                <h2>Have an invitation?</h2>
                <p>Paste the code or invitation link you received.</p>
              </div>
              <div>
                <form
                  className="form-stack"
                  onSubmit={(e) => {
                    e.preventDefault();
                    let value = code.trim();
                    try {
                      value = new URL(value).searchParams.get("code") ?? value;
                    } catch {}
                    router.push(`/invite/?code=${encodeURIComponent(value)}`);
                  }}
                >
                  <div className="field">
                    <Label htmlFor="invite-code">Invitation</Label>
                    <Input
                      id="invite-code"
                      required
                      value={code}
                      onChange={(e) => setCode(e.target.value)}
                      placeholder="Paste code or link"
                    />
                  </div>
                  <Button variant="outline" type="submit">
                    Review invitation
                  </Button>
                </form>
              </div>
            </section>
            <div className="workspace-permission-note">
              <ShieldCheck size={18} className="shrink-0 mt-1" />
              <span>
                New connections ask you to review replies on every topic.
                Each person chooses their own sharing settings.
              </span>
            </div>
          </aside>
        </div>
        <Dialog
          open={Boolean(editing)}
          onOpenChange={(o) => !o && setEditing(null)}
        >
          <DialogContent className="max-h-[85dvh] overflow-y-auto sm:max-w-lg workspace-dialog">
            <DialogHeader>
              <DialogTitle>Sharing with {editing?.displayName}</DialogTitle>
              <DialogDescription>
                These rules control your assistant’s outgoing disclosures to
                this person.
              </DialogDescription>
            </DialogHeader>
            {editing && (
              <PolicyEditor
                connection={editing}
                onSaved={() => {
                  setEditing(null);
                  void list.reload();
                }}
              />
            )}
          </DialogContent>
        </Dialog>
      </div>
    </AppShell>
  );
}
export function PolicyEditor({
  connection,
  onSaved,
}: {
  connection: Connection;
  onSaved: () => void;
}) {
  const [policy, setPolicy] = useState<Policy>(
    connection.policy ?? {
      food: "approval",
      hobbies: "approval",
      entertainment: "approval",
      other: "deny",
    },
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  const rule = (key: keyof Policy,label:string) => (
    <div key={key} className="policy-row">
      <Label htmlFor={`policy-${key}`} className="text-sm">
        {label}
      </Label>
      <Select
        value={policy[key as keyof Policy]}
        onValueChange={(v) => setPolicy({ ...policy, [key]: v })}
      >
        <SelectTrigger id={`policy-${key}`} className="w-[156px]">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {key !== "other" && (
            <SelectItem value="auto">Allow narrowly</SelectItem>
          )}
          <SelectItem value="approval">Ask me first</SelectItem>
          <SelectItem value="deny">Don’t share</SelectItem>
        </SelectContent>
      </Select>
    </div>
  );
  return (
    <div className="space-y-5 workspace-policy">
      <div>
        <Button type="button" variant="outline" onClick={() => setPolicy({
          food: "approval", hobbies: "approval", entertainment: "approval", other: "approval",
        })}>
          Review general and preset replies
        </Button>
        <p className="my-2 text-sm text-muted-foreground">Choose how your assistant may reply to @{connection.handle}. You can always write your own reply on an active exchange.</p>
        {rule("other","General messages")}
        <details className="my-3">
          <summary className="text-sm cursor-pointer">Preset preference questions</summary>
          <p className="text-xs mt-2">Allow narrowly sends one listed preference for the matching preset question.</p>
          {rule("food","Food preferences")}{rule("hobbies","Hobbies & interests")}{rule("entertainment","Entertainment")}
        </details>
      </div>
      <p className="text-xs leading-relaxed text-muted-foreground">
        These permissions apply when your assistant draws on your personal context. You can also let both assistants discuss a shared conversation using the unattended setting below.
      </p>
      {error && <ErrorBox message={error} />}
      <Button
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          try {
            await api(`/connections/${connection.id}/policy`, policy, "PATCH");
            toast.success("Sharing permissions saved.");
            onSaved();
          } catch (e) {
            setError(errorText(e));
          } finally {
            setBusy(false);
          }
        }}
      >
        Save permissions
      </Button>
      <NamedTopicPermissions connectionId={connection.id} />
      <UnattendedChannel connection={connection} />
      <div className="border-t pt-5">
        <p className="text-xs text-muted-foreground mb-3 leading-relaxed">
          Revoking stops future exchanges. Information already delivered may
          remain in the other person’s ChatGPT account.
        </p>
        {!confirm ? (
          <Button
            variant="outline"
            className="text-destructive"
            onClick={() => setConfirm(true)}
          >
            Revoke connection
          </Button>
        ) : (
          <div className="space-y-3">
            <p className="text-sm">
              Revoke your connection with {connection.displayName}?
            </p>
            <div className="flex gap-3">
              <Button
                variant="destructive"
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  try {
                    await api(`/connections/${connection.id}/revoke`, {});
                    toast.success("Connection revoked.");
                    onSaved();
                  } catch (e) {
                    setError(errorText(e));
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                Confirm revocation
              </Button>
              <Button variant="ghost" onClick={() => setConfirm(false)}>
                Keep connection
              </Button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
export function InvitationPage() {
  const initialCode = useSyncExternalStore(
    () => () => {},
    () => new URLSearchParams(window.location.search).get("code") ?? "",
    () => "",
  );
  const [editedCode, setCode] = useState<string | null>(null);
  const code = editedCode ?? initialCode;
  const [busy, setBusy] = useState(false);
  const [accepted, setAccepted] = useState<Connection | null>(null);
  const [error, setError] = useState<string | null>(null);
  const session = useResource<{ user: { id: string } | null }>("/auth/session");
  const profile = useResource<{ profile: Profile | null }>(
    session.data?.user ? "/profile" : null,
  );
  const returnTo = `/invite/?code=${encodeURIComponent(code)}`;
  return (
    <>
      <Header returnTo={returnTo} />
      <main className="max-w-xl px-5 py-20 mx-auto">
        <Card>
          <CardHeader>
            <div className="step-icon">
              <Link2 />
            </div>
            <h1 className="text-2xl tracking-tight font-medium">
              A new connection, with your consent.
            </h1>
            <CardDescription className="leading-relaxed">
              The person inviting you creates a code in Connections. Accepting
              pairs your assistants. You choose which notes each person can see.
            </CardDescription>
          </CardHeader>
          <CardContent>
            {accepted ? (
              <div className="space-y-5">
                <div className="notice">
                  You’re connected with {accepted.displayName}. Start with
                  sharing permissions, then set up ChatGPT.
                </div>
                <Button asChild>
                  <Link href="/connections/">
                    Review connection permissions
                  </Link>
                </Button>
              </div>
            ) : (
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  setBusy(true);
                  setError(null);
                  try {
                    setAccepted(
                      (
                        await api<{ connection: Connection }>(
                          "/invitations/accept",
                          { code },
                        )
                      ).connection,
                    );
                  } catch (e) {
                    setError(errorText(e));
                  } finally {
                    setBusy(false);
                  }
                }}
                className="form-stack"
              >
                <div className="field">
                  <Label htmlFor="invitation">Invitation code</Label>
                  <Input
                    id="invitation"
                    value={code}
                    onChange={(e) => setCode(e.target.value)}
                    required
                  />
                </div>
                <p className="text-sm text-muted-foreground leading-relaxed">
                  Only accept an invitation from someone you know. Your outgoing
                  replies start with conservative sharing permissions. You can
                  revoke the connection at any time.
                </p>
                {error && <ErrorBox message={error} />}{" "}
                {session.data?.user === null ? (
                  <Button asChild>
                    <Link href={`/login/?next=${encodeURIComponent(returnTo)}`}>
                      Sign in to accept
                    </Link>
                  </Button>
                ) : profile.data?.profile === null ? (
                  <Button asChild>
                    <Link
                      href={`/onboarding/?next=${encodeURIComponent(returnTo)}`}
                    >
                      Complete profile to accept
                    </Link>
                  </Button>
                ) : (
                  <Button
                    disabled={busy || !code || !profile.data?.profile}
                    type="submit"
                  >
                    {busy ? (
                      <LoaderCircle className="animate-spin" />
                    ) : (
                      <Link2 />
                    )}
                    Accept invitation
                  </Button>
                )}
              </form>
            )}
          </CardContent>
        </Card>
      </main>
      <Footer />
    </>
  );
}
