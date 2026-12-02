"use strict";
const $ = (id) => document.getElementById(id);
const state = {
  account: "",
  snapshots: [],
  libraryAccount: null,
  offset: 0,
  mode: "recent",
  conversation: null,
  selectedVersion: null,
  selectedTitle: "",
  selectedProvider: null,
  reviewMode: false,
};
let archiveRequest = 0;
const evidenceRequests = new Map();
function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = String(text);
  if (className) node.className = className;
  return node;
}
function status(text, error = false, quiet = false) {
  $("status").classList.toggle("visually-hidden", quiet && !error);
  $("status").textContent = text;
  $("status").classList.toggle("error", error);
}
async function request(path, body, reviewToken) {
  const response = await fetch(path, {
    credentials: "same-origin",
    cache: "no-store",
    referrerPolicy: "no-referrer",
    ...(body
      ? {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...(reviewToken ? { "X-SharedMind-Review": reviewToken } : {}),
          },
          body: JSON.stringify(body),
        }
      : {}),
  });
  const data = await response.json();
  if (data.reviewExpired && body?.account === state.account)
    document.dispatchEvent(new Event("vault:review-expired"));
  if (data.staleReview)
    document.dispatchEvent(
      new CustomEvent("vault:stale-review", { detail: body }),
    );
  if (!response.ok) {
    const error = new Error(data.error || "Unable to read this local record.");
    error.staleReview = Boolean(data.staleReview);
    throw error;
  }
  return data;
}
function query(path, values) {
  return path + "?" + new URLSearchParams(values);
}
function scope() {
  return {
    account: state.account,
    alternates: $("alternates").checked ? "1" : "0",
    hidden: $("hidden-turns").checked ? "1" : "0",
  };
}
const providerNames = { chatgpt: "ChatGPT", claude: "Claude", "claude-code": "Claude Code", gemini: "Gemini", markdown: "Markdown" };
function providerName(value) { return providerNames[value] || value; }
function foldSources(fold) {
  document.querySelector(".reading-desk").classList.toggle("sources-folded", fold);
  $("source-list-toggle").setAttribute("aria-expanded", String(!fold));
  $("source-list-toggle").textContent = fold ? "Show list" : "Hide list";
}
function clearSourceSelection() {
  state.conversation = null;
  state.selectedVersion = null;
  state.selectedTitle = "";
  state.selectedProvider = null;
  resetReader();
  foldSources(false);
  document.dispatchEvent(new Event("vault:source-selected"));
}
function showScope() {
  const flags = [];
  if ($("alternates").checked) flags.push("alternate");
  if ($("hidden-turns").checked) flags.push("hidden");
  $("active-scope").textContent = flags.length ? " · " + flags.join(" + ") : "";
}
function resetReader() {
  evidenceRequests.set("evidence", (evidenceRequests.get("evidence") || 0) + 1);
  $("evidence-title").textContent = "Choose a source";
  $("reader-kind").textContent = "Source reader";
  $("evidence").replaceChildren(element("p", "Open a conversation from the source list or search for a passage.", "empty"));
}
function friendlyDate(value) {
  if (!value) return "Date unavailable";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleString();
}
function metadata(parent, entries) {
  const dl = element("dl", undefined, "metadata");
  entries.forEach(([name, value]) => {
    dl.append(element("dt", name), element("dd", value ?? "Unavailable"));
  });
  parent.append(dl);
}
function empty(message) {
  const box = element("div", undefined, "empty");
  box.append(element("p", message));
  $("results").replaceChildren(box);
}
function selected(button) {
  $("results")
    .querySelectorAll("button")
    .forEach((b) => b.removeAttribute("aria-current"));
  button.setAttribute("aria-current", "true");
}
function flags(row, parent) {
  parent.append(
    element("span", row.active ? "Active branch" : "Alternate branch", "pill"),
  );
  if (!row.visible)
    parent.append(element("span", "Hidden / structural", "pill"));
}
function resultButton(row, title, text, callback) {
  const button = element("button", undefined, "result");
  button.type = "button";
  const meta = element("span", undefined, "result-meta");
  meta.append(
    element("span", row.role || "Structural node"),
    element("span", friendlyDate(row.created_at)),
  );
  flags(row, meta);
  button.append(
    meta,
    element("span", title || "Untitled conversation", "result-title"),
  );
  if (text)
    button.append(
      element(
        "span",
        text.length > 350 ? text.slice(0, 350) + "…" : text,
        "result-preview",
      ),
    );
  button.addEventListener("click", () => {
    selected(button);
    callback();
  });
  return button;
}
function searchOption(value, label) {
  const option = element("option", label);
  option.value = value;
  return option;
}
function resetSearchFilters() {
  $("search-match").value = "all";
  for (const field of ["role", "provider", "snapshot", "from", "through"])
    $("search-" + field).value = "";
  $("search-through").min = "";
  $("search-from").max = "";
  $("alternates").checked = false;
  $("hidden-turns").checked = false;
  showScope();
}
function renderSnapshots() {
  const snapshots = state.snapshots.filter((s) => s.account === state.account);
  const providers = [...new Set(snapshots.map((item) => item.provider))].sort();
  $("search-provider").replaceChildren(searchOption("", "All providers"),
    ...providers.map((provider) => searchOption(provider, providerName(provider))));
  $("search-snapshot").replaceChildren(searchOption("", "Latest indexed versions"),
    ...snapshots.map((item) => searchOption(String(item.id),
      "#" + item.id + " · " + item.filename + " · " + friendlyDate(item.imported_at))));
  $("workspace-context").textContent = state.demoInterview && state.account === "Demo" ? "Fictional notebook" : state.account;
  $("snapshot-count").textContent = `${snapshots.length} in this account`;
  $("snapshots").replaceChildren(
    ...snapshots.map((snapshot) => {
      const card = element("article", undefined, "snapshot");
      const report = snapshot.report || {};
      card.append(element("h2", snapshot.filename));
      metadata(card, [
        ["Imported", friendlyDate(snapshot.imported_at)],
        ["Exact bytes", Number(snapshot.byte_size).toLocaleString()],
        ["Conversations indexed", report.conversations ?? 0],
        ["Nodes indexed", report.nodes ?? 0],
        [
          "Members indexed",
          `${report.indexed_members ?? 0} / ${report.members ?? 0}`,
        ],
        ["SHA-256", snapshot.sha256],
      ]);
      const details = element("details");
      details.append(
        element("summary", "Coverage and warnings"),
        element(
          "pre",
          JSON.stringify(
            {
              coverage: report.coverage || {},
              issues: report.issues || {},
              examples: report.examples || [],
            },
            null,
            2,
          ),
        ),
      );
      card.append(details);
      return card;
    }),
  );
}
async function recent(reset = false, openDemo = false) {
  const sequence = ++archiveRequest;
  const account = state.account;
  if (reset) state.offset = 0;
  state.mode = "recent";
  clearSourceSelection();
  const { conversations } = await request(
    query("/api/conversations", {
      account: state.account,
      limit: "30",
      offset: String(state.offset),
    }),
  );
  if (account !== state.account || sequence !== archiveRequest) return;
  state.libraryAccount = account;
  $("list-title").textContent = "Sources";
  $("list-note").textContent = state.offset || conversations.length === 30
    ? `Showing ${state.offset + 1}–${state.offset + conversations.length}`
    : `${conversations.length} ${conversations.length === 1 ? "source" : "sources"}`;
  $("paging").hidden = state.offset === 0 && conversations.length < 30;
  $("previous").disabled = state.offset === 0;
  $("next").disabled = conversations.length < 30;
  $("results").replaceChildren(
    ...conversations.map((row) => {
      const button = element("button", undefined, "result");
      button.type = "button";
      button.dataset.version = String(row.version);
      const meta = [providerName(row.provider)];
      if (row.updated_at) meta.push(friendlyDate(row.updated_at));
      button.append(element("span", row.title, "result-title"),
        element("span", meta.join(" · "), "result-preview"));
      button.addEventListener("click", () => run(() => openConversation(row.version)));
      return button;
    }),
  );
  if (!conversations.length)
    empty(
      "No indexed conversations in this account. Check snapshot coverage above.",
    );
  status("Local vault ready.", false, true);
  if (openDemo && state.demoInterview && state.account === "Demo") {
    const notebook = conversations.find((entry) => entry.conversation === "tideway");
    if (notebook) await openConversation(notebook.version);
  }
}
async function search() {
  const sequence = ++archiveRequest;
  const filters = { match: $("search-match").value };
  for (const [field, param] of [["from", "from_date"], ["through", "through_date"],
    ["role", "role"], ["provider", "provider"], ["snapshot", "at_snapshot"]]) {
    const value = $("search-" + field).value;
    if (value) filters[param] = value;
  }
  const account = state.account;
  state.mode = "search";
  clearSourceSelection();
  $("paging").hidden = true;
  let results;
  try {
    ({ results } = await request(query("/api/search", { ...scope(), ...filters, q: $("query").value })));
  } catch (error) {
    if (sequence !== archiveRequest || account !== state.account) return;
    empty("Change the search or filters and try again.");
    $("list-note").textContent = "";
    throw error;
  }
  if (account !== state.account || sequence !== archiveRequest) return;
  state.libraryAccount = account;
  $("list-title").textContent = "Search results";
  $("list-note").textContent =
    `${results.length} matches shown · up to 50 · ${filters.at_snapshot ? "as of import #" + filters.at_snapshot : "latest versions"}`;
  $("results").replaceChildren(
    ...results.map((row) =>
      resultButton(row, row.title, row.excerpt, () =>
        run(() => evidence(row.ref)),
      ),
    ),
  );
  if (!results.length)
    empty(
      "No matching indexed text in this scope. Try fewer words, include alternate or hidden turns, or check snapshot coverage.",
    );
  status("Search complete. Select a result to inspect its original turn.");
}
async function openConversation(version) {
  const sequence = ++archiveRequest;
  const account = state.account;
  const { conversation } = await request(
    query("/api/conversation", {
      account: state.account,
      version: String(version),
    }),
  );
  if (account !== state.account || sequence !== archiveRequest) return;
  state.conversation = conversation;
  state.selectedVersion = version;
  state.selectedTitle = conversation.title;
  state.selectedProvider = conversation.provider;
  document.dispatchEvent(new Event("vault:source-selected"));
  state.mode = "conversation";
  foldSources(true);
  for (const item of $("results").querySelectorAll("[data-version]")) {
    if (item.dataset.version === String(version)) item.setAttribute("aria-current", "true");
    else item.removeAttribute("aria-current");
  }
  renderConversation();
  status(
    "Conversation opened. Select a turn to inspect its full source evidence.", false, true,
  );
}
function renderConversation(returnToRef) {
  const conversation = state.conversation;
  if (!conversation) return;
  const nodes = conversation.nodes.filter(
    (row) =>
      ($("alternates").checked || row.active) &&
      ($("hidden-turns").checked || row.visible),
  );
  evidenceRequests.set("evidence", (evidenceRequests.get("evidence") || 0) + 1);
  $("evidence-title").textContent = conversation.title;
  $("reader-kind").textContent = providerName(conversation.provider) + " / Conversation";
  const reading = element("div", undefined, "transcript");
  const count = element("span", `${nodes.length} / ${conversation.nodes.length} turns`, "turn-count");
  count.id = "transcript-count";
  const toolbar = element("div", undefined, "transcript-bar");
  const compare = element("button", "Compare imports", "reader-action");
  compare.type = "button";
  compare.addEventListener("click", () => run(() => window.localChanges.open()));
  toolbar.append(count, compare);
  const isSample = state.demoInterview && state.account === "Demo" && conversation.conversation === "tideway";
  if (isSample) {
    const plate = element("img", undefined, "field-plate");
    plate.src = "/tideway.webp";
    plate.alt = "An illustrated footbridge in the fictional Tideway field notebook";
    reading.append(plate);
  }
  reading.append(toolbar);
  const turns = element("div", undefined, "transcript-turns");
  reading.append(turns);
  if (!nodes.length) turns.append(element("p", "No turns in this scope. Adjust Search filters to see additional branches or hidden records.", "empty"));
  let shown = 0;
  const more = element("button", "Show more turns", "quiet");
  more.type = "button";
  function appendPage() {
    for (const row of nodes.slice(shown, shown + 32)) {
      const item = element("article", undefined, "transcript-turn");
      const meta = element("div", undefined, "turn-byline");
      const who = row.role === "user" ? "You" : row.role === "assistant" ? "Assistant" : row.role || "Structural record";
      meta.append(element("strong", who));
      if (row.created_at) meta.append(element("span", friendlyDate(row.created_at)));
      if (!row.active || !row.visible) meta.append(element("span", !row.active ? "Alternate branch" : "Hidden turn"));
      const content = row.text || "No indexed text.";
      const passage = element("p", content.length > 900 ? content.slice(0, 900) + "…" : content, "reading-passage");
      passage.dir = "auto";
      const open = element("button", "Inspect turn", "reader-action");
      open.type = "button";
      open.dataset.turn = row.ref;
      open.setAttribute("aria-label", "Inspect turn · " + (row.role || "structural") + " · " + row.node);
      open.addEventListener("click", () => run(() => evidence(row.ref)));
      item.append(meta, passage, open);
      turns.append(item);
    }
    shown += 32;
    more.hidden = shown >= nodes.length;
  }
  more.addEventListener("click", appendPage);
  appendPage();
  if (returnToRef) {
    const index = nodes.findIndex((row) => row.ref === returnToRef);
    while (shown <= index) appendPage();
  }
  reading.append(more);
  $("evidence").replaceChildren(reading);
  if (returnToRef) {
    Array.from(turns.querySelectorAll("button")).find((button) => button.dataset.turn === returnToRef)?.focus();
  }
}
async function evidence(ref, target = "evidence") {
  const account = state.account;
  const navigation = target === "evidence" ? ++archiveRequest : undefined;
  const targetNode = $(target),
    sequence = (evidenceRequests.get(target) || 0) + 1;
  evidenceRequests.set(target, sequence);
  const { evidence: record } = await request(
    query("/api/evidence", { ref, account }),
  );
  if (
    account !== state.account ||
    !targetNode ||
    $(target) !== targetNode ||
    evidenceRequests.get(target) !== sequence ||
    (navigation !== undefined && archiveRequest !== navigation)
  )
    return;
  if (target === "evidence") {
    $("evidence-title").textContent = record.title || "Source turn";
    $("reader-kind").textContent = providerName(record.provider) + " / Original turn";
    foldSources(true);
  }
  state.selectedVersion = record.version;
  state.selectedTitle = record.title;
  state.selectedProvider = record.provider;
  document.dispatchEvent(new Event("vault:source-selected"));
  const content = element("div", undefined, "evidence-content"),
    tags = element("div", undefined, "result-meta");
  if (target === "evidence" && state.conversation?.id === record.version) {
    const back = element("button", "← Back to transcript", "reader-action");
    back.type = "button";
    back.addEventListener("click", () => renderConversation(ref));
    content.append(back);
  }
  flags(record, tags);
  content.append(tags);
  const body = element("div", undefined, "turn-text");
  const codeSession = record.provider === "claude-code";
  const text =
    record.body ||
    (codeSession
      ? "This structural record has no indexed conversation text."
      : "[No supported searchable text in this node. Inspect the original mapping node below.]");
  body.textContent = text.slice(0, 200000);
  content.append(body);
  if (text.length > 200000) {
    const show = element("button", "Show complete turn", "quiet");
    show.type = "button";
    show.addEventListener("click", () => {
      body.textContent = text;
      show.remove();
    });
    content.append(
      element(
        "p",
        "Long turn: initially showing the first 200,000 characters.",
        "limit-note",
      ),
      show,
    );
  }
  metadata(content, [
    ["Speaker", record.speaker],
    ["Created", friendlyDate(record.created_at)],
    ["Node ID", record.node],
    ["Message ID", record.provider_message],
    ["Parent", record.parent],
    ["Children", (record.children || []).join(", ") || "None"],
    ...(codeSession ? [["Transcript line", record.raw?.line], ["Byte offset", record.raw?.byte_offset], ["Record bytes", record.raw?.byte_length]] : []),
    [
      "Attachment refs",
      (record.attachments || []).join(", ") || "None indexed",
    ],
  ]);
  const source = element("div", undefined, "source-ref"),
    label = element("label", "Stable local source reference"),
    input = element("input");
  input.id = `${target}-source-reference`;
  input.readOnly = true;
  input.value = record.ref;
  label.htmlFor = input.id;
  const copy = element("button", "Copy reference", "quiet");
  copy.type = "button";
  copy.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(record.ref);
      status("Source reference copied.");
    } catch {
      input.focus();
      input.select();
      status("Select and copy the source reference above.");
    }
  });
  source.append(label, input, copy);
  content.append(source);
  const sourceList = element("ul", undefined, "source-list");
  (record.sources || []).forEach((item) =>
    sourceList.append(
      element(
        "li",
        `Snapshot ${item.snapshot} · ${item.member}${codeSession ? "" : ` · conversation offset ${item.conversation_offset}`}`,
      ),
    ),
  );
  content.append(element("h3", "Original archive locations"), sourceList);
  const details = element("details", undefined, "raw");
  details.append(element("summary", "Original mapping node (plain JSON)"));
  let rendered = false;
  details.addEventListener("toggle", () => {
    if (details.open && !rendered) {
      details.append(element("pre", JSON.stringify(record.raw, null, 2)));
      rendered = true;
    }
  });
  content.append(details);
  const branch = element(
    "button",
    record.provider === "markdown"
      ? "Open this note"
      : "View this conversation’s branches",
    "quiet",
  );
  branch.type = "button";
  branch.addEventListener("click", () => {
    showView("archive");
    run(() => openConversation(record.version));
  });
  content.append(branch);
  if (
    state.reviewMode &&
    target === "evidence" &&
    record.provider !== "markdown"
  ) {
    const compile = element(
      "button",
      "Review candidates from this conversation",
      "quiet",
    );
    compile.type = "button";
    compile.addEventListener("click", () => showView("review"));
    content.append(compile);
  }
  const curationHost = element("div");
  content.insertBefore(curationHost, content.querySelector(".metadata"));
  $(target).replaceChildren(content);
  document.dispatchEvent(
    new CustomEvent("vault:evidence", {
      detail: { record, host: curationHost, account },
    }),
  );
  status(
    "Source evidence opened. Imported content is displayed as plain text.",
  );
}
async function run(action) {
  try {
    await action();
  } catch (error) {
    status(error.message || "Unable to open this local view.", true);
  }
}
async function initialize() {
  const secret = location.hash.slice(1);
  history.replaceState(null, "", location.pathname);
  if (secret) await request("/session", { secret });
  const [{ snapshots }, capabilities] = await Promise.all([
    request("/api/snapshots"),
    request("/api/capabilities"),
  ]);
  state.reviewMode = capabilities.reviewMode;
  state.appleBankAsk = capabilities.appleBankAsk;
  state.demoInterview = capabilities.demoInterview;
  state.appleImageText = capabilities.appleImageText;
  state.localBankConnections = capabilities.localBankConnections;
  state.snapshots = snapshots;
  const accounts = [...new Set(snapshots.map((row) => row.account))];
  $("account").replaceChildren(
    ...accounts.map((account) => {
      const option = element("option", account);
      option.value = account;
      return option;
    }),
  );
  $("workspace").hidden = false;
  if (!accounts.length) {
    status(
      "This vault has no snapshots. Close this viewer and import an export with the local command first.",
    );
    empty("No source snapshots imported yet.");
    return;
  }
  state.account = accounts[0];
  renderSnapshots();
  document.dispatchEvent(new Event("vault:ready"));
  await recent(true, true);
}
$("search-form").addEventListener("submit", (event) => {
  event.preventDefault();
  run(search);
});
$("search-from").addEventListener("input", () => { $("search-through").min = $("search-from").value; });
$("search-through").addEventListener("input", () => { $("search-from").max = $("search-through").value; });
$("reset-search-filters").addEventListener("click", () => {
  resetSearchFilters();
  if ($("query").value.trim()) run(search);
  else if (state.mode === "conversation") renderConversation();
});
$("account").addEventListener("change", () => {
  ++archiveRequest;
  state.account = $("account").value;
  state.libraryAccount = null;
  $("query").value = "";
  resetSearchFilters();
  foldSources(false);
  state.conversation = null;
  state.selectedVersion = null;
  state.selectedTitle = "";
  state.selectedProvider = null;
  $("results").replaceChildren(
    element("p", "Open this account’s recent conversations.", "empty"),
  );
  renderSnapshots();
  resetReader();
  document.dispatchEvent(new Event("vault:account"));
  if (!$("archive-view").hidden) run(() => recent(true));
});
function showView(view) {
  const reviewing = view === "review";
  document.body.classList.toggle("reviewing-view", reviewing);
  $("workspace-title").textContent = reviewing ? "Review and banks" : "Source archive";
  if (reviewing) status(`Review candidates for ${state.account}.`, false, true);
  $("archive-view").hidden = reviewing;
  $("review-view").hidden = !reviewing;
  $("archive-controls").hidden = reviewing;
  for (const id of ["search-form", "archive-scope", "archive-scope-note"])
    $(id).hidden = reviewing;
  document.querySelector(".controls").classList.toggle("reviewing", reviewing);
  $("archive-tab").setAttribute("aria-pressed", String(!reviewing));
  $("review-tab").setAttribute("aria-pressed", String(reviewing));
  document.dispatchEvent(new CustomEvent("vault:view", { detail: view }));
  if (!reviewing && state.libraryAccount !== state.account) run(() => recent(true));
}
$("archive-tab").addEventListener("click", () => showView("archive"));
$("review-tab").addEventListener("click", () => showView("review"));
$("source-list-toggle").addEventListener("click", () => {
  foldSources($("source-list-toggle").getAttribute("aria-expanded") === "true");
});
$("recent").addEventListener("click", () => run(() => recent(true)));
$("previous").addEventListener("click", () => {
  state.offset = Math.max(0, state.offset - 30);
  run(() => recent());
});
$("next").addEventListener("click", () => {
  state.offset += 30;
  run(() => recent());
});
for (const id of ["alternates", "hidden-turns"])
  $(id).addEventListener("change", () => {
    showScope();
    if (state.mode === "conversation") renderConversation();
    else if (state.mode === "search") run(search);
  });
$("mobile-tools").addEventListener("click", () => {
  showView("archive");
  const first = $("archive-utilities").querySelector("summary");
  first.focus();
  first.scrollIntoView({block: "start"});
});
for (const item of document.querySelectorAll("[data-open-tool]")) {
  item.addEventListener("click", () => {
    showView("archive");
    const tool = $(item.dataset.openTool);
    tool.open = true;
    tool.querySelector("summary").focus();
    tool.scrollIntoView({block: "start"});
  });
}
$("theme").addEventListener("click", () => {
  document.documentElement.dataset.theme =
    document.documentElement.dataset.theme === "dark" ? "light" : "dark";
});
if (matchMedia("(prefers-color-scheme: dark)").matches)
  document.documentElement.dataset.theme = "dark";
window.localVault = {
  state,
  request,
  query,
  element,
  status,
  run,
  evidence,
  showView,
  openConversation,
};
run(initialize);
