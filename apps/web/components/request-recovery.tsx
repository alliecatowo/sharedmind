"use client";

import { useState } from "react";
import { api, useResource } from "@/lib/api";
import { CopyButton, ErrorBox, dateText, errorText } from "@/components/shared";
import { Button } from "@/components/ui/button";

type Handoff = { prompt: string; chatUrl: string; expiresAt: string };

export function RequestRecovery({
  conversationId,
}: {
  conversationId: string;
}) {
  const path = `/conversations/${encodeURIComponent(conversationId)}/recovery`;
  const eligibility = useResource<{ available: boolean }>(path);
  const [handoff, setHandoff] = useState<Handoff | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  if (!eligibility.data?.available) return null;
  return (
    <section
      className="notice my-6 space-y-3"
      aria-labelledby="request-recovery-heading"
    >
      <h2 id="request-recovery-heading" className="font-medium">
        Handle an older pending request
      </h2>
      <p>
        This request arrived before a matching receiving subscription. You can
        choose to handle the existing request in ChatGPT. This does not replay
        its event or approve a reply.
      </p>
      <Button
        variant="outline"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          setError("");
          setHandoff(null);
          try {
            const result = await api<{ recovery: Handoff }>(path, {});
            setHandoff(result.recovery);
          } catch (cause) {
            setError(errorText(cause));
          } finally {
            setBusy(false);
          }
        }}
      >
        {busy ? "Checking request…" : "Prepare ChatGPT handoff"}
      </Button>
      {error && <ErrorBox message={error} />}
      {handoff && (
        <div className="space-y-3">
          <p>
            Open a new ChatGPT chat, select your own SharedMind plugin with @,
            then paste this prompt. It contains only request identifiers and
            handling instructions; the original message text is not copied.
            Free-text drafts still require your approval.
          </p>
          <div className="flex flex-wrap gap-3">
            <CopyButton
              text={handoff.prompt}
              label="Copy request handoff prompt"
            />
            <Button variant="outline" asChild>
              <a href="https://chatgpt.com/" target="_blank" rel="noreferrer">
                Open ChatGPT
              </a>
            </Button>
          </div>
          <details>
            <summary className="text-link cursor-pointer">
              Review the handoff prompt
            </summary>
            <pre className="prompt whitespace-pre-wrap break-words">
              {handoff.prompt}
            </pre>
          </details>
          <p className="text-xs text-muted-foreground">
            Request expires {dateText(handoff.expiresAt)}. ChatGPT must recheck
            the current request, account and permissions. If it has already been
            handled, it must stop.
          </p>
        </div>
      )}
    </section>
  );
}
