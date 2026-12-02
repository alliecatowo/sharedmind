"use strict";
(() => {
  const {
    state,
    request,
    query,
    element,
    status,
    run,
    showView,
    evidence,
    openConversation,
  } = window.localVault;
  const local = window.localReview;
  const $ = (id) => document.getElementById(id);
  const permissionBindings = new Set();
  let sequence = 0;
  const action = (text, callback, className = "quiet") => {
    const node = element("button", text, className);
    node.type = "button";
    node.addEventListener("click", () => run(callback));
    return node;
  };
  function watch(host, update) {
    permissionBindings.add({ host, update });
    update();
  }
  document.addEventListener("vault:permission", () => {
    for (const binding of permissionBindings) {
      if (!binding.host.isConnected) permissionBindings.delete(binding);
      else binding.update();
    }
  });
  function boundary(text, offset) {
    return !(
      offset > 0 &&
      offset < text.length &&
      /[\uD800-\uDBFF]/.test(text[offset - 1]) &&
      /[\uDC00-\uDFFF]/.test(text[offset])
    );
  }
  function selectedRange(field, original) {
    const a = field.selectionStart,
      b = field.selectionEnd;
    if (!boundary(field.value, a) || !boundary(field.value, b)) return null;
    if (field.value !== original.replace(/\r\n?/g, "\n")) return null;
    function originalOffset(target) {
      let presented = 0,
        index = 0;
      while (presented < target && index < original.length) {
        if (original[index] === "\r" && original[index + 1] === "\n") index++;
        index++;
        presented++;
      }
      return index;
    }
    const start = originalOffset(a),
      end = originalOffset(b);
    return {
      start: Array.from(original.slice(0, start)).length,
      end: Array.from(original.slice(0, end)).length,
      quote: original.slice(start, end),
      a,
      b,
    };
  }
  async function fingerprint(text) {
    return Array.from(
      new Uint8Array(
        await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)),
      ),
      (value) => value.toString(16).padStart(2, "0"),
    ).join("");
  }
  document.addEventListener("vault:evidence", (event) => {
    const { record, host, account } = event.detail;
    if (
      record.provider === "claude-code" ||
      !record.active ||
      !record.visible ||
      !["user", "assistant", "activity", "note"].includes(record.speaker) ||
      !record.body
    )
      return;
    const details = element("details", undefined, "passage-selector");
    details.append(element("summary", "Propose an exact passage"));
    host.append(details);
    let ready = false;
    details.addEventListener("toggle", () => {
      if (!details.open || ready) return;
      ready = true;
      const id = `passage-${++sequence}`;
      details.append(
        element(
          "p",
          `Source speaker: ${record.speaker}. Select 1–4,000 Unicode characters. The proposal starts pending; keeping and banking are separate actions.`,
          "fineprint",
        ),
      );
      const label = element("label", "Select text in this original turn"),
        field = element("textarea");
      label.htmlFor = id;
      field.id = id;
      field.readOnly = true;
      field.rows = 6;
      field.value = record.body;
      field.spellcheck = false;
      field.autocomplete = "off";
      field.setAttribute("aria-describedby", `${id}-help`);
      const help = element(
        "p",
        "Select a passage with the pointer, or hold Shift and use the arrow keys. Source text cannot be edited here.",
        "fineprint",
      );
      help.id = `${id}-help`;
      const preview = element("blockquote", undefined, "selected-quote"),
        count = element("p", "No passage selected.", "fineprint"),
        note = element("p", undefined, "fineprint");
      preview.hidden = true;
      const propose = action(
        "Propose selected passage",
        () =>
          local.editing(async () => {
            const selection = selectedRange(field, record.body);
            if (
              !selection ||
              account !== state.account ||
              !selection.quote.trim() ||
              selection.end - selection.start > 4000
            )
              throw new Error(
                "Select an exact passage of 1–4,000 Unicode characters.",
              );
            const hash = await fingerprint(selection.quote);
            const { selection: result } = await local.mutation(
              "/api/review/select-excerpt",
              {
                ref: record.ref,
                start: selection.start,
                end: selection.end,
                quote_sha256: hash,
              },
            );
            if (account !== state.account) return;
            await local.openCandidate(result.id);
            await local.refreshLists();
            status(
              result.added
                ? "Passage proposed for review. Its source speaker is preserved; nothing was kept or banked."
                : "This passage already has a candidate. Its existing review state and bank choices were retained.",
            );
          }),
        "",
      );
      propose.dataset.reviewWrite = "true";
      const enable = action("Open local review permission", async () =>
        showView("review"),
      );
      const interview = action("Use selection in a recall question", async () => {
        const span = selectedRange(field, record.body);
        if (account !== state.account || !span?.quote.trim() || span.end - span.start > 1200) return;
        document.dispatchEvent(new CustomEvent("vault:interview-source", {
          detail: { account, speaker: record.speaker, ref: record.ref, start: span.start, end: span.end, quote: span.quote }
        }));
      });
      details.append(label, field, help, count, preview, note, propose, enable, interview);
      function update() {
        const selection = selectedRange(field, record.body),
          length = selection ? selection.end - selection.start : 0;
        const invalid = !selection || !selection.quote.trim() || length > 4000;
        interview.disabled = invalid || length > 1200 || account !== state.account;
        propose.dataset.invalid = String(invalid);
        propose.disabled =
          invalid ||
          !local.permitted() ||
          local.busy ||
          account !== state.account;
        field.disabled = local.busy;
        count.textContent =
          selection && length
            ? `${length} Unicode characters · source range ${selection.start}–${selection.end}`
            : "No valid passage selected.";
        preview.textContent = selection?.quote || "";
        preview.hidden = !selection?.quote;
        note.textContent =
          length > 4000
            ? "Choose a shorter passage of at most 4,000 Unicode characters."
            : local.permitted()
              ? "Only this selected passage will become a pending review candidate."
              : state.reviewMode
                ? "Enable editing for this account in Review and banks, then return to this source."
                : "This session is read-only. Restart with vault browse --review to propose a passage.";
        enable.hidden = local.permitted() || !state.reviewMode;
      }
      for (const type of ["select", "keyup", "mouseup", "input"])
        field.addEventListener(type, update);
      watch(host, update);
    });
  });

  document.addEventListener("vault:candidate", (event) => {
    const { candidate, host, account } = event.detail;
    const history = element("details", undefined, "review-ledger");
    history.append(
      element(
        "summary",
        `Review history · revision ${candidate.revision ?? 0}`,
      ),
    );
    host.append(history);
    let offset = 0,
      historyReady = false;
    const current = element("div", undefined, "history-current"),
      entries = element("div"),
      paging = element("div", undefined, "paging");
    const previous = action("Previous history", async () => {
        offset = Math.max(0, offset - 30);
        await loadHistory();
      }),
      next = action("Next history", async () => {
        offset += 30;
        await loadHistory();
      });
    paging.append(previous, next);
    async function loadHistory() {
      const [saved, { history: rows }] = await Promise.all([
        request(query("/api/candidate", { account, id: candidate.id })),
        request(
          query("/api/review/history", {
            account,
            id: candidate.id,
            limit: "30",
            offset: String(offset),
          }),
        ),
      ]);
      if (!host.isConnected || account !== state.account) return;
      const latest = saved.candidate;
      current.replaceChildren(
        element(
          "p",
          `Current saved state: ${latest.review} · speaker ${latest.role || latest.source.role || "unavailable"} · revision ${latest.revision}`,
          "fineprint",
        ),
      );
      if (latest.review === "kept")
        current.append(
          element("p", latest.edited_title || latest.kind.replaceAll("_", " ")),
          element(
            "blockquote",
            latest.edited_text || latest.quote,
            "history-wording",
          ),
        );
      if (latest.revision !== candidate.revision)
        current.append(
          action("Load current saved wording", () =>
            local.openCandidate(candidate.id, { discardDraft: true }),
          ),
        );
      entries.replaceChildren(
        ...rows.map((row) => {
          const item = element("article", undefined, "history-entry");
          item.append(
            element(
              "p",
              `Revision ${row.revision} · ${row.event.replaceAll("_", " ")} · ${row.decision}`,
              "history-meta",
            ),
          );
          if (row.title) item.append(element("p", row.title));
          if (row.wording)
            item.append(element("blockquote", row.wording, "history-wording"));
          item.append(
            element(
              "p",
              `Recorded: ${row.recorded_at} UTC${row.effective_on ? ` · Effective: ${row.effective_on}` : ""}`,
              "fineprint",
            ),
          );
          if (row.related)
            item.append(
              action("Open linked review", () =>
                local.openCandidate(row.related),
              ),
            );
          return item;
        }),
      );
      if (!rows.length)
        entries.append(
          element(
            "p",
            "No review decisions have been recorded yet.",
            "fineprint",
          ),
        );
      previous.disabled = offset === 0;
      next.disabled = rows.length < 30;
    }
    history.addEventListener("toggle", () => {
      if (history.open && !historyReady) {
        historyReady = true;
        history.append(current, entries, paging);
        run(loadHistory);
      }
    });
    if (candidate.review !== "kept" || candidate.current === false) return;
    const correction = element("details", undefined, "correction-flow");
    correction.append(
      element("summary", "Use this kept wording as a correction"),
    );
    host.append(correction);
    let correctionReady = false,
      correctionOffset = 0,
      choices = [],
      old = null;
    correction.addEventListener("toggle", () => {
      if (!correction.open || correctionReady) return;
      correctionReady = true;
      const id = `correction-${++sequence}`,
        label = element("label", "Previous kept wording to retire"),
        select = element("select");
      select.id = id;
      label.htmlFor = id;
      const pages = element("div", undefined, "paging"),
        before = action("Previous kept choices", async () => {
          correctionOffset = Math.max(0, correctionOffset - 30);
          await loadChoices();
        }),
        after = action("Next kept choices", async () => {
          correctionOffset += 30;
          await loadChoices();
        });
      pages.append(before, after);
      const pair = element("div", undefined, "correction-pair"),
        hint = element("p", undefined, "fineprint"),
        effect = element(
          "p",
          "The previous note will be dismissed and removed from all its banks. This replacement stays kept with its existing bank memberships; no new memberships are added.",
          "fineprint",
        );
      const dateLabel = element("label", "Effective date (optional)"),
        date = element("input");
      date.type = "date";
      date.id = `${id}-date`;
      date.max = new Date().toISOString().slice(0, 10);
      dateLabel.htmlFor = date.id;
      const confirm = action(
        "Record this correction",
        () =>
          local.editing(async () => {
            if (!old || local.dirty)
              throw new Error(
                "Save the replacement wording and choose a previous kept note first.",
              );
            const result = await local.mutation("/api/review/correct", {
              previous: old.id,
              replacement: candidate.id,
              previous_revision: old.revision,
              replacement_revision: candidate.revision,
              ...(date.value ? { effective_on: date.value } : {}),
            });
            if (account !== state.account) return;
            await local.openCandidate(result.replacement.id, {
              discardDraft: true,
            });
            await local.refreshLists();
            status(
              "Correction recorded. The previous note was dismissed and removed from its banks. The replacement remains kept; no new bank memberships were added.",
            );
          }),
        "",
      );
      confirm.dataset.reviewWrite = "true";
      correction.append(
        label,
        select,
        pages,
        pair,
        dateLabel,
        date,
        effect,
        hint,
        confirm,
      );
      function update() {
        pair.replaceChildren();
        if (old)
          pair.append(
            element(
              "p",
              `Retire: ${old.edited_title || old.kind.replaceAll("_", " ")}`,
            ),
            element(
              "blockquote",
              old.edited_text || old.quote,
              "history-wording",
            ),
          );
        pair.append(
          element(
            "p",
            `Replacement: ${candidate.edited_title || candidate.kind.replaceAll("_", " ")}`,
          ),
          element(
            "blockquote",
            candidate.edited_text || candidate.quote,
            "history-wording",
          ),
        );
        const invalid =
          !old ||
          local.dirty ||
          candidate.stale ||
          !local.permitted() ||
          local.busy;
        confirm.dataset.invalid = String(invalid);
        confirm.disabled = invalid;
        date.disabled = !local.permitted() || local.busy;
        hint.textContent = local.dirty
          ? "Save your edited replacement wording before recording a correction."
          : !old
            ? "Choose the older kept note. Both saved wordings are shown before you confirm."
            : "Recording a correction links these two saved wordings in their review histories.";
      }
      async function loadChoices() {
        const { candidates } = await request(
          query("/api/candidates", {
            account,
            status: "kept",
            limit: "30",
            offset: String(correctionOffset),
          }),
        );
        if (account !== state.account || !host.isConnected) return;
        choices = candidates.filter((row) => row.id !== candidate.id);
        old = null;
        const empty = element("option", "Choose a previous kept note");
        empty.value = "";
        select.replaceChildren(
          empty,
          ...choices.map((row) => {
            const option = element(
              "option",
              `${row.edited_title || row.kind.replaceAll("_", " ")} — ${(row.edited_text || row.quote).slice(0, 75)}`,
            );
            option.value = row.id;
            return option;
          }),
        );
        before.disabled = correctionOffset === 0;
        after.disabled = candidates.length < 30;
        update();
      }
      select.addEventListener("change", () => {
        old = choices.find((row) => row.id === select.value) || null;
        update();
      });
      watch(host, update);
      run(loadChoices);
    });
  });

  const coverage = { offset: 0, generation: 0 };
  async function coverageItems() {
    const account = state.account,
      reason = $("coverage-reason").value,
      offset = coverage.offset,
      generation = ++coverage.generation;
    if (!account) return;
    const { items } = await request(
      query("/api/coverage-items", {
        account,
        reason,
        limit: "30",
        offset: String(offset),
      }),
    );
    if (account !== state.account || generation !== coverage.generation) return;
    $("coverage-items").replaceChildren(
      ...items.map((item) => {
        const node = action("", async () => {
          showView("archive");
          if (item.ref) await evidence(item.ref);
          else await openConversation(item.version);
        });
        node.className = "result";
        node.append(
          element("span", item.title, "result-title"),
          element(
            "span",
            `${item.provider}${item.role ? ` · ${item.role}` : ""}`,
            "result-meta",
          ),
        );
        if (item.excerpt)
          node.append(element("span", item.excerpt, "result-preview"));
        return node;
      }),
    );
    if (!items.length)
      $("coverage-items").append(
        element("p", "No sources in this category.", "fineprint"),
      );
    $("coverage-previous").disabled = offset === 0;
    $("coverage-next").disabled = items.length < 30;
  }
  async function loadCoverage() {
    const account = state.account;
    if (!account) return;
    const { coverage: report } = await request(
      query("/api/coverage", { account }),
    );
    if (account !== state.account) return;
    $("coverage-summary").replaceChildren(
      element(
        "p",
        `${report.retained_inputs.snapshots} retained snapshots · ${report.current_sources.reduce((n, row) => n + row.current_versions, 0)} current source versions · ${report.local_banks.distinct_banked_memories} banked memories`,
        "fineprint",
      ),
      element(
        "p",
        `Automatic rules: ${report.rules_version}. Owner-selected passages are reviewed separately.`,
        "fineprint",
      ),
    );
    const first = element(
      "option",
      `Uncompiled by automatic rules (${report.compilation.uncompiled_versions})`,
    );
    first.value = "uncompiled";
    $("coverage-reason").replaceChildren(
      first,
      ...Object.entries(report.compilation.by_reason).map(([reason, count]) => {
        const option = element(
          "option",
          `${reason.replaceAll("_", " ")} (${count})`,
        );
        option.value = reason;
        return option;
      }),
    );
    coverage.offset = 0;
    await coverageItems();
  }
  $("coverage-view").addEventListener("toggle", () => {
    if ($("coverage-view").open) run(loadCoverage);
  });
  $("coverage-reason").addEventListener("change", () => {
    coverage.offset = 0;
    run(coverageItems);
  });
  $("coverage-previous").addEventListener("click", () => {
    coverage.offset = Math.max(0, coverage.offset - 30);
    run(coverageItems);
  });
  $("coverage-next").addEventListener("click", () => {
    coverage.offset += 30;
    run(coverageItems);
  });
  document.addEventListener("vault:account", () => {
    coverage.generation++;
    $("coverage-summary").replaceChildren();
    $("coverage-items").replaceChildren();
    if ($("coverage-view").open) run(loadCoverage);
  });
  const ask = { generation: 0, account: "", name: "", busy: false };
  document.addEventListener("vault:ready", () => {
    if (state.appleBankAsk) {
      const option = element("option", "Apple on-device selection (this Mac)");
      option.value = "apple";
      $("bank-ask-engine").append(option);
      const semantic = element("option", "English paraphrase matching (Apple Intelligence)");
      semantic.value = "apple-semantic";
      $("bank-ask-engine").append(semantic);
    }
  });
  document.addEventListener("vault:bank", (event) => {
    const { account, name } = event.detail;
    ask.generation++;
    ask.busy = false;
    if (ask.account !== account || ask.name !== name)
      $("bank-question").value = "";
    ask.account = account;
    ask.name = name;
    $("bank-ask").hidden = !name;
    $("bank-answer").replaceChildren();
    $("bank-ask-status").textContent = "";
    $("bank-ask-submit").disabled = false;
    $("bank-question").disabled = false;
    $("bank-ask-engine").disabled = false;
    $("bank-ask-title").textContent = name ? `Ask “${name}”` : "Ask this bank";
  });
  document.addEventListener("vault:account", () => {
    ask.generation++;
    ask.name = "";
    $("bank-ask").hidden = true;
    $("bank-answer").replaceChildren();
  });
  $("bank-ask-form").addEventListener("submit", (event) => {
    event.preventDefault();
    run(async () => {
      if (ask.busy || !ask.name) return;
      const account = state.account,
        name = ask.name,
        generation = ++ask.generation,
        engine = $("bank-ask-engine").value;
      ask.busy = true;
      $("bank-ask-submit").disabled = true;
      $("bank-question").disabled = true;
      $("bank-ask-engine").disabled = true;
      $("bank-answer").replaceChildren();
      const loading = {
        lookup: `Matching words inside ${name}…`,
        apple: `Selecting approved wording from ${name} with this Mac’s on-device model…`,
        "apple-semantic": `Matching English paraphrases inside ${name} with this Mac’s on-device model…`,
      };
      $("bank-ask-status").textContent = loading[engine];
      try {
        const result = await request("/api/bank-ask", {
          account,
          name,
          question: $("bank-question").value,
          engine,
        });
        if (
          account !== state.account ||
          name !== ask.name ||
          generation !== ask.generation
        )
          return;
        const outcomes = {
          no_matching_words: "No approved wording in this bank matched those words.",
          no_semantic_candidates: "English paraphrase matching found no options in this bank. Try rephrasing or use keyword matching.",
          insufficient_evidence: "The on-device selector did not find a note that directly answers this question.",
          selected: `The on-device selector chose one saved note from ${name}. Check that it answers your question.`,
          matching_memories: `${result.memories.length} matching saved ${result.memories.length === 1 ? "note" : "notes"} from ${name}.`,
        };
        $("bank-ask-status").textContent = outcomes[result.status];
        $("bank-answer").replaceChildren(
          ...result.memories.map((memory) => {
            const article = element("article", undefined, "bank-item");
            article.append(
              element("h4", memory.title),
              element("blockquote", memory.text, "history-wording"),
              action("Inspect reviewed source", () => local.openCandidate(memory.id)),
            );
            return article;
          }),
        );
      } catch (error) {
        if (
          account === state.account &&
          name === ask.name &&
          generation === ask.generation
        )
          $("bank-ask-status").textContent = error.message;
      } finally {
        if (generation === ask.generation) {
          ask.busy = false;
          $("bank-ask-submit").disabled = false;
          $("bank-question").disabled = false;
          $("bank-ask-engine").disabled = false;
        }
      }
    });
  });
  for (const id of ["bank-question", "bank-ask-engine"])
    $(id).addEventListener(id === "bank-question" ? "input" : "change", () => {
      if (!ask.busy) {
        ask.generation++;
        $("bank-answer").replaceChildren();
        $("bank-ask-status").textContent = "";
      }
    });
})();
