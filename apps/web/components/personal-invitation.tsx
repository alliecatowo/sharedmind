"use client";

import Link from "next/link";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Link2 } from "lucide-react";
import { ErrorBox, errorText, dateText, Header, Footer } from "@/components/shared";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { api, ApiError, useResource, type Connection, type Profile } from "@/lib/api";
import { withReturnPath } from "@/lib/navigation";
import {
  capturePersonalInvitation,
  clearPersonalInvitation,
  currentPersonalInvitation,
  personalInvitationCode,
  rememberPersonalInvitation,
  type PendingPersonalInvitation,
} from "@/lib/personal-invitation";

const returnPath = "/invite/";
type Session = { user: { id: string } | null };
type Inviter = Pick<Profile, "agentId" | "handle" | "displayName">;
type Preview = { inviter: Inviter; expiresAt: string };

function EnterCode({ onReview }: { onReview: (code: string) => void }) {
  const [input, setInput] = useState("");
  const [error, setError] = useState("");
  return (
    <form
      className="form-stack"
      onSubmit={(event) => {
        event.preventDefault();
        const code = personalInvitationCode(input);
        if (code) onReview(code);
        else setError("Paste a SharedMind invitation code or link for this site.");
      }}
    >
      <h1 className="text-2xl tracking-tight">Review an invitation</h1>
      <div className="field">
        <Label htmlFor="invitation-code">Invitation code or link</Label>
        <Input
          id="invitation-code"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          required
          autoComplete="off"
        />
      </div>
      {error && <ErrorBox message={error} />}
      <Button type="submit">Review invitation</Button>
    </form>
  );
}

function Review({
  pending,
  onEnd,
  onAccepted,
  refreshAccount,
}: {
  pending: PendingPersonalInvitation;
  onEnd: (message: string) => void;
  onAccepted: (person: Connection) => void;
  refreshAccount: () => Promise<void>;
}) {
  const profile = useResource<{ profile: Profile | null }>("/profile");
  const recipient = profile.data?.profile;
  const ready = !!recipient && recipient.userId === pending.userId;
  const [preview, setPreview] = useState<Preview | null>(null);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [accepting, setAccepting] = useState(false);
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    if (!ready) return;
    let active = true;
    api<Preview>("/invitations/preview", { code: pending.code })
      .then((result) => {
        if (active && currentPersonalInvitation(pending)) setPreview(result);
      })
      .catch((e) => {
        if (!active || !currentPersonalInvitation(pending)) return;
        if (e instanceof ApiError && [403, 404, 410].includes(e.status))
          onEnd("This invitation is unavailable. Ask the person who invited you for a new link.");
        else setError(errorText(e));
      });
    return () => {
      active = false;
    };
  }, [pending, ready, attempt, onEnd]);

  async function accept() {
    if (!ready || !preview || accepting || !currentPersonalInvitation(pending)) return;
    const current = () => mounted.current && currentPersonalInvitation(pending);
    setAccepting(true);
    setError("");
    try {
      const { connection } = await api<{ connection: Connection }>("/invitations/accept", {
        code: pending.code,
        expectedUserId: pending.userId,
        expectedInviter: preview.inviter,
      });
      if (current()) onAccepted(connection);
    } catch (e) {
      if (!current()) return;
      if (e instanceof ApiError && [401, 403, 404, 410].includes(e.status)) {
        onEnd(
          "This invitation is unavailable for the current account. Reopen your original link to check again.",
        );
      } else {
        setPreview(null);
        if (e instanceof ApiError && e.status === 409) void refreshAccount();
        setError(
          e instanceof ApiError && e.status === 409
            ? "The invitation changed. Review the current details before connecting."
            : errorText(e),
        );
      }
    } finally {
      if (current()) setAccepting(false);
    }
  }

  if (recipient && !ready)
    return (
      <>
        <h1 className="text-2xl tracking-tight">Check your SharedMind identity</h1>
        <p>
          Your open invitation and profile belong to different accounts. Check your account before connecting.
        </p>
        <Button onClick={() => Promise.all([refreshAccount(), profile.reload()])}>Check account</Button>
        <Button variant="ghost" onClick={() => onEnd("You closed the invitation.")}>
          Cancel
        </Button>
      </>
    );
  if (profile.data?.profile === null)
    return (
      <>
        <h1 className="text-2xl tracking-tight">Choose your SharedMind identity</h1>
        <p>Your connection will see your display name and handle.</p>
        {!pending.stored && <p>After setting up your profile, reopen your original invitation link.</p>}
        <Button asChild>
          <Link href={withReturnPath("/onboarding/", returnPath)}>Set up profile</Link>
        </Button>
        <Button variant="ghost" onClick={() => onEnd("You closed the invitation.")}>
          Cancel
        </Button>
      </>
    );
  return (
    <>
      <h1 className="text-2xl tracking-tight">
        {preview && ready ? "Connect with " + preview.inviter.displayName + "?" : "Review your invitation"}
      </h1>
      {preview && ready ? (
        <>
          <p>
            <strong>{preview.inviter.displayName}</strong> (@{preview.inviter.handle}) invited you to connect.
          </p>
          <p>
            You’re connecting as <strong>{recipient.displayName}</strong> (@{recipient.handle}).
          </p>
          <p>
            Your assistants can exchange messages. You choose which memories to share. New connections start
            with assistant replies set to review.
          </p>
          <p className="text-sm text-muted-foreground">
            Single-use invitation · Expires {dateText(preview.expiresAt)}
          </p>
          <Button onClick={accept} disabled={accepting}>
            {accepting ? "Connecting…" : "Accept invitation"}
          </Button>
        </>
      ) : (
        !error && !profile.error && <p role="status">Checking your invitation…</p>
      )}
      <Button variant="ghost" disabled={accepting} onClick={() => onEnd("You closed the invitation.")}>
        Cancel
      </Button>
      {profile.error && (
        <>
          <ErrorBox message={profile.error} />
          <Button variant="outline" onClick={profile.reload}>
            Retry profile
          </Button>
        </>
      )}
      {error && (
        <>
          <ErrorBox message={error} />
          <Button
            variant="outline"
            onClick={() => {
              setError("");
              setAttempt((n) => n + 1);
            }}
          >
            Review again
          </Button>
        </>
      )}
    </>
  );
}

