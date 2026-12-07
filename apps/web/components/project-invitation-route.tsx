"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { MailOpen } from "lucide-react";
import { AppShell, dateText, ErrorBox, errorText } from "@/components/shared";
import { Projects } from "@/components/projects";
import { Button } from "@/components/ui/button";
import { api, ApiError, useResource, type Profile } from "@/lib/api";
import { projectUrl, type MemberRole } from "@/lib/projects";
import type { ProjectPerson } from "@/lib/project-handoff";
import { projectSourcePath, withReturnPath } from "@/lib/navigation";

import {
  clearPendingProjectInvitation,
  projectInvitationGeneration,
  projectInvitationStorageKey,
} from "@/lib/pending-project-invitation";

const tokenPattern = /^smpi_[A-Za-z0-9_-]{43}$/;
type Pending = { token: string; stored: boolean; generation: number };
type Preview = {
  projectId: string;
  title: string;
  owner: ProjectPerson;
  role: MemberRole;
  expiresAt: string;
};

function takeInvitation(): Pending | null {
  const { hash, search } = window.location;
  if (hash.startsWith("#invite=")) {
    // Replace before rendering auth links; preserve the router's history state.
    window.history.replaceState(window.history.state, "", "/projects/");
    const token = hash.slice("#invite=".length);
    clearPendingProjectInvitation();
    if (!tokenPattern.test(token))
      return { token: "", stored: false, generation: projectInvitationGeneration() };
    try {
      window.sessionStorage.setItem(projectInvitationStorageKey, token);
      return { token, stored: true, generation: projectInvitationGeneration() };
    } catch {
      return { token, stored: false, generation: projectInvitationGeneration() };
    }
  }
  if (search || hash) return null;
  try {
    const token = window.sessionStorage.getItem(projectInvitationStorageKey);
    return token && tokenPattern.test(token)
      ? { token, stored: true, generation: projectInvitationGeneration() }
      : null;
  } catch {
    return null;
  }
}

function Unavailable({ onCancel }: { onCancel: () => void }) {
  return (
    <section className="empty">
      <MailOpen aria-hidden="true" />
      <h1 className="text-xl">This invitation is unavailable</h1>
      <p>
        The link may have expired, been used, or been revoked. Check your projects for existing access or
        ask the owner for a new link.
      </p>
      <Button variant="outline" onClick={onCancel}>
        Back to projects
      </Button>
    </section>
  );
}

function InviteSignIn({ stored, onCancel }: { stored: boolean; onCancel: () => void }) {
  return (
    <section className="empty">
      <MailOpen aria-hidden="true" />
      <h1 className="text-xl">You have a project invitation</h1>
      <p>
        Sign in or create an account to see who invited you, review your role, and decide whether to join.
      </p>
      {!stored && (
        <p>Tab storage is unavailable. After signing in, reopen your original invitation link.</p>
      )}
      <div className="flex flex-wrap justify-center gap-2">
        <Button asChild>
          <Link href={withReturnPath("/login/", "/projects/")}>Sign in to review</Link>
        </Button>
        <Button asChild variant="outline">
          <Link href={withReturnPath("/register/", "/projects/")}>Create an account</Link>
        </Button>
        <Button variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </section>
  );
}

