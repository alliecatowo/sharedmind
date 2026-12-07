"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { ErrorBox, errorText } from "@/components/shared";
import { api, ApiError } from "@/lib/api";
import { withReturnPath } from "@/lib/navigation";
import { clearPendingProjectInvitation } from "@/lib/pending-project-invitation";
import { clearPersonalInvitation } from "@/lib/personal-invitation";
import { projectPath, type ProjectInvite } from "@/lib/projects";

type User = { id: string; username: string };
type Access = { user: User | null; invite: ProjectInvite | null };
const session = () => api<{ user: User | null }>("/auth/session");

function signedOut(error: unknown) {
  return error instanceof ApiError && error.status === 401;
}

export function respondToProjectInvite(invite: ProjectInvite, decision: "accept" | "decline") {
  return api(projectPath(invite.projectId) + "/members/" + encodeURIComponent(invite.id) + "/respond", {
    decision,
  });
}

export function ProjectSourceAccess({
  id,
  source,
  expired,
  reload,
}: {
  id: string;
  source: string;
  expired: boolean;
  reload: () => Promise<void>;
}) {
  const [access, setAccess] = useState<Access | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const generation = useRef({ version: 0 });
  const writing = useRef(false);
  const login = withReturnPath("/login/", source);
  const current = useCallback(
    (v: number) =>
      generation.current.version === v &&
      window.location.pathname === "/projects/" &&
      new URLSearchParams(window.location.search).get("id") === id &&
      window.location.hash === source.slice(source.indexOf("#")),
    [source, id],
  );

  const check = useCallback(async () => {
    if (writing.current) return;
    const v = ++generation.current.version;
    setAccess(null);
    setError("");
    if (expired) {
      setAccess({ user: null, invite: null });
      return;
    }
    try {
      const { user } = await session();
      if (!current(v)) return;
      if (!user) {
        setAccess({ user: null, invite: null });
        return;
      }
      const { invitation } = await api<{ invitation: ProjectInvite | null }>(projectPath(id) + "/my-invitation");
      const confirmed = (await session()).user;
      if (!current(v)) return;
      if (!confirmed) {
        setAccess({ user: null, invite: null });
        return;
      }
      if (user.id !== confirmed.id) {
        setError("Your account changed. Check this invitation again.");
        return;
      }
      setAccess({ user: confirmed, invite: invitation?.projectId === id ? invitation : null });
    } catch (e) {
      if (!current(v)) return;
      if (signedOut(e)) setAccess({ user: null, invite: null });
      else setError("Could not check your invitations. Try again.");
    }
  }, [id, expired, current]);

  useEffect(() => {
    const tracker = generation.current;
    let mounted = true;
    queueMicrotask(() => {
      if (mounted) void check();
    });
    const refresh = () => {
      if (document.visibilityState === "visible") void check();
    };
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      mounted = false;
      tracker.version++;
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [check]);

  async function respond(decision: "accept" | "decline") {
    const invite = access?.invite;
    if (!invite || !access.user || writing.current) return;
    const v = generation.current.version;
    writing.current = true;
    setBusy(true);
    setError("");
    try {
      const user = (await session()).user;
      if (!current(v)) return;
      if (user?.id !== access.user.id) {
        setAccess(null);
        setError("Your account changed. Check this invitation again.");
        return;
      }
      await respondToProjectInvite(invite, decision);
      if (!current(v)) return;
      setAccess({ user, invite: null });
      if (decision === "accept") await reload();
    } catch (e) {
      if (!current(v)) return;
      if (signedOut(e)) setAccess({ user: null, invite: null });
      else {
        setAccess(null);
        setError("The invitation could not be confirmed. Check your current access again.");
      }
    } finally {
      writing.current = false;
      if (current(v)) setBusy(false);
    }
  }

  async function switchAccount() {
    if (writing.current) return;
    const v = generation.current.version;
    writing.current = true;
    setBusy(true);
    setError("");
    try {
      try {
        await api("/auth/logout", {});
      } catch (e) {
        if (!signedOut(e)) throw e;
      }
      clearPersonalInvitation();
      clearPendingProjectInvitation();
      if (current(v)) window.location.replace(login);
    } catch (e) {
      if (current(v)) setError(errorText(e));
    } finally {
      writing.current = false;
      if (current(v)) setBusy(false);
    }
  }

  const invite = access?.invite;
  return (
    <section className="project-link-review" aria-labelledby="source-access-heading">
      <h1 id="source-access-heading">{invite ? "Invitation to " + invite.title : "Open this project source"}</h1>
      {access?.user && (
        <p>
          Signed in as <strong>{access.user.username}</strong>.
        </p>
      )}
      {invite ? (
        <>
          <p>
            <strong>{invite.owner.displayName}</strong> (@{invite.owner.handle}) invited you as{" "}
            {invite.role === "editor" ? "an editor" : "a viewer"}.{" "}
            {invite.role === "editor" ? "You can read and edit project entries." : "You can read project entries."}
          </p>
          <div className="project-head-actions">
            <Button disabled={busy} onClick={() => respond("accept")}>
              Accept and open source
            </Button>
            <Button variant="outline" disabled={busy} onClick={() => respond("decline")}>
              Decline invitation
            </Button>
          </div>
        </>
      ) : access?.user ? (
        <p>Use the account the owner invited, or ask the owner for a project invitation.</p>
      ) : access ? (
        <p>Sign in with the invited account to return to this source.</p>
      ) : (
        !error && <p role="status">Checking your invitations…</p>
      )}
      {error && <ErrorBox message={error} />}
      <div className="project-head-actions">
        {access && !access.user ? (
          <Button asChild>
            <Link
              href={login}
              onClick={() => {
                clearPersonalInvitation();
                clearPendingProjectInvitation();
              }}
            >
              Sign in to open source
            </Link>
          </Button>
        ) : (
          access?.user && (
            <Button variant="outline" onClick={switchAccount} disabled={busy}>
              Sign in with another account
            </Button>
          )
        )}
        {!invite && (access?.user || error) && (
          <Button
            variant="ghost"
            onClick={() => {
              void reload();
              void check();
            }}
            disabled={busy}
          >
            Try again
          </Button>
        )}
      </div>
    </section>
  );
}
