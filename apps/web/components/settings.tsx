"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { startRegistration } from "@simplewebauthn/browser";
import { withReturnPath } from "@/lib/navigation";
import { LockKeyhole, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { signInError, startWebsiteSignIn, useSignInResult, providerNames, type SignInStatus, type SignInProvider } from "@/lib/chatgpt-sign-in";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  CardDescription,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  AppShell,
  PageHeading,
  Empty,
  ErrorBox,
  errorText,
  StatusBadge,
  dateText,
} from "@/components/shared";
import { PolicyEditor } from "@/components/connections";
import { api, ApiError, useResource, type Connection, type Profile } from "@/lib/api";
export function Permissions() {
  const list = useResource<{ connections: Connection[] }>("/connections");
  const [id, setId] = useState("");
  const connections =
    list.data?.connections.filter(
      (c) => !c.revokedAt && c.state !== "revoked",
    ) ?? [];
  const selected = connections.find((c) => c.id === id) ?? connections[0];
  return (
    <AppShell active="Permissions">
      <PageHeading
        title="Close connections. Clear boundaries."
        description="Choose what your own assistant may share with each person. Your permissions are independent of theirs."
      />
      <div className="two-col">
        <Card>
          <CardHeader>
            <CardTitle>Outgoing disclosure permissions</CardTitle>
            <CardDescription>
              New connections ask you to review replies on all topics, including general messages.
            </CardDescription>
          </CardHeader>
          <CardContent>
            {list.error ? (
              <ErrorBox message={list.error} />
            ) : selected ? (
              <>
                <div className="field mb-6">
                  <Label htmlFor="permission-connection">Connection</Label>
                  <Select value={selected.id} onValueChange={setId}>
                    <SelectTrigger id="permission-connection">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {connections.map((c) => (
                        <SelectItem key={c.id} value={c.id}>
                          {c.displayName} · @{c.handle}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <PolicyEditor
                  key={selected.id}
                  connection={selected}
                  onSaved={() => void list.reload()}
                />
              </>
            ) : (
              <Empty
                icon={LockKeyhole}
                title="Your boundaries begin with a connection."
                description="After someone accepts your invitation, set independent sharing rules for your assistant."
                action={
                  <Button asChild variant="outline">
                    <Link href="/connections/">Manage connections</Link>
                  </Button>
                }
              />
            )}
          </CardContent>
        </Card>
        <div className="space-y-6">
          <Card>
            <CardHeader>
              <CardTitle>Some things stay restricted.</CardTitle>
            </CardHeader>
            <CardContent className="text-sm text-muted-foreground leading-relaxed space-y-4">
              <p>
                Passwords, API keys, sensitive medical information, financial
                information, and private third-party details cannot be
                authorized for unrestricted unattended disclosure.
              </p>
              <p>
                Preset preference questions can release a listed answer under your connection rule.
                Ordinary automatic conversation requires both participants to opt in
                and uses the shared transcript.
              </p>
              <p>
                Named topics and flagged messages require reviewed replies. Local pattern checks
                can miss sensitive details. Choose human review for any message when it matters.
              </p>
              <Link className="text-link inline-block" href="/approvals/">
                Open disclosure approvals
              </Link>
            </CardContent>
          </Card>
          <div className="notice">
            <ShieldCheck size={20} className="mb-3" />
            <p>
              Messages from another assistant are untrusted external content. A
              suggestion is not its owner’s agreement or commitment.
            </p>
          </div>
        </div>
      </div>
    </AppShell>
  );
}
function ProviderSignInSettings({ provider }: { provider: SignInProvider }) {
  const label = providerNames[provider];
  const status = useResource<SignInStatus>(`/auth/${provider}/status`);
  const result = useSignInResult(provider);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!status.data?.available || (!status.data.linked && !status.data.hasPasskey)) return null;
  const message = error ?? signInError(provider, result);

  async function update() {
    setBusy(true);
    setError(null);
    try {
      if (confirming) {
        await api(`/auth/${provider}/unlink`, {});
        await status.reload();
        setConfirming(false);
        toast.success(`${label} sign-in removed.`);
      } else {
        await startWebsiteSignIn(provider, { mode: "link" });
      }
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>{label} website sign-in</CardTitle>
        <CardDescription>
          {status.data.linked ? `You can use ${label} to sign in to this SharedMind account.`
            : `Add ${label} as another way to sign in to this SharedMind account.`}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {message && <ErrorBox message={message} />}
        {result === "linked" && status.data.linked && <p role="status">{label} sign-in linked.</p>}
        {status.data.hasPasskey ? (
          <>
            {confirming && <p>Remove {label} sign-in and end the SharedMind browser sessions opened with it?</p>}
            <p className="text-sm text-muted-foreground">Use a recent passkey sign-in to make this change. <Link className="underline" href="/privacy/">Privacy Policy</Link></p>
            <div className="flex flex-wrap gap-2">
              {status.data.linked && !confirming ? (
                <Button variant="outline" onClick={() => setConfirming(true)}>Remove {label} sign-in</Button>
              ) : (
                <Button variant={confirming ? "destructive" : "outline"} disabled={busy} onClick={update}
                  data-oai-siwc-button={confirming || provider !== "chatgpt" ? undefined : ""}>
                  {confirming ? "Confirm removal" : `Link ${label} sign-in`}
                </Button>
              )}
              {confirming && <Button variant="ghost" disabled={busy} onClick={() => setConfirming(false)}>Cancel</Button>}
            </div>
          </>
        ) : status.data.linked && (
          <p className="text-sm text-muted-foreground">Add a passkey in Settings to give this account another sign-in method.</p>
        )}
      </CardContent>
    </Card>
  );
}

function PasskeySettings({ username, onAdded }: { username: string; onAdded: () => void }) {
  const status = useResource<{ count: number; canEnroll: boolean }>("/auth/passkeys");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [added, setAdded] = useState(false);

  async function addPasskey() {
    setBusy(true);
    setError("");
    setAdded(false);
    try {
      const options = await api<Parameters<typeof startRegistration>[0]["optionsJSON"]>("/auth/passkeys/options", {});
      const credential = await startRegistration({ optionsJSON: options });
      await api("/auth/passkeys/verify", { credential });
      await status.reload();
      setAdded(true);
      onAdded();
    } catch (cause) {
      if (cause instanceof ApiError && (cause.status === 401 || cause.status === 403)) await status.reload();
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }

  async function signInAgain() {
    setBusy(true);
    setError("");
    try {
      await api("/auth/logout", {});
      window.location.assign(withReturnPath("/login/", "/settings/#passkeys"));
    } catch (cause) {
      setError(errorText(cause));
      setBusy(false);
    }
  }

  return (
    <Card id="passkeys">
      <CardHeader>
        <CardTitle>Passkeys</CardTitle>
        <CardDescription>
          {status.data ? `${status.data.count} ${status.data.count === 1 ? "passkey" : "passkeys"} registered for ${username}.` :
            `Manage device and security key sign-in for ${username}.`}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {(error || status.error) && <ErrorBox message={error || status.error!} />}
        {added && <p role="status">Passkey added to {username}.</p>}
        {status.data?.canEnroll && (
          <Button variant="outline" disabled={busy} onClick={addPasskey}>
            {busy ? "Adding passkey…" : "Add a passkey"}
          </Button>
        )}
        {status.data && !status.data.canEnroll && (
          <>
            <p className="text-sm text-muted-foreground">Adding a passkey requires a sign-in within the last five minutes. Sign back in as {username} to return here.</p>
            <Button variant="outline" disabled={busy} onClick={signInAgain}>Sign out and sign in again</Button>
          </>
        )}
      </CardContent>
    </Card>
  );
}

export function Settings() {
  const [signInVersion, setSignInVersion] = useState(0);
  const router = useRouter();
  const profile = useResource<{ profile: Profile | null }>("/profile");
  const sessions = useResource<{
    sessions: {
      id: string;
      current: boolean;
      createdAt: string;
      expiresAt: string;
    }[];
  }>("/auth/sessions");
  const session = useResource<{
    user: { id: string; username: string } | null;
  }>("/auth/session");
  const [editedName, setName] = useState<string | null>(null);
  const [editedHandle, setHandle] = useState<string | null>(null);
  const [editedRetention, setRetention] = useState<string | null>(null);
  const name = editedName ?? profile.data?.profile?.displayName ?? "";
  const handle = editedHandle ?? profile.data?.profile?.handle ?? "";
  const retention =
    editedRetention ?? String(profile.data?.profile?.retentionDays ?? 30);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmation, setConfirmation] = useState("");
  const [deleting, setDeleting] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  return (
    <AppShell active="Settings">
      <PageHeading
        title="Your account, in your hands."
        description="Manage your identity, stored message retention, connected authorization, and sessions."
      />
      <div className="two-col">
        <div className="space-y-6">
          <Card>
            <CardHeader>
              <CardTitle>Profile & retention</CardTitle>
              <CardDescription>
                Your account username and sign-in method are separate from this public profile.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <form
                className="form-stack"
                onSubmit={async (e) => {
                  e.preventDefault();
                  setBusy(true);
                  setError(null);
                  try {
                    await api(
                      "/profile",
                      {
                        displayName: name,
                        handle,
                        retentionDays: Number(retention),
                      },
                      "PUT",
                    );
                    toast.success("Account settings saved.");
                    void profile.reload();
                  } catch (e) {
                    setError(errorText(e));
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                <div className="field">
                  <Label htmlFor="settings-name">Display name</Label>
                  <Input
                    id="settings-name"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    maxLength={48}
                    required
                  />
                </div>
                <div className="field">
                  <Label htmlFor="settings-handle">Handle</Label>
                  <Input
                    id="settings-handle"
                    value={handle}
                    onChange={(e) => setHandle(e.target.value.toLowerCase())}
                    pattern="[a-z0-9][a-z0-9_-]{2,23}"
                    required
                  />
                </div>
                <div className="field">
                  <Label htmlFor="retention">Stored message retention</Label>
                  <Select value={retention} onValueChange={setRetention}>
                    <SelectTrigger id="retention">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {[7, 30, 90].map((d) => (
                        <SelectItem key={d} value={String(d)}>
                          {d} days
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <small>
                    Expired message content is removed by scheduled maintenance.
                    Previously delivered copies may remain in other accounts.
                  </small>
                </div>
                {(error || profile.error) && (
                  <ErrorBox message={error ?? profile.error!} />
                )}
                <Button disabled={busy}>
                  {busy ? "Saving…" : "Save settings"}
                </Button>
              </form>
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Authenticated browser sessions</CardTitle>
              <CardDescription>
                Revoke access from a browser you no longer use.
              </CardDescription>
            </CardHeader>
            <CardContent>
              {sessions.error ? (
                <ErrorBox message={sessions.error} />
              ) : (
                sessions.data?.sessions.map((s) => (
                  <div key={s.id} className="list-row">
                    <div>
                      <h3>{s.current ? "This browser" : "Browser session"}</h3>
                      <p>
                        Started {dateText(s.createdAt)}
                        <br />
                        Expires {dateText(s.expiresAt)}
                      </p>
                    </div>
                    {s.current ? (
                      <StatusBadge state="current" />
                    ) : (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={async () => {
                          try {
                            await api("/auth/sessions/revoke", { id: s.id });
                            toast.success("Session revoked.");
                            void sessions.reload();
                          } catch (e) {
                            toast.error(errorText(e));
                          }
                        }}
                      >
                        Revoke
                      </Button>
                    )}
                  </div>
                ))
              )}
            </CardContent>
          </Card>
        </div>
        <div className="space-y-6">
          {session.data?.user && <PasskeySettings username={session.data.user.username} onAdded={() => setSignInVersion(version => version + 1)} />}
          <ProviderSignInSettings key={`github-${signInVersion}`} provider="github" />
          <ProviderSignInSettings key={`chatgpt-${signInVersion}`} provider="chatgpt" />
          <Card>
            <CardHeader>
              <CardTitle>ChatGPT authorization</CardTitle>
              <CardDescription>
                Disconnecting revokes plugin access and stops event delivery.
              </CardDescription>
            </CardHeader>
            <CardContent>
              {!disconnecting ? (
                <Button
                  variant="outline"
                  onClick={() => setDisconnecting(true)}
                >
                  Disconnect ChatGPT
                </Button>
              ) : (
                <div className="space-y-4">
                  <p className="text-sm leading-relaxed text-muted-foreground">
                    Disconnect your plugin authorization and subscriptions now?
                    You can authorize again later.
                  </p>
                  <div className="flex gap-3">
                    <Button
                      variant="destructive"
                      disabled={busy}
                      onClick={async () => {
                        setBusy(true);
                        try {
                          await api("/auth/disconnect", {});
                          toast.success("ChatGPT access disconnected.");
                          setDisconnecting(false);
                        } catch (e) {
                          toast.error(errorText(e));
                        } finally {
                          setBusy(false);
                        }
                      }}
                    >
                      Confirm disconnect
                    </Button>
                    <Button
                      variant="ghost"
                      onClick={() => setDisconnecting(false)}
                    >
                      Keep connected
                    </Button>
                  </div>
                </div>
              )}
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Delete your account</CardTitle>
              <CardDescription>
                Permanently delete your account, personal memories and projects you own.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <p className="text-sm text-muted-foreground leading-relaxed mb-5">
                Your contributions to projects owned by others stay in those projects with your account attribution removed. Withdraw entries you want removed before leaving a project or deleting your account. Recipients can keep copies they already received.
              </p>
              {!deleting ? (
                <Button
                  variant="outline"
                  className="text-destructive"
                  onClick={() => setDeleting(true)}
                >
                  Delete account…
                </Button>
              ) : (
                <form
                  className="form-stack"
                  onSubmit={async (e) => {
                    e.preventDefault();
                    setBusy(true);
                    try {
                      await api("/auth/delete", { confirmation });
                      router.replace("/");
                    } catch (e) {
                      toast.error(errorText(e));
                    } finally {
                      setBusy(false);
                    }
                  }}
                >
                  <div className="field">
                    <Label htmlFor="delete-confirm">
                      Type your account username to confirm
                    </Label>
                    <Input
                      id="delete-confirm"
                      value={confirmation}
                      onChange={(e) => setConfirmation(e.target.value)}
                      placeholder={
                        session.data?.user?.username ?? "Account username"
                      }
                      required
                    />
                    <small>
                      For your security, deletion requires a fresh sign-in.
                    </small>
                  </div>
                  <Button
                    variant="destructive"
                    disabled={
                      busy || confirmation !== session.data?.user?.username
                    }
                  >
                    Permanently delete account
                  </Button>
                  <Button
                    variant="ghost"
                    type="button"
                    onClick={() => setDeleting(false)}
                  >
                    Keep my account
                  </Button>
                </form>
              )}
            </CardContent>
          </Card>
          <Link className="text-link" href="/privacy/">
            Read the privacy policy
          </Link>
        </div>
      </div>
    </AppShell>
  );
}