function InvitationReview({
  token,
  stored,
  onCancel,
  onAccepted,
}: {
  token: string;
  stored: boolean;
  onCancel: () => void;
  onAccepted: (id: string, entryId?: string) => void;
}) {
  const [reviewed, setReviewed] = useState<{ details: Preview; userId: string } | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [error, setError] = useState("");
  const [accepting, setAccepting] = useState(false);
  const [reviewPaused, setReviewPaused] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const account = useResource<{user: {id: string} | null}>("/auth/session", 30000);
  const profile = useResource<{profile: Profile | null}>("/profile", 30000);
  const recipient = profile.data?.profile;
  const userId = recipient && recipient.userId === account.data?.user?.id ? recipient.userId : null;
  const preview = reviewed && userId === reviewed.userId ? reviewed.details : null;
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const stillReviewing = useCallback(
    (generation: number) => {
      const { pathname, search, hash } = window.location;
      return (
        mounted.current &&
        generation === projectInvitationGeneration() &&
        pathname === "/projects/" &&
        !search &&
        (!hash || hash === "#invite=" + token)
      );
    },
    [token],
  );

  useEffect(() => {
    if (!userId || reviewPaused) return;
    let active = true;
    const generation = projectInvitationGeneration();
    api<Preview>("/project-invitations/preview", { token })
      .then(async (details) => {
        const {user} = await api<{user: {id:string} | null}>("/auth/session");
        if (!active || !stillReviewing(generation)) return;
        if (user?.id === userId) setReviewed({details,userId});
        else {
          setReviewed(null);
          setReviewPaused(true);
          setError("Your account changed. Check your identity and review the invitation again.");
        }
      })
      .catch((e) => {
        if (!active || !stillReviewing(generation)) return;
        if (e instanceof ApiError && [404, 410].includes(e.status)) {
          clearPendingProjectInvitation();
          setUnavailable(true);
        } else setError(errorText(e));
      });
    return () => {
      active = false;
    };
  }, [userId, token, attempt, stillReviewing, reviewPaused]);
  async function accept() {
    if (!preview || !userId || accepting) return;
    const generation = projectInvitationGeneration();
    setAccepting(true);
    setError("");
    try {
      const result = await api<{ projectId: string; entryId?: string }>("/project-invitations/accept", { token, expectedUserId: userId });
      if (stillReviewing(generation)) onAccepted(result.projectId, result.entryId);
    } catch (e) {
      if (!stillReviewing(generation)) return;
      if (e instanceof ApiError && [404, 410].includes(e.status)) {
        clearPendingProjectInvitation();
        setUnavailable(true);
      } else if (e instanceof ApiError && [401,409].includes(e.status)) {
        setReviewed(null);
        setReviewPaused(true);
        setError("Your account or invitation changed. Review it again before joining.");
        await Promise.all([account.reload(),profile.reload()]);
      } else setError(errorText(e));
    } finally {
      if (stillReviewing(generation)) setAccepting(false);
    }
  }
  if (unavailable) return <Unavailable onCancel={onCancel} />;
  if (profile.data?.profile === null)
    return (
      <section className="empty">
        <h1 className="text-xl">Set up your project identity</h1>
        <p>Choose the name other project members will see, then return to review this invitation.</p>
        {!stored && <p>After setting up your profile, reopen your original invitation link.</p>}
        <Button asChild>
          <Link href={withReturnPath("/onboarding/", "/projects/")}>Set up profile</Link>
        </Button>
        <Button variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </section>
    );
  return (
    <section className="project-link-review">
      <p className="project-link-kicker">Project invitation</p>
      <h1>{preview?.title ?? "Review your invitation"}</h1>
      {recipient && account.data && !userId && <p role="status">Check your current account before joining.</p>}
      {(profile.error || account.error || (recipient && account.data && !userId)) && (
        <>
          {(profile.error || account.error) && <ErrorBox message={profile.error || account.error!} />}
          <Button variant="outline" onClick={() => Promise.all([account.reload(),profile.reload()])}>
            Try again
          </Button>
        </>
      )}
      {error && <ErrorBox message={error} />}
      {error && !preview && (
        <Button
          variant="outline"
          onClick={() => {
            setError("");
            setReviewPaused(false);
            void Promise.all([account.reload(),profile.reload()]);
            setAttempt((n) => n + 1);
          }}
        >
          Retry preview
        </Button>
      )}
      {!error && !profile.error && !account.error && (!recipient || !account.data || userId) && !preview && <p role="status">Checking the invitation…</p>}
      {preview && (
        <>
          <p>
            <strong>{preview.owner.displayName}</strong> (@{preview.owner.handle}) invited you as{" "}
            {preview.role === "editor" ? "an editor" : "a viewer"}.
          </p>
          <p>You’re joining as <strong>{recipient?.displayName}</strong> (@{recipient?.handle}).</p>
          <p>
            {preview.role === "editor"
              ? "You can read, export, add, and edit entries across the whole project."
              : "You can read and export every entry in this project."}{" "}
            You can also connect a read-only agent to this project. Members will see your project identity.
            Your personal connections and private memories stay separate.
          </p>
          <p>If you only need one entry, you can ask the owner to put a copy in a separate project.</p>
          <p className="text-sm text-muted-foreground">
            Accept by {dateText(preview.expiresAt)}. Once you join, your membership continues until you leave or the owner removes you.
          </p>
        </>
      )}
      <div className="project-head-actions">
        {preview && (
          <Button disabled={accepting} onClick={accept}>
            {accepting ? "Joining…" : "Accept invitation"}
          </Button>
        )}
        <Button variant="outline" disabled={accepting} onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </section>
  );
}

export function ProjectInvitationRoute() {
  const router = useRouter();
  const [pending, setPending] = useState<Pending | null | undefined>(undefined);
  useLayoutEffect(() => {
    // A second StrictMode setup sees the already-clean URL; keep the in-memory
    // result when storage is blocked or the fragment was malformed.
    const capture = () => setPending(takeInvitation());
    const initial = takeInvitation();
    queueMicrotask(() => setPending((previous) => initial ?? (previous === undefined ? null : previous)));
    window.addEventListener("hashchange", capture);
    window.addEventListener("popstate", capture);
    return () => {
      window.removeEventListener("hashchange", capture);
      window.removeEventListener("popstate", capture);
    };
  }, []);
  function cancel() {
    clearPendingProjectInvitation();
    setPending(null);
  }
  if (pending === undefined) return <p role="status">Opening projects…</p>;
  const guest = pending ? (
    pending.token ? (
      <InviteSignIn stored={pending.stored} onCancel={cancel} />
    ) : (
      <Unavailable onCancel={cancel} />
    )
  ) : undefined;
  return (
    <AppShell active="Projects" signedOut={guest}>
      {pending ? (
        pending.token ? (
          <InvitationReview
            key={pending.generation}
            token={pending.token}
            stored={pending.stored}
            onCancel={cancel}
            onAccepted={(id, entryId) => {
              cancel();
              router.replace(projectSourcePath(id, entryId ?? "") ?? projectUrl(id));
            }}
          />
        ) : (
          <Unavailable onCancel={cancel} />
        )
      ) : (
        <Projects />
      )}
    </AppShell>
  );
}
