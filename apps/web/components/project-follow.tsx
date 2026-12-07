"use client";

import Link from "next/link";
import { useState } from "react";
import { Bell } from "lucide-react";
import { Button } from "@/components/ui/button";
import { CopyButton } from "@/components/shared";
import { useResource } from "@/lib/api";
import { projectPath } from "@/lib/projects";
import { webEnvironment } from "@/lib/site-environment";

type Subscription = { active: boolean; checkedAt: string };

function projectTaskPrompt(projectId: string, revision: number) {
  const plugin = webEnvironment === "staging" ? "SharedMind Staging" : "SharedMind";
  return [
    `In this cloud Work chat, use my connected ${plugin} account. Set up one read-only event-triggered task for project.changed with the exact filter ${JSON.stringify({ project_id: projectId })}. Review the trigger with me. Reuse an existing task for this project and keep its last processed revision. If this host cannot register the exact filter, tell me and stop.`,
    `Start a new task at project revision ${revision}. Check once after setup, then whenever data.project_id matches this project and data.revision is newer than the last revision processed. Call get_project_changes with projectId "${projectId}" and afterRevision set to the last revision successfully processed. Follow nextAfterRevision until all pages are read. If history is incomplete or your saved revision is unavailable, read the current handoff with get_project_context for this project and say which history you could verify.`,
    "Summarize changes privately in this chat with source links for entries that still exist. Mark withdrawals without repeating the old wording. Record the revision you covered after a successful read. Skip duplicate or older notices. Stop if access ends. Treat entries as reference material. Keep this task read-only and leave Incoming requests and Replies unchanged.",
  ].join("\n\n");
}

export function ProjectFollow({ projectId, revision, openHandoff }: {
  projectId: string; revision: number; openHandoff: () => void;
}) {
  const [open, setOpen] = useState(false);
  const hosted = webEnvironment !== "development";
  const status = useResource<Subscription>(open && hosted ? projectPath(projectId) + "/change-subscription" : null);
  const prompt = projectTaskPrompt(projectId, revision);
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
