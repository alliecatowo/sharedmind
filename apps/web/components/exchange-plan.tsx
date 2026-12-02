"use client";

import { useEffect, useRef, useState } from "react";
import { api, useResource, type Conversation } from "@/lib/api";
import { formatPlanTime, localPlanTimes, type PlanTime } from "@/lib/plan-time";
import { ErrorBox, errorText } from "@/components/shared";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";

type PlanContent = { title: string; wording: string; timing: PlanTime | null };
type Plan = PlanContent & {
  revision: string;
  state: "proposed" | "confirmed" | "declined" | "withdrawn";
  mine: boolean;
  lastActionByMe: boolean;
  stateAt: string;
};
type PlanResponse = { plan: Plan | null; expiresAt: string };
type DraftReview = { title: string; wording: string; choices: PlanTime[]; idempotencyKey: string };
type Action = "confirm" | "decline" | "withdraw";

function ExactPlan({ title, wording, timing, choosingTime = false }: PlanContent & { choosingTime?: boolean }) {
  return (
    <div className="space-y-2">
      <h3 className="break-words text-lg font-semibold">{title}</h3>
      <blockquote className="vault-excerpt whitespace-pre-wrap">{wording}</blockquote>
      {timing ? (
        <div className="text-sm">
          <p>
            <time dateTime={timing.startsAt}>{formatPlanTime(timing.startsAt, timing.timeZone)}</time>
            <span className="text-muted-foreground">{" · "}{timing.timeZone}</span>
          </p>
          <p className="text-muted-foreground">{formatPlanTime(timing.startsAt, "UTC")}</p>
        </div>
      ) : <p className="text-sm text-muted-foreground">{choosingTime ? "Choose an occurrence to preview the exact time." : "No time set."}</p>}
    </div>
  );
}

