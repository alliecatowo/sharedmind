"use client";

import { useId, useRef, useState } from "react";
import { BookOpen, FileUp, Download, LockKeyhole, Check, LoaderCircle } from "lucide-react";
import { api } from "@/lib/api";
import type { MemoryBank } from "@/lib/memories";
import { BankChoice } from "@/components/bank-choice";
import fieldNotebook from "../public/fictional-field-notebook.json";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  IMPORT_MAX_BYTES,
  IMPORT_MAX_SELECTED,
  parseMemoryImport,
  type ImportCandidate,
  type ImportFormat,
  type ImportResult,
} from "@/lib/memory-import";

type Review = ImportCandidate & {
  selected: boolean;
  originalText: string;
  key: string;
  saved?: "saved" | "duplicate";
};
const formats: [ImportFormat, string][] = [
  ["chatgpt", "ChatGPT conversation JSON"],
  ["claude", "Claude conversation JSON"],
  ["gemini", "Gemini Apps activity JSON"],
  ["text", "Text / Markdown"],
  ["json", "Neutral memory JSON"],
  ["csv", "Neutral memory CSV"],
];

type Destination =
  | { mode?: "library"; onSaved: () => void; banks?: MemoryBank[] }
  | { mode: "download"; triggerVariant?: "default" | "outline" };

