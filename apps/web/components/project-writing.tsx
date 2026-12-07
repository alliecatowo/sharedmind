"use client";

import { useRef, useState } from "react";
import { flushSync } from "react-dom";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { Bold, Code, Heading2, List, ListChecks, ListOrdered } from "lucide-react";
import { api, ApiError } from "@/lib/api";
import type { ProjectEntry } from "@/lib/project-handoff";
import { projectPath } from "@/lib/projects";
import { errorText } from "@/components/shared";
import { Textarea } from "@/components/ui/textarea";

const checklist = /^(\s*(?:[-*+]|\d+[.)])\s+\[)([ xX])(\]\s+)(.*)$/;
const markdownPlugins = [remarkGfm];
export const projectTextLimit = 8000;

function toggleItem(text: string, line: number) {
  return text.split("\n").map((value, index) =>
    index === line ? value.replace(checklist, (_, prefix, mark, end, label) =>
      prefix + (mark === " " ? "x" : " ") + end + label) : value,
  ).join("\n");
}

function ProjectMarkdown({ text, toggle, disabled }: {
  text: string;
  toggle?: (line: number) => void;
  disabled?: boolean;
}) {
  const lines = text.split("\n");
  return (
    <div className="project-prose">
      <Markdown remarkPlugins={markdownPlugins} skipHtml components={{
        h1: ({ children }) => <h3>{children}</h3>,
        h2: ({ children }) => <h3>{children}</h3>,
        img: ({ alt }) => <span>{alt}</span>,
        a: ({ href, children }) => href && /^(https?:\/\/|mailto:)/i.test(href)
          ? <a href={href} rel="noopener noreferrer" target="_blank">{children}</a> : <span>{children}</span>,
        input: () => null,
        li: ({ node, className, children }) => {
          const line = (node?.position?.start.line ?? 0) - 1;
          const match = className?.includes("task-list-item") && lines[line]?.match(checklist);
          return <li className={match ? "project-check-item" : undefined}>
            {match && <input type="checkbox" aria-label={match[4] || "Checklist item"} checked={match[2] !== " "}
              disabled={disabled || !toggle} onChange={() => toggle?.(line)} />}
            {children}
          </li>;
        },
      }}>{text}</Markdown>
    </div>
  );
}

export function ProjectEntryBody({ entry, projectId, writable, reload }: {
  entry: ProjectEntry; projectId: string; writable: boolean; reload: () => Promise<void>;
}) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  async function toggle(line: number) {
    if (saving || !writable) return;
    const wording = toggleItem(entry.text, line);
    if (wording === entry.text) return;
    setSaving(true);
    setError("");
    try {
      await api(projectPath(projectId) + "/entries/" + encodeURIComponent(entry.id), {
        expectedVersion: entry.version, text: wording, idempotencyKey: crypto.randomUUID(),
      }, "PATCH");
      await reload();
    } catch (e) {
      setError(e instanceof ApiError && e.status === 409
        ? "This entry changed. Review the current checklist before trying again." : errorText(e));
      await reload();
    } finally {
      setSaving(false);
    }
  }
  return <>
    <ProjectMarkdown text={entry.text} toggle={writable ? toggle : undefined} disabled={saving} />
    {error && <p role="alert">{error}</p>}
  </>;
}

const formats = [
  { name: "Heading", icon: Heading2, prefix: "## ", placeholder: "Heading", line: true },
  { name: "Bold", icon: Bold, prefix: "**", suffix: "**", placeholder: "text", line: false },
  { name: "Bulleted list", icon: List, prefix: "- ", placeholder: "Item", line: true },
  { name: "Numbered list", icon: ListOrdered, prefix: "1. ", placeholder: "Item", line: true },
  { name: "Checklist", icon: ListChecks, prefix: "- [ ] ", placeholder: "Task", line: true },
  { name: "Inline code", icon: Code, prefix: "`", suffix: "`", placeholder: "code", line: false },
];

export function ProjectWritingField({ value, onChange, label }: {
  value: string; onChange: (value: string) => void; label: string;
}) {
  const [preview, setPreview] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  function apply(format: typeof formats[number]) {
    const field = input.current;
    if (!field) return;
    const start = format.line ? value.lastIndexOf("\n", field.selectionStart - 1) + 1 : field.selectionStart;
    const end = field.selectionEnd;
    const selection = value.slice(start, end) || format.placeholder;
    const inserted = format.line
      ? selection.split("\n").map((line, index) => (format.name === "Numbered list" ? (index + 1) + ". " : format.prefix) + line).join("\n")
      : format.prefix + selection + (format.suffix || "");
    const next = value.slice(0, start) + inserted + value.slice(end);
    if (next.length > projectTextLimit) return;
    // Set the selection during the toolbar gesture so a later frame cannot overwrite the user's next selection.
    flushSync(() => onChange(next));
    field.focus();
    field.setSelectionRange(start + format.prefix.length, start + inserted.length - (format.suffix?.length || 0));
  }
  return <div className="project-writing">
    <div className="project-writing-head"><label htmlFor="entry-text">{label}</label>
      <button type="button" aria-pressed={preview} onClick={() => setPreview(!preview)}>{preview ? "Continue writing" : "Preview"}</button></div>
    {preview ? <div className="project-writing-preview" aria-label="Entry preview">
      {value ? <ProjectMarkdown text={value} toggle={n => onChange(toggleItem(value, n))} /> : <p>Write something to preview it.</p>}
    </div> : <>
      <div role="group" className="project-writing-tools" aria-label="Format entry">
        {formats.map(format => <button type="button" key={format.name} aria-label={format.name} title={format.name}
          onMouseDown={e => e.preventDefault()} onClick={() => apply(format)}><format.icon size={16} aria-hidden="true" /></button>)}
      </div>
      <Textarea ref={input} autoFocus id="entry-text" rows={8} maxLength={projectTextLimit} required value={value} onChange={e => onChange(e.target.value)} />
    </>}
  </div>;
}
