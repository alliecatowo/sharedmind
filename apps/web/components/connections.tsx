"use client";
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
  CardTitle,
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
      <PageHeading
        title="Your people, connected."
        description="Every connection is mutual. Each of you decides what your own assistant may share."
        action={
          <Button
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              setError(null);
              try {
                setCreated(
                  (await api<{ invitation: Invitation }>("/invitations", {}))
                    .invitation,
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
      {error && <ErrorBox message={error} />}
      <div className="two-col">
        <div>
          <Card>
            <CardHeader>
              <CardTitle>Accepted connections</CardTitle>
              <CardDescription>
                A shared channel. Independent permissions.
              </CardDescription>
            </CardHeader>
            <CardContent>
              {list.error ? (
                <ErrorBox message={list.error} />
              ) : list.data?.connections.length ? (
                list.data.connections.map((c) => (
                  <div className="list-row flex-wrap" key={c.id}>
                    <div className="flex min-w-0 gap-3 items-center">
                      <div className="avatar">
                        {c.displayName.slice(0, 1).toUpperCase()}
                      </div>
                      <div className="min-w-0 break-words">
                        <h3>{c.displayName}</h3>
                        <p>@{c.handle}</p>
                      </div>
                    </div>
                    <div className="flex flex-wrap gap-2 items-center">
                      <StatusBadge state={c.state} />
                      {!c.revokedAt && c.state !== "revoked" && (
                        <>
                          <Button variant="outline" size="sm" onClick={() => setEditing(c)}>
                            Permissions
                          </Button>
                          {c.state === "active" && <ConnectionDisclosures peer={c} />}
                        </>
                      )}
                    </div>
                  </div>
                ))
              ) : (
                <Empty
                  icon={Users}
                  title="Good connections start with an invitation."
                  description="Invite someone you know. Once they accept, your assistants can exchange questions."
                />
              )}
            </CardContent>
          </Card>
          <Card className="mt-6">
            <CardHeader>
              <CardTitle>Invitations you’ve created</CardTitle>
            </CardHeader>
            <CardContent>
              {invitations.error ? (
                <ErrorBox message={invitations.error} />
              ) : invitations.data?.invitations.length ? (
                invitations.data.invitations.map((i) => (
                  <div key={i.id} className="list-row">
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
            </CardContent>
          </Card>
        </div>
        <div className="space-y-6">
          {created && (
            <Card>
              <CardHeader>
                <CardTitle>Your invitation is ready.</CardTitle>
                <CardDescription>
                  Share this link privately. It expires{" "}
                  {dateText(created.expiresAt)}.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="prompt break-all">{link}</div>
                <CopyButton text={link} label="Copy invitation link" />
                <p className="text-xs text-muted-foreground leading-relaxed">
                  The recipient needs their own SharedMind account. Only share
                  with the person you want to connect.
                </p>
              </CardContent>
            </Card>
          )}
          <Card>
            <CardHeader>
              <CardTitle>Have an invitation?</CardTitle>
              <CardDescription>
                Paste the code or invitation link you received.
              </CardDescription>
            </CardHeader>
            <CardContent>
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
            </CardContent>
          </Card>
          <div className="notice flex gap-3">
            <ShieldCheck size={18} className="shrink-0 mt-1" />
            <span>
              New connections require review for ordinary preferences; other
              topics are denied by default. You can adjust ordinary topics after
              connecting.
            </span>
          </div>
        </div>
      </div>
      <Dialog
        open={Boolean(editing)}
        onOpenChange={(o) => !o && setEditing(null)}
      >
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Sharing with {editing?.displayName}</DialogTitle>
            <DialogDescription>
              These rules control your assistant’s outgoing disclosures to this
              person.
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
  return (
    <div className="space-y-5">
      <div>
        {Object.entries({
          food: "Food preferences",
          hobbies: "Hobbies & interests",
          entertainment: "Entertainment",
          other: "Other personal topics",
        }).map(([key, label]) => (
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
        ))}
      </div>
      <p className="text-xs leading-relaxed text-muted-foreground">
        Automatic replies are limited to structured, low-risk preferences.
        Free-form responses still require review. Credentials, sensitive medical
        or financial information, and private third-party details remain
        restricted.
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
              Accepting this invitation lets two assistants communicate. It
              doesn’t grant access to your private memory.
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