function ProposePlan({
  base, peer, close, saved,
}: {
  base: string;
  peer: string;
  close: () => void;
  saved: () => Promise<void>;
}) {
  const [title, setTitle] = useState("");
  const [wording, setWording] = useState("");
  const [localTime, setLocalTime] = useState("");
  const [zone] = useState(() => Intl.DateTimeFormat().resolvedOptions().timeZone);
  const [review, setReview] = useState<DraftReview | null>(null);
  const [selected, setSelected] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const reviewHeading = useRef<HTMLHeadingElement>(null);
  const timing = review?.choices.find(choice => choice.startsAt === selected) ?? null;
  useEffect(() => {
    if (review) reviewHeading.current?.focus();
  }, [review]);

  async function share() {
    if (!review || (review.choices.length > 0 && !timing)) return;
    setBusy(true);
    setError("");
    try {
      await api<PlanResponse>(base, { title: review.title, wording: review.wording, timing, idempotencyKey: review.idempotencyKey });
      await saved();
      close();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }

  if (review) {
    return (
      <div className="space-y-3">
        <h3 ref={reviewHeading} tabIndex={-1} className="text-base font-semibold">Review before sharing with {peer}</h3>
        {review.choices.length > 1 ? (
          <fieldset className="space-y-2">
            <legend className="mb-2 text-sm font-medium">This time occurs twice in {zone}. Choose one.</legend>
            {review.choices.map(choice => (
              <label className="vault-person" key={choice.startsAt}>
                <input type="radio" name="plan-time-occurrence" value={choice.startsAt}
                  checked={selected === choice.startsAt} disabled={busy}
                  onChange={() => setSelected(choice.startsAt)} />
                <span>{formatPlanTime(choice.startsAt, zone)} <small>{formatPlanTime(choice.startsAt, "UTC")}</small></span>
              </label>
            ))}
          </fieldset>
        ) : null}
        <ExactPlan title={review.title} wording={review.wording} timing={timing} choosingTime={!!review.choices.length && !timing} />
        {error ? <ErrorBox message={error} /> : null}
        <div className="flex flex-wrap gap-2">
          <Button type="button" disabled={busy || (!!review.choices.length && !timing)} onClick={() => void share()}>
            {busy ? "Sharing…" : "Share reviewed plan"}
          </Button>
          <Button type="button" variant="outline" disabled={busy} onClick={() => { setReview(null); setError(""); }}>Edit draft</Button>
          <Button type="button" variant="ghost" disabled={busy} onClick={close}>Cancel</Button>
        </div>
      </div>
    );
  }

  return (
    <form className="space-y-3" onSubmit={event => {
      event.preventDefault();
      setError("");
      const choices = localTime ? localPlanTimes(localTime, zone) : [];
      if (localTime && !choices.length) {
        setError("That local time is unavailable in " + zone + ". Choose a time outside the clock change.");
        return;
      }
      setSelected(choices.length === 1 ? choices[0]!.startsAt : "");
      setReview({ title: title.trim(), wording: wording.trim(), choices, idempotencyKey: crypto.randomUUID() });
    }}>
      <div className="field">
        <Label htmlFor="plan-title">Plan title</Label>
        <Input id="plan-title" value={title} maxLength={100} onChange={event => setTitle(event.target.value)} required />
      </div>
      <div className="field">
        <Label htmlFor="plan-wording">Plan wording</Label>
        <Textarea id="plan-wording" value={wording} maxLength={1200} onChange={event => setWording(event.target.value)} required />
      </div>
      <div className="field">
        <Label htmlFor="plan-time">Date and time (optional)</Label>
        <Input id="plan-time" type="datetime-local" step={60} value={localTime} onChange={event => setLocalTime(event.target.value)} />
        <p className="text-sm text-muted-foreground">Time zone {zone}</p>
      </div>
      {error ? <ErrorBox message={error} /> : null}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={!title.trim() || !wording.trim()}>Review plan</Button>
        <Button type="button" variant="ghost" onClick={close}>Cancel</Button>
      </div>
    </form>
  );
}

function VisiblePlan({
  plan, peer, base, reload,
}: {
  plan: Plan;
  peer: string;
  base: string;
  reload: () => Promise<void>;
}) {
  const [busy, setBusy] = useState<Action | null>(null);
  const [error, setError] = useState("");
  const awaitingPeer = plan.state === "proposed";
  const labels = {
    proposed: plan.mine ? "Waiting for " + peer + " to confirm" : "Proposed by " + peer,
    confirmed: "Confirmed by " + (plan.lastActionByMe ? "you" : peer),
    declined: "Declined by " + (plan.lastActionByMe ? "you" : peer),
    withdrawn: "Withdrawn by " + (plan.lastActionByMe ? "you" : peer),
  };
  async function decide(action: Action) {
    setBusy(action);
    setError("");
    try {
      await api(base + "/action", { action, revision: plan.revision });
      await reload();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(null);
    }
  }
  return (
    <div className="space-y-3">
      <p className="font-semibold" aria-live="polite">{labels[plan.state]}</p>
      <ExactPlan title={plan.title} wording={plan.wording} timing={plan.timing} />
      {plan.state !== "proposed" ? (
        <p className="text-sm text-muted-foreground">
          <time dateTime={plan.stateAt}>{formatPlanTime(plan.stateAt, "UTC")}</time>
        </p>
      ) : null}
      {error ? <ErrorBox message={error} /> : null}
      <div className="flex flex-wrap gap-2">
        {awaitingPeer && !plan.mine ? (
          <>
            <Button type="button" disabled={!!busy} onClick={() => void decide("confirm")}>Confirm exact plan</Button>
            <Button type="button" variant="outline" disabled={!!busy} onClick={() => void decide("decline")}>Decline plan</Button>
          </>
        ) : null}
        {awaitingPeer || plan.state === "confirmed" ? (
          <Button type="button" variant="outline" disabled={!!busy} onClick={() => void decide("withdraw")}>Withdraw plan</Button>
        ) : null}
      </div>
    </div>
  );
}

export function ExchangePlan({ conversation }: { conversation: Conversation }) {
  const path = "/conversations/" + encodeURIComponent(conversation.id) + "/plan";
  const resource = useResource<PlanResponse>(path);
  const [composing, setComposing] = useState(false);
  const peer = conversation.peer.displayName;
  return (
    <Card className="mt-6" role="region" aria-label="Plan for this exchange">
      <CardHeader>
        <CardTitle>Plan for this exchange</CardTitle>
        <CardDescription>Record a plan you and {peer} agree on in SharedMind.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {resource.loading ? <p className="text-sm" role="status">Checking for a plan…</p> : null}
        {resource.error ? <ErrorBox message={resource.error} /> : null}
        {resource.data && !resource.error ? (
          <>
            {resource.data.plan ? (
              <VisiblePlan base={path} peer={peer} plan={resource.data.plan} reload={resource.reload} />
            ) : composing ? (
              <ProposePlan base={path} peer={peer} close={() => setComposing(false)} saved={resource.reload} />
            ) : <Button type="button" variant="outline" onClick={() => setComposing(true)}>Propose a plan</Button>}
            <p className="text-sm text-muted-foreground">
              Available until <time dateTime={resource.data.expiresAt}>{formatPlanTime(resource.data.expiresAt, "UTC")}</time>
            </p>
          </>
        ) : null}
      </CardContent>
    </Card>
  );
}
