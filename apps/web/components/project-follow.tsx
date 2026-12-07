"use client";

import Link from "next/link";
import { useState } from "react";
import { Bell } from "lucide-react";
import { Button } from "@/components/ui/button";
import { CopyButton } from "@/components/shared";
import { useResource } from "@/lib/api";
import { projectPath } from "@/lib/projects";
import { projectTaskPrompt } from "../../../shared/project-follow";
import { webEnvironment } from "@/lib/site-environment";

type Subscription = { active: boolean; checkedAt: string };

export function ProjectFollow({ projectId, revision, openHandoff }: {
  projectId: string; revision: number; openHandoff: () => void;
}) {
  const [open, setOpen] = useState(false);
  const hosted = webEnvironment !== "development";
  const status = useResource<Subscription>(open && hosted ? projectPath(projectId) + "/change-subscription" : null);
  const prompt = projectTaskPrompt(webEnvironment === "staging" ? "SharedMind Staging" : "SharedMind", projectId, revision);
  return (
    <details className="my-4 border-y py-3" open={open} onToggle={e => setOpen(e.currentTarget.open)}>
      <summary className="cursor-pointer font-medium"><Bell aria-hidden="true" size={16} className="mr-2 inline" />Follow changes in ChatGPT</summary>
      {open && <div className="space-y-3 pt-3 text-sm">
        {hosted ? <>
          <p>Get a private update when another contributor adds, edits or withdraws an entry. The notification carries the project ID and revision. ChatGPT reads the changes with your current access.</p>
          <p>Attach your connected {webEnvironment === "staging" ? "SharedMind Staging" : "SharedMind"} plugin in a cloud Work chat. Paste the prompt and review the project trigger in ChatGPT. Availability depends on your plan and workspace.</p>
          <CopyButton text={prompt} label="Copy project task prompt" />
          <details>
            <summary className="cursor-pointer text-muted-foreground">View setup prompt</summary>
            <pre className="mt-2 max-h-48 overflow-y-auto whitespace-pre-wrap break-words text-xs">{prompt}</pre>
          </details>
          <div className="space-y-1 border-t pt-3" aria-live="polite">
            {status.error ? <p>Couldn’t check your subscription. Refresh to try again.</p> : status.loading ? <p>Checking your subscription…</p> : status.data && <>
              <p>{status.data.active ? "Your project-change subscription is active." : "No active subscription for this project."}</p>
              <p className="text-muted-foreground">Checked <time dateTime={status.data.checkedAt}>{new Date(status.data.checkedAt).toLocaleString()}</time></p>
            </>}
          </div>
          <Button size="sm" variant="outline" disabled={status.loading} onClick={status.reload}>Refresh subscription status</Button>
          <p className="text-muted-foreground">Check the latest run or pause this project task in ChatGPT’s Scheduled view. <Link className="text-link" href="/install/#project-changes">Project task guide</Link></p>
        </> : <p>Cloud Work needs a hosted project. Use the <a className="text-link" href="https://sharedmind-staging.alliecatowo.workers.dev/install/#project-changes">staging project task guide</a> to try it.</p>}
        <p>Missed an update? <button type="button" className="text-link" onClick={openHandoff}>Open the current handoff</button>.</p>
      </div>}
    </details>
  );
}
