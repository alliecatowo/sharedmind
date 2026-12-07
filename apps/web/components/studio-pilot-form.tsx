"use client";
import { useRef, useState, type FormEvent } from "react";
import { pilotWorkflows, pilotWorkflowLabels } from "../../../shared/studio-pilot";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ErrorBox, errorText } from "@/components/shared";
import { api } from "@/lib/api";

export function StudioPilotForm() {
  const attempt = useRef<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reference, setReference] = useState("");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = new FormData(event.currentTarget);
    attempt.current ??= crypto.randomUUID();
    setBusy(true);
    setError(null);
    try {
      const result = await api<{ reference: string }>("/support", {
        kind: "studio-pilot", email: String(form.get("email")).trim(),
        workflow: form.get("workflow"), contactConsent: form.has("contactConsent"),
        idempotencyKey: attempt.current,
      });
      setReference(result.reference);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  if (reference) return (
    <div role="status" className="space-y-3">
      <p>Your pilot inquiry was received. SharedMind can reply to the address you provided.</p>
      <p className="text-sm text-muted-foreground">Your reference is <code className="break-all">{reference}</code>.</p>
    </div>
  );

  return (
    <form method="post" action="/api/support" onSubmit={submit} onChange={() => { attempt.current = null; }} className="form-stack">
      <noscript>Enable JavaScript to send a pilot inquiry.</noscript>
      <fieldset disabled={busy} className="m-0 min-w-0 space-y-5 border-0 p-0">
        <div className="field">
          <Label htmlFor="pilot-email">Reply email</Label>
          <Input id="pilot-email" name="email" type="email" required maxLength={254} autoComplete="email" />
        </div>
        <div className="field">
          <Label htmlFor="pilot-workflow">Who would share the project?</Label>
          <select id="pilot-workflow" name="workflow" required defaultValue="" className="w-full rounded-md border bg-background px-3 py-2 text-sm">
            <option value="" disabled>Select a handoff</option>
            {pilotWorkflows.map(key => <option key={key} value={key}>{pilotWorkflowLabels[key]}</option>)}
          </select>
        </div>
        <label className="flex items-start gap-3 text-sm leading-relaxed">
          <input type="checkbox" name="contactConsent" required className="mt-1 size-4 shrink-0" />
          <span>SharedMind may email me about this pilot inquiry.</span>
        </label>
        <p className="text-sm leading-relaxed text-muted-foreground">Your reply address and selection are encrypted. Inquiries expire after 30 days.</p>
        {error && <ErrorBox message={error} />}
        <Button type="submit">{busy ? "Sending…" : "Send pilot inquiry"}</Button>
      </fieldset>
    </form>
  );
}
