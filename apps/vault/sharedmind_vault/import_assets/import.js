"use strict";

const form = document.querySelector("#import-form");
const provider = document.querySelector("#provider");
const picker = document.querySelector("#exports");
const confirm = document.querySelector("#confirm");
const cancel = document.querySelector("#cancel");
const selection = document.querySelector("#selection");
const mixedPanel = document.querySelector("#mixed-panel");
const mixed = document.querySelector("#allow-mixed");
const notice = document.querySelector("#session-status");
const summary = document.querySelector("#batch-status");
const list = document.querySelector("#file-list");
const terminal = new Set(["complete", "error", "cancelled"]);
const sleep = (milliseconds) =>
  new Promise((resolve) => setTimeout(resolve, milliseconds));

let configuration;
let files = [];
let rows = [];
let tickets = [];
let active = null;
let stopped = false;
let running = false;

async function json(path, options) {
  const response = await fetch(path, {
    cache: "no-store",
    credentials: "same-origin",
    ...options,
  });
  const body = await response.json();
  if (!response.ok)
    throw new Error(body.error || "The local request did not complete.");
  return body;
}

function post(path, body) {
  return json(
    path,
    body === undefined
      ? { method: "POST" }
      : {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        },
  );
}

function sizeLabel(bytes) {
  return bytes >= 1048576
    ? `${(bytes / 1048576).toFixed(1)} MiB`
    : `${Math.ceil(bytes / 1024)} KiB`;
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

function fileRow(file) {
  const item = element("li");
  const progress = element("progress");
  progress.max = file.size;
  progress.value = 0;
  progress.hidden = true;
  progress.setAttribute("aria-label", `Transfer progress for ${file.name}`);
  const status = element("p", "file-status");
  item.append(
    element("p", "file-title", file.name),
    element("p", "file-size", sizeLabel(file.size)),
    progress,
    status,
  );
  list.append(item);
  return { item, progress, status };
}

function syncSelection() {
  const markdown = provider.value === "markdown";
  const codeSession = provider.value === "claude-code";
  picker.accept = markdown
    ? ".md,.zip,text/markdown,application/zip"
    : codeSession ? ".jsonl" : ".zip,.json,application/zip,application/json";
  document.querySelector("#markdown-help").hidden = !markdown;
  document.querySelector("#claude-code-help").hidden = !codeSession;
  files = Array.from(picker.files || []);
  mixed.checked = false;
  mixedPanel.hidden =
    provider.value !== "gemini" ||
    !files.some((file) => /\.zip$/i.test(file.name));
  list.replaceChildren();
  rows = files.map(fileRow);
  const allowed = markdown ? /\.(zip|md)$/i : codeSession ? /\.jsonl$/i : /\.(zip|json)$/i;
  const invalid = files.some(
    (file) =>
      file.size === 0 ||
      file.size > configuration.maxBytes ||
      !allowed.test(file.name),
  );
  const tooMany = files.length > configuration.maxFiles;
  confirm.disabled =
    !provider.value || files.length === 0 || invalid || tooMany;
  confirm.textContent =
    files.length === 1
      ? "Import 1 file"
      : files.length
        ? `Import ${files.length} files`
        : "Import files";
  summary.textContent = invalid
    ? `Choose nonempty ${markdown ? "Markdown or notes ZIP" : codeSession ? "Claude Code session .jsonl" : "ZIP or JSON"} files within the size limit.`
    : tooMany
      ? "Choose fewer files."
      : "";
  document.querySelector("#limits").textContent =
    `Choose up to ${configuration.maxFiles} files, up to ${Math.floor(configuration.maxBytes / 1048576)} MiB each.${markdown ? ` Each indexed note is limited to ${Math.floor(configuration.markdownMaxNoteBytes / 1048576)} MiB; larger originals remain captured.` : codeSession ? ` Session indexing is limited to ${Math.floor(configuration.claudeCodeMaxIndexBytes / 1048576)} MiB per file. Larger originals remain captured.` : ""}`;
}

function setStatus(row, text, state = "") {
  row.status.textContent = text;
  row.status.dataset.state = state;
}

function describeReceipt(row, receipt) {
  const report = receipt.report;
  const banner = receipt.already_imported
    ? "Already imported"
    : "Saved to Vault";
  const visible = report.coverage?.claude_code_visible_turns ?? 0;
  const structural = report.coverage?.claude_code_structural_turns ?? 0;
  setStatus(
    row,
    receipt.provider === "claude-code"
      ? `${banner}. Snapshot ${receipt.snapshot}. ${report.conversations} indexed ${report.conversations === 1 ? "session" : "sessions"}, ${visible} visible ${visible === 1 ? "turn" : "turns"}, ${structural} structural ${structural === 1 ? "record" : "records"}.`
      : `${banner}. Snapshot ${receipt.snapshot}. ${report.conversations} ${receipt.provider === "markdown" ? "notes" : "conversations"}, ${report.nodes} ${receipt.provider === "markdown" ? "source records" : "turns"}.`,
    "complete",
  );
  const details = element("details");
  details.append(element("summary", "", "Index coverage"));
  const facts = element("ul");
  const coverage = [
    `${report.fully_parsed_members ?? report.indexed_members ?? 0} files fully parsed of ${report.members ?? 1} captured`,
    `${report.new_conversation_versions ?? 0} new ${receipt.provider === "markdown" ? "note" : "conversation"} versions`,
  ];
  for (const [reason, count] of Object.entries(report.issues || {}))
    coverage.push(`${reason.replaceAll("_", " ")} (${count})`);
  for (const fact of coverage) facts.append(element("li", "", fact));
  details.append(facts);
  row.item.append(details);
}

async function reconcile(ticket) {
  let failed = 0;
  const deadline = Date.now() + 310000;
  while (Date.now() < deadline) {
    try {
      const job = await json(`/api/status/${ticket.id}`);
      if (terminal.has(job.phase)) return job;
      if (job.phase === "planned")
        return {
          phase: "error",
          error:
            "The transfer did not start. Select the file and confirm again.",
        };
      failed = 0;
    } catch {
      failed += 1;
      if (failed >= 3) break;
    }
    await sleep(500);
  }
  return {
    phase: "error",
    error:
      "Connection lost. Check your Vault snapshots for this file before retrying.",
  };
}

function send(file, ticket, row) {
  return new Promise((resolve) => {
    const xhr = new XMLHttpRequest();
    active = { xhr, ticket, row };
    xhr.open("POST", `/api/upload/${ticket.id}`);
    xhr.responseType = "json";
    xhr.timeout = 310000;
    xhr.setRequestHeader("Content-Type", "application/octet-stream");
    row.progress.hidden = false;
    setStatus(row, "Transferring file to the local Vault…");
    xhr.upload.onprogress = (event) => {
      row.progress.value = event.loaded;
      if (event.lengthComputable)
        setStatus(
          row,
          `Transferring ${sizeLabel(event.loaded)} of ${sizeLabel(file.size)}…`,
        );
    };
    xhr.upload.onload = () => {
      row.progress.removeAttribute("value");
      setStatus(row, "Indexing the encrypted snapshot…");
    };
    xhr.onload = () => {
      if (xhr.response && terminal.has(xhr.response.phase))
        resolve(xhr.response);
      else if (xhr.status === 409) resolve(reconcile(ticket));
      else
        resolve({
          phase: "error",
          error:
            xhr.response?.error ||
            "The local transfer did not complete. Check Vault snapshots before retrying.",
        });
    };
    xhr.onerror =
      xhr.onabort =
      xhr.ontimeout =
        () => resolve(reconcile(ticket));
    xhr.send(file);
  });
}

cancel.addEventListener("click", async () => {
  stopped = true;
  cancel.disabled = true;
  const task = active;
  summary.textContent = "Cancelling unfinished files…";
  await Promise.allSettled(
    tickets.map(async (ticket) => {
      const job = await post(`/api/cancel/${ticket.id}`);
      if (task?.ticket.id !== ticket.id) return;
      if (job.phase === "receiving") task.xhr.abort();
      if (job.phase === "committing")
        setStatus(task.row, "Finishing the Vault save…");
    }),
  );
});

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (running || confirm.disabled) return;
  running = true;
  stopped = false;
  tickets = [];
  selection.disabled = true;
  confirm.disabled = true;
  cancel.disabled = false;
  cancel.hidden = false;
  summary.textContent = "Confirming the selected files…";
  list.replaceChildren();
  rows = files.map(fileRow);
  let completed = 0;
  try {
    const plan = await post("/api/confirm", {
      provider: provider.value,
      allowMixed: provider.value === "gemini" && mixed.checked,
      files: files.map((file) => ({ name: file.name, size: file.size })),
    });
    tickets = plan.files;
    for (let i = 0; i < files.length; i += 1) {
      if (stopped) {
        setStatus(rows[i], "Cancelled before upload.", "cancelled");
        continue;
      }
      const row = rows[i];
      const job = await send(files[i], tickets[i], row);
      active = null;
      row.progress.hidden = true;
      if (job.phase === "complete") {
        completed += 1;
        describeReceipt(row, job.receipt);
      } else {
        setStatus(
          row,
          job.error || "Cancelled. This file was not saved.",
          job.phase,
        );
      }
    }
    summary.textContent = `${completed} of ${files.length} files are saved in this Vault.`;
  } catch (error) {
    summary.textContent =
      error.message ||
      "The local import did not complete. Check Vault snapshots.";
  } finally {
    selection.disabled = false;
    confirm.disabled = false;
    cancel.hidden = true;
    running = false;
  }
});

provider.addEventListener("change", syncSelection);
picker.addEventListener("change", syncSelection);

async function unlock() {
  const secret = location.hash.slice(1);
  history.replaceState(null, "", "/");
  try {
    if (secret) await post("/session", { secret });
    configuration = await json("/api/config");
    document.querySelector("#account").textContent = configuration.account;
    document.querySelector("#limits").textContent =
      `Choose up to ${configuration.maxFiles} ZIP or JSON files, up to ${Math.floor(configuration.maxBytes / 1048576)} MiB each.`;
    notice.textContent = "";
    form.hidden = false;
    syncSelection();
  } catch {
    notice.textContent =
      "This import session is locked. Open the private link from the terminal or restart the import command.";
  }
}

void unlock();
