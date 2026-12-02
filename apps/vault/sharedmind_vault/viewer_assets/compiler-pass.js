"use strict";
(() => {
  const { state, element, query, request: read } = window.localVault;
  const local = window.localReview;
  const $ = (name) => document.getElementById(`compiler-pass-${name}`);
  const reasons = {
    proposed: "Pending suggestions",
    already_proposed: "Already proposed",
    already_checked: "Already checked",
    covered_by_english_rules: "Covered by existing rules",
    source_forgotten: "Source removed before review",
    version_changed: "Conversation version changed",
    model_abstained: "Model found no suitable passage",
    model_skipped: "Model could not check this turn",
    invalid_selection: "Model reply did not identify a valid passage",
    selection_lacks_self_attribution: "Selected passage did not describe its author",
    no_supported_self_attribution: "No supported first-person statement",
    uncertain_context: "Uncertain or hypothetical text",
    excluded_context: "Context outside the suggestion rules",
    structured_or_quoted: "Structured text or a quote",
    turn_too_long: "Turn exceeds the local model limit",
    turn_outside_sentence_limits: "Turn exceeds the sentence limits",
    no_text: "No source wording",
    invalid_text: "Unsupported text controls",
  };
  const selected = new Map();
  const PAGE = 10;
  let generation = 0,
    granted = false,
    working = false,
    processing = false,
    intent = null,
    plan = null,
    saved = null,
    page = 0,
    choicesLoading = false,
    moreChoices = false;

  const say = (text) => { $("status").textContent = text; };
  const request = (action, fields = {}) =>
    local.mutation("/api/review/compiler-pass", { action, ...fields });

  function render() {
    const enabled = granted && local.permitted(), active = saved?.state === "ready";
    const subset = $("scope").value === "selected";
    $("panel").hidden = !state.reviewMode;
    $("open").hidden = !enabled || !state.appleBankAsk;
    $("workspace").hidden = !enabled;
    $("permission").hidden = enabled && state.appleBankAsk;
    $("permission").textContent = !enabled
      ? "Enable editing for this account first."
      : "New suggestion batches need a Mac with the on-device model available.";
    $("plan").hidden = active || !state.appleBankAsk;
    $("pick").hidden = !subset;
    $("newer").disabled = working || choicesLoading || page === 0;
    $("older").disabled = working || choicesLoading || !moreChoices;
    for (const option of $("available").querySelectorAll("input")) {
      option.checked = selected.has(Number(option.value));
      option.disabled = working || (!option.checked && selected.size >= 20);
    }
    const openConversation = state.selectedVersion &&
      !["markdown", "claude-code"].includes(state.selectedProvider);
    $("add").disabled = working || !openConversation ||
      selected.has(state.selectedVersion) || selected.size >= 20;
    $("preview").disabled = working || (subset && !selected.size);
    for (const control of ["scope", "conversations", "turns"]) $(control).disabled = working;
    $("confirm").hidden = !plan || active;
    $("start").disabled = working || !plan?.turns;
    $("progress").hidden = !saved;
    $("resume").hidden = !active || processing || !state.appleBankAsk;
    $("resume").disabled = working;
    $("pause").hidden = !active || !processing;
    $("pause").disabled = Boolean(intent);
    $("cancel").hidden = !active;
    $("cancel").disabled = (working && !processing) || intent === "cancel";
    if (saved) {
      $("heading").textContent = saved.state === "cancelled" ? "Pass cancelled" :
        saved.state === "complete" ? "Pass complete" : "Pass progress";
      $("meter").max = saved.planned;
      $("meter").value = saved.checked;
      $("method").textContent = `Apple on-device model · ${saved.method}`;
      $("count").textContent = `${saved.checked} of ${saved.planned} turns checked across ${saved.conversations} ${saved.conversations === 1 ? "conversation" : "conversations"}.`;
      const outcome = Object.entries(saved.counts).map(([reason, count]) =>
        element("li", `${reasons[reason] || reason.replaceAll("_", " ")} · ${count}`),
      );
      if (saved.failures) outcome.push(element("li", `Batch failures · ${saved.failures}`));
      $("reasons").replaceChildren(...outcome);
    } else {
      $("reasons").replaceChildren();
      $("count").textContent = "";
      $("method").textContent = "";
    }
  }

  function selectionList() {
    $("selected").replaceChildren(...Array.from(selected, ([version, title]) => {
      const line = element("li");
      const remove = element("button", "Remove", "quiet");
      remove.type = "button";
      remove.setAttribute("aria-label", `Remove ${title}`);
      remove.disabled = working;
      remove.addEventListener("click", () => {
        selected.delete(version);
        invalidatePreview();
        $("add").focus();
      });
      line.append(element("span", title), remove);
      return line;
    }));
  }

  function invalidatePreview() {
    plan = null;
    say("");
    selectionList();
    render();
  }

  async function choices(offset) {
    if (choicesLoading || !local.permitted()) return;
    const account = state.account, epoch = generation;
    choicesLoading = true;
    $("page-note").textContent = "Loading current conversations…";
    render();
    try {
      const result = await read(query("/api/conversations", { account, limit: PAGE + 1, offset }));
      if (epoch !== generation || !local.permitted()) return;
      page = offset;
      moreChoices = result.conversations.length > PAGE;
      const rows = result.conversations.slice(0, PAGE)
        .filter(({ provider }) => !["markdown", "claude-code"].includes(provider));
      $("available").replaceChildren(...rows.map(({ version, title }) => {
        const row = element("li"), label = element("label"), checkbox = element("input");
        const name = title || "Untitled conversation";
        checkbox.type = "checkbox";
        checkbox.value = version;
        checkbox.addEventListener("change", () => {
          if (checkbox.checked) selected.set(version, name);
          else selected.delete(version);
          invalidatePreview();
        });
        label.append(checkbox, element("span", name));
        row.append(label);
        return row;
      }));
      $("page-note").textContent = rows.length
        ? `Conversation page ${offset / PAGE + 1}`
        : "No supported conversations on this page.";
    } catch (error) {
      if (epoch === generation) $("page-note").textContent = error.message;
    } finally {
      if (epoch === generation) {
        choicesLoading = false;
        render();
      }
    }
  }

  async function perform(work) {
    if (working || !local.permitted()) return;
    const epoch = generation;
    const current = () => epoch === generation && local.permitted();
    working = true;
    selectionList();
    render();
    try {
      await work(current);
    } catch (error) {
      if (current()) {
        say(`${error.message} Saved progress can be reopened in this account.`);
      }
    } finally {
      if (epoch === generation) {
        working = processing = false;
        intent = null;
        selectionList();
        render();
      }
    }
  }

  async function reload(current) {
    const { passes } = await request("list");
    if (!current()) return;
    saved = passes[0] || null;
    if (saved?.state === "ready") say("Resume this account’s saved pass when you’re ready.");
  }

  async function cancel(current) {
    const { pass } = await request("cancel", { id: saved.id, revision: saved.revision });
    if (!current()) return;
    saved = pass;
    say(pass.state === "cancelled"
      ? "Remaining turns cancelled. Existing suggestions are still in Candidate previews."
      : pass.state === "complete" ? "This pass already finished."
      : "This pass changed. Choose Cancel remaining turns again to confirm.");
  }

  async function runBatches(current) {
    processing = true;
    while (current() && saved.state === "ready" && !intent) {
      const previous = saved.revision;
      say(`Checking up to five turns on this Mac. ${saved.checked} of ${saved.planned} finished.`);
      render();
      const { pass } = await request("batch", { id: saved.id, revision: previous });
      if (!current()) return;
      saved = pass;
      if (pass.issue || pass.revision === previous) break;
    }
    if (!current()) return;
    processing = false;
    if (intent === "cancel" && saved.state === "ready") await cancel(current);
    else if (saved.state === "complete") say("Pass complete. Open Candidate previews to review the suggestions.");
    else if (intent === "pause") say("Pass paused. Resume here when you’re ready.");
    else if (saved.state === "cancelled") say("This pass was cancelled. Existing suggestions remain available.");
    else if (saved.issue) say("The on-device model could not finish this batch. Check Apple Intelligence, then resume to retry the same turns.");
    else say("Pass saved. Resume when you’re ready.");
    if (current() && !document.getElementById("review-view").hidden) await local.refreshLists();
  }

  $("add").addEventListener("click", () => {
    if ($("add").disabled) return;
    selected.set(state.selectedVersion, state.selectedTitle || "Untitled conversation");
    invalidatePreview();
    $("preview").focus();
  });
  $("open").addEventListener("click", () => {
    const panel = $("panel");
    panel.open = true;
    panel.querySelector("summary").focus({ preventScroll: true });
    panel.scrollIntoView({ block: "start" });
  });
  $("choices").addEventListener("toggle", () => {
    if ($("choices").open) void choices(page);
  });
  $("newer").addEventListener("click", () => void choices(Math.max(0, page - PAGE)));
  $("older").addEventListener("click", () => void choices(page + PAGE));
  for (const id of ["scope", "conversations", "turns"])
    $(id).addEventListener("input", invalidatePreview);

  $("plan").addEventListener("submit", (event) => {
    event.preventDefault();
    const scope = $("scope").value;
    const spec = { scope, versions: scope === "selected" ? [...selected.keys()] : [],
      conversations: Number($("conversations").value), turns: Number($("turns").value) };
    void perform(async (current) => {
      plan = null;
      say("Counting available turns in this account…");
      const { preview } = await request("preview", { spec });
      if (!current()) return;
      plan = { ...preview, spec, id: crypto.randomUUID() };
      $("plan-count").textContent = !plan.turns ? "No unchecked owner turns are available in this scope." :
        `${plan.turns} ${plan.turns === 1 ? "turn" : "turns"} in ${plan.conversations} ${plan.conversations === 1 ? "conversation" : "conversations"} planned. ` +
        (plan.more ? "More turns may remain outside this budget. " : "") +
        "The model checks only turns that pass the source filters.";
      say("");
    });
  });
  $("start").addEventListener("click", () => void perform(async (current) => {
    if (!plan?.turns) return;
    const { id, spec, fingerprint } = plan;
    const { pass } = await request("start", { id, spec, fingerprint });
    if (!current()) return;
    saved = pass;
    plan = null;
    await runBatches(current);
  }));
  $("resume").addEventListener("click", () => void perform(runBatches));
  $("pause").addEventListener("click", () => {
    intent = "pause";
    say("Pausing after the current batch finishes.");
    render();
  });
  $("cancel").addEventListener("click", () => {
    if (!window.confirm("Cancel the remaining turns? Suggestions from completed batches stay in the Vault.")) return;
    if (processing) {
      intent = "cancel";
      say("Cancelling after the current batch finishes.");
      render();
    } else void perform(cancel);
  });

  function reset() {
    generation++;
    working = processing = false;
    saved = plan = intent = null;
    selected.clear();
    page = 0;
    choicesLoading = moreChoices = false;
    $("choices").open = false;
    $("available").replaceChildren();
    $("page-note").textContent = "";
    $("scope").value = "selected";
    $("conversations").value = "5";
    $("turns").value = "30";
    $("plan-count").textContent = "";
    say("");
    selectionList();
  }
  document.addEventListener("vault:permission", () => {
    const enabled = local.permitted();
    if (granted && !enabled) reset();
    const changed = granted !== enabled;
    granted = enabled;
    render();
    if (changed && enabled) void perform(reload);
  });
  document.addEventListener("vault:account", () => {
    reset();
    granted = false;
    render();
  });
  document.addEventListener("vault:source-selected", render);
  document.addEventListener("vault:view", ({ detail }) => {
    if (detail !== "review" && processing && !intent) intent = "pause";
  });
})();