export function MemoryImport(destination: Destination) {
  const localOnly = destination.mode === "download";
  const prefix = useId();
  const fileRef = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [bankId, setBankId] = useState("default");
  const [format, setFormat] = useState<ImportFormat>("chatgpt");
  const [confirmedGemini, setConfirmedGemini] = useState(false);
  const [items, setItems] = useState<Review[]>([]);
  const [current, setCurrent] = useState(0);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [result, setResult] = useState("");
  const [busy, setBusy] = useState(false);
  const [reviewed, setReviewed] = useState(false);
  const [fileName, setFileName] = useState("");
  const active = items[current];
  const selected = items.filter((v) => v.selected && !v.saved);
  const invalid = selected.some(
    (v) =>
      !v.title.trim() ||
      !v.text.trim() ||
      v.title.length > 100 ||
      v.text.length > 4000,
  );

  function reset() {
    setItems([]);
    setCurrent(0);
    setWarnings([]);
    setError("");
    setResult("");
    setReviewed(false);
    setFileName("");
    if (fileRef.current) fileRef.current.value = "";
  }
  function edit(id: string, update: Partial<Review>) {
    setItems((prev) =>
      prev.map((item) =>
        item.id === id
          ? {
              ...item,
              ...update,
              key:
                "text" in update || "title" in update
                  ? crypto.randomUUID()
                  : item.key,
            }
          : item,
      ),
    );
    setReviewed(false);
    setResult("");
  }
  function load(parsed: ImportResult, name: string) {
    setItems(parsed.candidates.map((candidate) => ({
      ...candidate, originalText: candidate.text, selected: false, key: crypto.randomUUID(),
    })));
    setWarnings(parsed.warnings);
    setFileName(name);
  }
  function openSample() {
    const name = "fictional-field-notebook.json";
    setFormat("chatgpt");
    load(parseMemoryImport(JSON.stringify(fieldNotebook), "chatgpt", name), name);
  }
  async function readFile(file?: File) {
    if (!file) return;
    reset();
    setBusy(true);
    try {
      if (file.size > IMPORT_MAX_BYTES)
        throw new Error(
          "Choose a file up to 10 MiB. For a larger export, locally copy a few chosen conversations into a smaller JSON or text file.",
        );
      if (/\.(zip|tgz|gz)$/i.test(file.name))
        throw new Error(
          "Extract the archive on your device, then choose its conversation JSON file. Archives are not uploaded or opened here.",
        );
      const parsed = parseMemoryImport(
        await file.text(),
        format,
        file.name,
        confirmedGemini,
      );
      load(parsed, file.name);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Unable to read this file.");
    } finally {
      setBusy(false);
    }
  }
  async function save() {
    if (
      !reviewed ||
      !selected.length ||
      selected.length > IMPORT_MAX_SELECTED ||
      invalid ||
      busy
    )
      return;
    if (destination.mode === "download") {
      const memories = selected.map(({ title, text }) => ({ title: title.trim(), text: text.trim() }));
      const bytes = new Blob([JSON.stringify({ memories }, null, 2) + "\n"], { type: "application/json" });
      const url = URL.createObjectURL(bytes);
      const link = document.createElement("a");
      link.href = url;
      link.download = "sharedmind-selected-notes.json";
      document.body.append(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setResult(`Prepared ${memories.length} selected ${memories.length === 1 ? "note" : "notes"} for download.`);
      setReviewed(false);
      return;
    }
    setBusy(true);
    setError("");
    let saved = 0,
      duplicates = 0;
    try {
      for (const item of selected) {
        const response = await api<{ deduplicated: boolean }>("/memories", {
          title: item.title.trim(),
          text: item.text.trim(),
          source: item.source,
          idempotencyKey: item.key,
          ...(bankId === "default" ? {} : { bankId: bankId === "unfiled" ? null : bankId }),
        });
        if (response.deduplicated) duplicates++;
        else saved++;
        setItems((prev) =>
          prev.map((v) =>
            v.id === item.id
              ? {
                  ...v,
                  selected: false,
                  saved: response.deduplicated ? "duplicate" : "saved",
                }
              : v,
          ),
        );
      }
      setReviewed(false);
    } catch (e) {
      setError(
        `${e instanceof Error ? e.message : "Unable to save."} Unsaved selections remain selected. You can retry.`,
      );
    } finally {
      if (saved || duplicates) {
        setResult(
          `${saved} saved privately${duplicates ? `; ${duplicates} already in your vault` : ""}.`,
        );
        destination.onSaved();
      }
      setBusy(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(value) => {
        if (!busy) {
          setOpen(value);
          if (!value) reset();
          else if (localOnly) openSample();
        }
      }}
    >
      <DialogTrigger asChild>
        <Button variant={localOnly ? destination.triggerVariant ?? "default" : "outline"}>
          {localOnly ? <BookOpen /> : <FileUp />}
          {localOnly ? "Try the browser notebook" : "Import memories"}
        </Button>
      </DialogTrigger>
      <DialogContent
        className="max-h-[94dvh] grid-cols-[minmax(0,1fr)] overflow-y-auto px-4 sm:max-w-5xl sm:px-6 [&>[data-slot=dialog-close]]:p-2"
        showCloseButton={!busy}
        onInteractOutside={(e) => {
          if (busy) e.preventDefault();
        }}
        onEscapeKeyDown={(e) => {
          if (busy) e.preventDefault();
        }}
      >
        <DialogHeader>
          <DialogTitle className="px-8 sm:pl-0">Choose what to remember</DialogTitle>
          <DialogDescription>
            {localOnly
              ? "Explore the fictional notebook or choose your own file. Review the original wording and download selected notes. The file and your edits stay in this browser tab."
              : "Read a file on this device, then select and edit individual excerpts. Only excerpts you explicitly save are sent to SharedMind, as private memories."}
          </DialogDescription>
        </DialogHeader>
        {!items.length ? (
          <div className="space-y-5">
            <div className="rounded-xl border bg-muted/40 p-4 text-sm text-muted-foreground">
              <p className="mb-2 flex items-center gap-2 font-medium text-foreground">
                <LockKeyhole className="size-4" />
                Your file stays on this device
              </p>
              <p>
                Up to 10 MiB; JSON, CSV, TXT, or Markdown. Extract ZIP files
                locally first. Larger files: copy only a few chosen
                conversations into a smaller file. No archive, attachments, or
                complete history is uploaded.
              </p>
            </div>
            <div className="space-y-2">
              <Label htmlFor={`${prefix}-format`}>File format</Label>
              <select
                id={`${prefix}-format`}
                className="h-10 w-full rounded-md border bg-background px-3 text-sm"
                value={format}
                disabled={busy}
                onChange={(e) => {
                  setFormat(e.target.value as ImportFormat);
                  setError("");
                }}
              >
                {formats.map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </div>
            <FormatHelp format={format} />
            {format === "gemini" && (
              <label className="flex items-start gap-3 text-sm">
                <input
                  type="checkbox"
                  className="mt-1 size-4 accent-primary"
                  checked={confirmedGemini}
                  onChange={(e) => setConfirmedGemini(e.target.checked)}
                />
                I confirm this is my Gemini Apps activity JSON from Google
                Takeout / My Activity.
              </label>
            )}
            <div className="space-y-2">
              <Label htmlFor={`${prefix}-file`}>Choose a file to preview</Label>
              <Input
                ref={fileRef}
                id={`${prefix}-file`}
                type="file"
                accept={
                  format === "text"
                    ? ".txt,.md,.markdown,text/plain,text/markdown"
                    : format === "csv"
                      ? ".csv,text/csv"
                      : ".json,application/json"
                }
                disabled={busy || (format === "gemini" && !confirmedGemini)}
                onChange={(e) => void readFile(e.target.files?.[0])}
              />
            </div>
            {busy && (
              <p role="status" className="flex items-center gap-2 text-sm">
                <LoaderCircle className="size-4 animate-spin" />
                Reading locally…
              </p>
            )}
          </div>
        ) : (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
              <p className="min-w-0 break-all">
                <span className="font-medium">{fileName}</span> · {items.length}{" "}
                excerpts
              </p>
              <Button variant="ghost" size="sm" disabled={busy} onClick={reset}>
                Choose another file
              </Button>
            </div>
            <p className="text-sm text-muted-foreground">
              Select the passages you want to keep. Check who said each one and edit its wording before you {localOnly ? "download" : "save"}.
            </p>
            {warnings.length > 0 && (
              <details className="rounded-lg border p-3 text-sm">
                <summary className="cursor-pointer font-medium">
                  Format notes ({warnings.length})
                </summary>
                <ul className="mt-2 list-disc space-y-2 pl-5 text-muted-foreground">
                  {warnings.map((w) => (
                    <li key={w}>{w}</li>
                  ))}
                </ul>
              </details>
            )}
            <div className="grid grid-cols-1 gap-4 md:grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)]">
              <div
                className="max-h-64 space-y-2 overflow-y-auto rounded-xl border p-2 md:max-h-[26rem]"
                aria-label="Available excerpts"
              >
                {items.map((item, index) => (
                  <div
                    key={item.id}
                    className={`flex items-start gap-2 rounded-lg border p-3 ${current === index ? "border-primary bg-primary/5" : "border-transparent"}`}
                  >
                    <input
                      type="checkbox"
                      className="mt-1 size-4 shrink-0 accent-primary"
                      aria-label={`Select excerpt ${index + 1}: ${item.title}`}
                      checked={item.selected}
                      disabled={
                        busy ||
                        Boolean(item.saved) ||
                        (!item.selected &&
                          selected.length >= IMPORT_MAX_SELECTED)
                      }
                      onChange={(e) => {
                        edit(item.id, { selected: e.target.checked });
                        setCurrent(index);
                      }}
                    />
                    <button
                      type="button"
                      className="min-w-0 flex-1 text-left"
                      onClick={() => setCurrent(index)}
                      aria-current={current === index ? "true" : undefined}
                    >
                      <span className="block text-xs text-muted-foreground">
                        {item.speaker}
                        {item.saved
                          ? ` · ${item.saved === "saved" ? "Saved privately" : "Already in vault"}`
                          : ""}
                      </span>
                      <span className="line-clamp-1 break-all text-sm font-medium">
                        {item.title}
                      </span>
                      <span className="mt-1 line-clamp-2 break-all text-xs text-muted-foreground">
                        {item.text}
                      </span>
                    </button>
                    {item.saved && (
                      <Check
                        className="size-4 shrink-0 text-primary"
                        aria-hidden="true"
                      />
                    )}
                  </div>
                ))}
              </div>
              {active && (
                <div className="min-w-0 space-y-3 rounded-xl border p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-sm font-medium">
                      Preview excerpt {current + 1}
                    </span>
                    <Badge variant="secondary">{active.speaker}</Badge>
                  </div>
                  <details className="rounded-lg border p-3 text-sm">
                    <summary className="cursor-pointer font-medium">Original wording</summary>
                    <p className="mt-2 whitespace-pre-wrap break-words">{active.originalText}</p>
                  </details>
                  <div className="space-y-2">
                    <Label htmlFor={`${prefix}-title`}>Memory title</Label>
                    <Input
                      id={`${prefix}-title`}
                      value={active.title}
                      maxLength={100}
                      disabled={busy || Boolean(active.saved)}
                      onChange={(e) =>
                        edit(active.id, { title: e.target.value })
                      }
                    />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor={`${prefix}-text`}>Memory text</Label>
                    <Textarea
                      id={`${prefix}-text`}
                      className="min-h-44 resize-y"
                      value={active.text}
                      maxLength={4000}
                      disabled={busy || Boolean(active.saved)}
                      onChange={(e) =>
                        edit(active.id, { text: e.target.value })
                      }
                    />
                    <p className="text-right text-xs text-muted-foreground">
                      {active.text.length} / 4,000 characters
                    </p>
                  </div>
                  <p className="break-all text-xs text-muted-foreground">
                    Source: {active.source.label}
                    <br />
                    {active.source.reference}
                    {active.source.capturedAt && (
                      <>
                        <br />
                        Captured: {active.source.capturedAt}
                      </>
                    )}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    Editing the text does not change its original source
                    reference.
                  </p>
                </div>
              )}
            </div>
            <div className="space-y-3 rounded-xl bg-muted/40 p-4">
              <p className="text-sm font-medium">
                {selected.length} selected · up to {IMPORT_MAX_SELECTED} per{" "}
                {localOnly ? "download" : "save"}
              </p>
              {destination.mode !== "download" && !!destination.banks?.length && <fieldset disabled={busy}>
                <BankChoice banks={destination.banks} value={bankId} label="Bank for new excerpts" withDefault onChange={id => {
                  setBankId(id); setReviewed(false);
                  setItems(previous => previous.map(item => item.saved ? item : { ...item, key: crypto.randomUUID() }));
                }} />
              </fieldset>}
              <label className="flex items-start gap-3 text-sm">
                <input
                  type="checkbox"
                  className="mt-1 size-4 shrink-0 accent-primary"
                  checked={reviewed}
                  disabled={busy || !selected.length}
                  onChange={(e) => setReviewed(e.target.checked)}
                />
                {localOnly ? "I reviewed the selected excerpts and want to download their current wording." : "I reviewed the selected excerpts and want to save their current wording as private memories."}
              </label>
              {invalid && (
                <p className="text-sm text-destructive">
                  Each selected excerpt needs a title and text.
                </p>
              )}
              <div className="flex flex-wrap items-center gap-3">
                <Button
                  disabled={!reviewed || !selected.length || invalid || busy}
                  onClick={() => void save()}
                >
                  {busy ? (
                    <LoaderCircle className="animate-spin" />
                  ) : localOnly ? <Download /> : <LockKeyhole />}
                  {localOnly ? `Download ${selected.length || "selected"} as JSON` : `Save ${selected.length || "selected"} privately`}
                </Button>
                <p className="text-xs text-muted-foreground">
                  {localOnly ? "The download contains only the selected titles and text." : "Sharing is a separate choice in your vault."}
                </p>
              </div>
            </div>
          </div>
        )}
        {error && (
          <p
            role="alert"
            className="rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive"
          >
            {error}
          </p>
        )}
        {result && (
          <p
            role="status"
            className="rounded-lg border border-primary/30 bg-primary/5 p-3 text-sm"
          >
            {result}
          </p>
        )}
      </DialogContent>
    </Dialog>
  );
}

function FormatHelp({ format }: { format: ImportFormat }) {
  const linkClass = "underline underline-offset-4";
  return (
    <div className="space-y-2 text-sm text-muted-foreground">
      {format === "chatgpt" && (
        <p>
          Request your{" "}
          <a
            className={linkClass}
            href="https://help.openai.com/en/articles/7260999-exporting-your-chatgpt-history-and-data"
            target="_blank"
            rel="noreferrer"
          >
            ChatGPT data export
          </a>{" "}
          in Settings → Data controls. Extract the download and choose
          conversations.json (or an individual conversation JSON array). Reads
          visible text messages from the active branch when available.
        </p>
      )}
      {format === "claude" && (
        <p>
          Use{" "}
          <a
            className={linkClass}
            href="https://support.claude.com/en/articles/9450526-export-your-claude-data"
            target="_blank"
            rel="noreferrer"
          >
            Claude Settings → Privacy → Export data
          </a>
          . Extract the download and choose conversations.json. Reads
          chat_messages with human or assistant text.
        </p>
      )}
      {format === "gemini" && (
        <p>
          In{" "}
          <a
            className={linkClass}
            href="https://support.google.com/gemini/answer/16920332?hl=en"
            target="_blank"
            rel="noreferrer"
          >
            Google Takeout, select My Activity → Gemini Apps
          </a>{" "}
          and choose JSON when available. Extract the archive. Only simple
          entries with Gemini/Bard product labels, title, and time are
          supported; other activity and HTML are excluded.
        </p>
      )}
      {format === "text" && (
        <p>
          Choose a TXT or Markdown file containing only the passages you want to
          review. Blank lines separate excerpts; Markdown headings become
          titles. Formatting is shown as plain text.
        </p>
      )}
      {format === "json" && (
        <p>
          Use an array like{" "}
          <code className="break-all">
            {
              '[{"title":"Food preference","text":"I prefer vegetarian meals."}]'
            }
          </code>
          , or an object with a memories array. Optional capturedAt must be an
          ISO timestamp. SharedMind vault, bank and library exports retain their memory references. Every selection is saved privately.
        </p>
      )}
      {format === "csv" && (
        <p>
          Use a header row with <code>title,text</code>; optional{" "}
          <code>capturedAt</code> is an ISO timestamp. Quote fields containing
          commas or newlines with double quotes. Formulas are treated as plain
          text.
        </p>
      )}
      {["chatgpt", "claude", "gemini"].includes(format) && (
        <p>
          Export layouts may change. If your file is unsupported, copy chosen
          passages into a text file instead.
        </p>
      )}
    </div>
  );
}