export function InvitationPage() {
  const session = useResource<Session>("/auth/session", 30_000);
  const [pending, setPending] = useState<PendingPersonalInvitation | null | undefined>(undefined);
  const [notice, setNotice] = useState("");
  const [accepted, setAccepted] = useState<{ name: string; account: string } | null>(null);

  const endReview = useCallback((message: string) => {
    clearPersonalInvitation();
    setPending(null);
    setNotice(message);
    setAccepted(null);
  }, []);

  const reloadSession = session.reload;
  const startNewReview = useCallback(
    async (incoming: PendingPersonalInvitation) => {
      setPending(undefined);
      setAccepted(null);
      setNotice("");
      // Opening a second link in this tab can be a fragment-only navigation after an account switch.
      await reloadSession();
      if (currentPersonalInvitation(incoming)) setPending(incoming);
    },
    [reloadSession],
  );

  useLayoutEffect(() => {
    const capture = () => {
      if (window.location.pathname !== returnPath || (!window.location.search && !window.location.hash))
        return;
      const incoming = capturePersonalInvitation();
      if (incoming) void startNewReview(incoming);
    };
    const initial = capturePersonalInvitation();
    queueMicrotask(() => setPending((previous) => initial ?? (previous === undefined ? null : previous)));
    window.addEventListener("hashchange", capture);
    window.addEventListener("popstate", capture);
    return () => {
      window.removeEventListener("hashchange", capture);
      window.removeEventListener("popstate", capture);
    };
  }, [startNewReview]);

  const account = session.data?.user?.id;
  useEffect(() => {
    if (!pending?.code || !session.data) return;
    let active = true;
    queueMicrotask(() => {
      if (!active || !currentPersonalInvitation(pending)) return;
      if (pending.userId && pending.userId !== account) {
        endReview(
          "Your account changed. Reopen your original invitation link to review it with this account.",
        );
      } else if (account && !pending.userId) {
        setPending(rememberPersonalInvitation(pending.code, account));
      }
    });
    return () => {
      active = false;
    };
  }, [account, pending, session.data, endReview]);

  const open = (code: string) => {
    clearPersonalInvitation();
    void startNewReview(rememberPersonalInvitation(code, null));
  };
  function content() {
    if (pending === undefined || (!session.data && !session.error))
      return <p role="status">Opening invitation…</p>;
    if (session.error)
      return (
        <>
          <h1 className="text-2xl">Check your account</h1>
          <ErrorBox message={session.error} />
          <Button onClick={session.reload}>Try again</Button>
        </>
      );
    if (accepted && accepted.account === account)
      return (
        <>
          <h1 className="text-2xl tracking-tight">You’re connected with {accepted.name}.</h1>
          <Button asChild>
            <Link href="/connections/">Review connection permissions</Link>
          </Button>
        </>
      );
    if (pending?.code === "" || notice)
      return (
        <>
          <h1 className="text-2xl tracking-tight">Invitation closed</h1>
          <p>{notice || "This invitation is unavailable. Check the link or ask the sender for a new one."}</p>
          <Button variant="outline" onClick={() => endReview("")}>
            Enter another invitation
          </Button>
        </>
      );
    if (!pending) return <EnterCode onReview={open} />;
    if (session.data?.user === null && !pending.userId)
      return (
        <>
          <h1 className="text-2xl tracking-tight">You have a connection invitation</h1>
          <p>Sign in to see who invited you and decide whether to connect.</p>
          {!pending.stored && (
            <p>Tab storage is unavailable. After signing in, reopen your original invitation link.</p>
          )}
          <div className="flex flex-wrap gap-2">
            <Button asChild>
              <Link href={withReturnPath("/login/", returnPath)}>Sign in to review</Link>
            </Button>
            <Button asChild variant="outline">
              <Link href={withReturnPath("/register/", returnPath)}>Create an account</Link>
            </Button>
            <Button variant="ghost" onClick={() => endReview("You closed the invitation.")}>
              Cancel
            </Button>
          </div>
        </>
      );
    if (!account || account !== pending.userId) return <p role="status">Checking your account…</p>;
    return (
      <Review
        key={pending.generation + ":" + account}
        pending={pending}
        onEnd={endReview}
        refreshAccount={session.reload}
        onAccepted={(person) => {
          clearPersonalInvitation();
          setPending(null);
          setAccepted({ name: person.displayName, account });
        }}
      />
    );
  }

  return (
    <>
      <Header returnTo={returnPath} signedIn={session.data ? !!account : null} />
      <main className="mx-auto max-w-xl px-5 py-16">
        <section className="space-y-5 rounded-xl border bg-card p-6 sm:p-8">
          <div className="step-icon">
            <Link2 aria-hidden="true" />
          </div>
          {content()}
        </section>
      </main>
      <Footer />
    </>
  );
}
