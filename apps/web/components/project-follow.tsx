"use client";

import Link from "next/link";
import { useState } from "react";
import { Bell, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { CopyButton } from "@/components/shared";
import { useResource } from "@/lib/api";
import { projectPath } from "@/lib/projects";
import { projectTaskPrompt } from "../../../shared/project-follow";
import { webEnvironment } from "@/lib/site-environment";

type Delivery = {
  revision: number;
  state: "pending" | "acknowledged" | "missed";
  occurredAt: string;
  acknowledgedAt: string | null;
};

type Subscription = { active: boolean; checkedAt: string; latestDelivery?: Delivery | null };

const deliveryStates = {
  pending: { label: "Pending", detail: "Awaiting confirmation from a subscribed endpoint." },
  acknowledged: { label: "Acknowledged", detail: "At least one of your subscribed endpoints confirmed receipt." },
  missed: { label: "Missed", detail: "Delivery ended without a receipt." },
} as const;

function LocalTime({ value }: { value: string }) {
  return <time dateTime={value}>{new Date(value).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}</time>;
}

function SubscriptionStatus({ projectId }: { projectId: string }) {
  const status = useResource<Subscription>(projectPath(projectId) + "/change-subscription", 30_000);
  const snapshot = status.data;
  const receipt = snapshot?.active ? snapshot.latestDelivery : undefined;
  return (
    <div className="space-y-2 border-b pb-3">
      <div className="space-y-2" aria-live="polite">
        {status.error ? <p>Couldn’t check your subscription. Refresh to try again.</p> : status.loading ? <p>Checking your subscription…</p> : snapshot && <>
          <p>{snapshot.active ? "Your project-change subscription is active." : "No active subscription for this project."}</p>
          {receipt === null && <p className="text-muted-foreground">No notice recorded for your subscription in the past 24 hours.</p>}
          {receipt && <div className="space-y-1.5 border-l-2 border-foreground/35 pl-3">
            <p className="text-xs text-muted-foreground">Your latest project notice</p>
            <p className="font-medium">Revision {receipt.revision} · {deliveryStates[receipt.state].label}</p>
            <p>{deliveryStates[receipt.state].detail}</p>
            <div className="space-y-0.5 text-xs text-muted-foreground">
              <p>Project changed <LocalTime value={receipt.occurredAt} /></p>
              {receipt.state === "acknowledged" && receipt.acknowledgedAt && <p>Receipt recorded <LocalTime value={receipt.acknowledgedAt} /></p>}
            </div>
          </div>}
          <p className="text-xs text-muted-foreground">Checked <LocalTime value={snapshot.checkedAt} /></p>
        </>}
      </div>
      <Button type="button" variant="outline" size="sm" disabled={status.loading} onClick={status.reload}>
        <RefreshCw aria-hidden="true" size={14} />Refresh subscription status
      </Button>
    </div>
  );
}

export function ProjectFollow({ projectId, revision, openHandoff }: {
  projectId: string; revision: number; openHandoff: () => void;
}) {
  const [open, setOpen] = useState(false);
  const hosted = webEnvironment !== "development";
  const prompt = projectTaskPrompt(webEnvironment === "staging" ? "SharedMind Staging" : "SharedMind", projectId, revision);
  return (
    <details className="my-4 border-y py-3" open={open} onToggle={e => setOpen(e.currentTarget.open)}>
      <summary className="cursor-pointer font-medium"><Bell aria-hidden="true" size={16} className="mr-2 inline" />Follow changes in ChatGPT</summary>
      {open && <div className="space-y-3 pt-3 text-sm">
        {hosted && <SubscriptionStatus key={`${projectId}:${revision}`} projectId={projectId} />}
        <p><button type="button" className="text-link" onClick={openHandoff}>Open the current handoff</button> to catch up from the project source.</p>
        {hosted ? <>
          <p>To see whether your task ran, open its history in <a className="text-link" href="https://chatgpt.com/scheduled">ChatGPT Scheduled</a> or your connected app.</p>
          <p>To follow this project, attach {webEnvironment === "staging" ? "SharedMind Staging" : "SharedMind"} in a cloud Work chat and paste the setup prompt.</p>
          <CopyButton text={prompt} label="Copy project task prompt" />
          <details>
            <summary className="cursor-pointer text-muted-foreground">View setup prompt</summary>
            <div className="mt-2 space-y-2">
              <p>When another contributor adds, edits or withdraws an entry, the notice carries the project ID and revision. ChatGPT reads the changes with your current access.</p>
              <p>Review the trigger in ChatGPT. You can pause it in Scheduled. Availability depends on your plan and workspace.</p>
              <pre className="max-h-48 overflow-y-auto whitespace-pre-wrap break-words text-xs">{prompt}</pre>
              <Link className="text-link" href="/install/#project-changes">Project task guide</Link>
            </div>
          </details>
        </> : <p>Cloud Work needs a hosted project. Use the <a className="text-link" href="https://sharedmind-staging.alliecatowo.workers.dev/install/#project-changes">staging project task guide</a> to try it.</p>}
      </div>}
    </details>
  );
}
