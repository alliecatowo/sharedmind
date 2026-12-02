"use strict";
(() => {
  const { state, request, query, element, status, run, evidence, showView } =
    window.localVault;
  const $ = (id) => document.getElementById(id);
  const unicodeLength = (value) => Array.from(value).length;
  const review = {
    grant: null,
    expires: 0,
    offset: 0,
    rows: [],
    candidate: null,
    bankOffset: 0,
    banks: [],
    busy: false,
    generation: 0,
    drafts: new Map(),
    dirty: false,
    openGeneration: 0,
  };
  function permitted() {
    return Boolean(
      review.grant &&
      review.grant.account === state.account &&
      Date.now() < review.expires,
    );
  }
  function button(text, callback, className = "quiet") {
    const node = element("button", text, className);
    node.type = "button";
    node.addEventListener("click", () => run(callback));
    return node;
  }
  function clearGrant() {
    review.grant = null;
    review.expires = 0;
    access();
  }
  function access() {
    const enabled = permitted();
    $("review-mode-note").textContent =
      "Read-only session. To edit, restart with vault browse --review.";
    $("review-mode-note").hidden = state.reviewMode;
    $("review-confirm-form").hidden =
      !state.reviewMode || enabled || !state.account;
    $("review-granted").hidden = !enabled;
    $("review-confirm-button").disabled = review.busy || !state.account;
    $("review-confirm-button").textContent =
      `Enable editing for ${state.account || "selected account"}`;
    $("review-grant-note").textContent = enabled
      ? `Editing ${state.account} · until ${new Date(review.expires).toLocaleTimeString()}`
      : "";
    const sourceOnly = state.selectedProvider === "claude-code";
    const canCompile = Boolean(enabled && state.selectedVersion && state.selectedProvider !== "markdown" && !sourceOnly);
    $("compile-conversation").disabled = review.busy || !canCompile;
    $("suggest-conversation").hidden = !state.appleBankAsk || !canCompile;
    $("suggest-conversation").disabled = review.busy || !canCompile;
    $("compile-context").textContent = sourceOnly
      ? "Claude Code sessions are available in the source archive."
      : state.selectedProvider === "markdown"
      ? "Propose an exact passage from the source note."
      : state.selectedVersion
        ? `Conversation to compile · ${state.selectedTitle || "Untitled conversation"}`
        : "Choose a source conversation to compile more previews.";
    $("bank-create-button").disabled = !enabled || review.busy;
    $("bank-create-name").disabled = !enabled || review.busy;
    $("account").disabled = review.busy;
    const bankChoice = $("candidate-bank");
    if (bankChoice) bankChoice.disabled = review.busy;
    document.querySelectorAll("[data-review-write]").forEach((node) => {
      node.disabled =
        !enabled ||
        review.busy ||
        node.dataset.invalid === "true" ||
        (Boolean(node.closest("#candidate-detail")) &&
          (review.candidate?.stale || review.candidate?.current === false));
    });
    document.querySelectorAll("[data-review-input]").forEach((node) => {
      node.disabled =
        !enabled || review.busy || node.dataset.invalid === "true";
    });
    document.dispatchEvent(new Event("vault:permission"));
  }
  async function mutation(path, body) {
    if (!permitted())
      throw new Error("Enable local review for this account first.");
    return request(
      path,
      { account: state.account, ...body },
      review.grant.reviewToken,
    );
  }
  async function editing(action) {
    if (review.busy) return;
    review.busy = true;
    access();
    try {
      await action();
    } finally {
      review.busy = false;
      access();
    }
  }
  function selectOptions(select, banks, chosen) {
    const first = element("option", "Choose a named bank");
    first.value = "";
    select.replaceChildren(
      first,
      ...banks.map((bank) => {
        const option = element("option", `${bank.name} (${bank.count})`);
        option.value = bank.name;
        return option;
      }),
    );
    select.value = banks.some((bank) => bank.name === chosen) ? chosen : "";
  }
  async function loadBanks() {
    const account = state.account;
    if (!account) return;
    const { banks } = await request(query("/api/banks", { account }));
    if (account !== state.account) return;
    review.banks = banks;
    selectOptions($("bank-view"), banks, $("bank-view").value);
    const candidateBank = $("candidate-bank");
    if (candidateBank) selectOptions(candidateBank, banks, candidateBank.value);
  }
  async function loadCandidates(reset = false) {
    if (reset) review.offset = 0;
    const account = state.account,
      filter = $("candidate-status").value,
      offset = review.offset,
      generation = ++review.generation;
    if (!account) return;
    const { candidates } = await request(
      query("/api/candidates", {
        account,
        status: filter,
        limit: "30",
        offset: String(offset),
      }),
    );
    if (
      account !== state.account ||
      filter !== $("candidate-status").value ||
      generation !== review.generation
    )
      return;
    if (!candidates.length && offset > 0) {
      review.offset = Math.max(0, offset - 30);
      return loadCandidates();
    }
    review.rows = candidates;
    if (!review.candidate && candidates.length) {
      review.candidate = candidates[0];
      renderCandidate();
    }
    $("candidate-page-note").textContent = candidates.length
      ? `${offset + 1}–${offset + candidates.length} · ${filter}`
      : `No ${filter} previews`;
    $("candidate-previous").disabled = offset === 0;
    $("candidate-next").disabled = candidates.length < 30;
    $("candidates").replaceChildren(
      ...candidates.map((candidate) => {
        const node = button("", async () => {
          chooseCandidate(candidate);
        });
        node.className = "result";
        node.setAttribute(
          "aria-current",
          String(review.candidate?.id === candidate.id),
        );
        node.append(
          element("span", candidate.kind.replaceAll("_", " "), "result-meta"),
          element(
            "span",
            candidate.edited_title ||
              candidate.conversation_title ||
              "Untitled source",
            "result-title",
          ),
          element(
            "span",
            (candidate.edited_text || candidate.quote).slice(0, 250),
            "result-preview",
          ),
        );
        return node;
      }),
    );
    if (!candidates.length)
      $("candidates").append(
        element(
          "p",
          `No ${filter} candidates. Compile a selected conversation to create previews, or choose another review state.`,
          "empty",
        ),
      );
  }
  function renderCandidate() {
    const candidate = review.candidate;
    review.dirty = false;
    const index = review.rows.findIndex((row) => row.id === candidate?.id);
    $("preview-previous").disabled =
      review.busy || (!review.offset && index <= 0);
    $("preview-next").disabled =
      review.busy ||
      !review.rows.length ||
      (index === review.rows.length - 1 && review.rows.length < 30);
    $("candidate-detail").replaceChildren();
    if (!candidate) {
      $("candidate-title").textContent = "Select a candidate";
      $("candidate-detail").append(
        element(
          "p",
          "Choose an individual candidate to inspect its source and review its wording.",
          "empty",
        ),
      );
      return;
    }
    $("candidate-title").textContent =
      candidate.edited_title ||
      candidate.conversation_title ||
      "Review candidate";
    $("candidate-title").tabIndex = -1;
    const content = element("div", undefined, "candidate-content");
    content.append(
      element(
        "p",
        `${candidate.kind.replaceAll("_", " ")} · ${candidate.review} · ${candidate.role || candidate.source.role || "user"} · revision ${candidate.revision ?? 0}`,
        "pill",
      ),
    );
    if (candidate.current === false)
      content.append(
        element(
          "p",
          "Historical source version: this wording can be inspected but cannot be changed or added to banks.",
          "fineprint",
        ),
      );
    if (candidate.stale) {
      const warning = element("div", undefined, "stale-review");
      warning.append(
        element(
          "p",
          "Saved wording changed elsewhere. Reload the latest review before making changes; your unsaved draft remains visible until reload.",
        ),
        button("Reload latest review", () =>
          openCandidate(candidate.id, { discardDraft: true }),
        ),
      );
      content.append(warning);
    }
    const source = element("details", undefined, "candidate-evidence");
    source.append(
      element("summary", "Inspect exact source evidence"),
      element("blockquote", candidate.quote, "candidate-quote"),
      element("div", undefined, "candidate-evidence-body"),
    );
    source.lastChild.id = "candidate-source-evidence";
    let loaded = false;
    source.addEventListener("toggle", () => {
      if (source.open && !loaded) {
        loaded = true;
        run(() => evidence(candidate.source.ref, "candidate-source-evidence"));
      }
    });
    content.append(source);
    const defaultTitle =
      candidate.review === "kept"
        ? candidate.kind
            .replaceAll("_", " ")
            .replace(/\b\w/g, (c) => c.toUpperCase())
        : candidate.kind.replaceAll("_", " ") +
          " · " +
          (candidate.conversation_title || "Source excerpt");
    const boundedDefaultTitle = Array.from(defaultTitle).slice(0, 100).join("");
    const titleLabel = element("label", "Reviewed memory title"),
      title = element("input");
    title.id = "candidate-edit-title";
    titleLabel.htmlFor = title.id;
    title.maxLength = 200;
    const draft = review.drafts.get(candidate.id);
    title.value = draft?.title ?? candidate.edited_title ?? boundedDefaultTitle;
    const textLabel = element("label", "Reviewed memory wording"),
      text = element("textarea");
    text.id = "candidate-edit-text";
    textLabel.htmlFor = text.id;
    text.maxLength = 8000;
    text.rows = 6;
    text.value = draft?.text ?? candidate.edited_text ?? candidate.quote;
    title.disabled = text.disabled = candidate.review === "dismissed";
    for (const field of [title, text]) {
      field.dataset.reviewInput = "true";
      field.dataset.invalid = String(candidate.review === "dismissed");
    }
    const limitNote = element("p", undefined, "fineprint");
    content.append(titleLabel, title, textLabel, text, limitNote);
    const note = element(
      "p",
      "Changing kept wording or reopening/dismissing a kept candidate removes its bank entries. Add the reviewed wording again when you are ready.",
      "fineprint review-change-note",
    );
    content.append(note);
    const draftNote = element(
      "p",
      "Unsaved draft: keep or save this wording to record it. Drafts stay only in this page and clear when you change accounts.",
      "fineprint",
    );
    draftNote.hidden = true;
    content.append(draftNote);
    const actions = element("div", undefined, "review-actions"),
      keep = button(
        candidate.review === "kept"
          ? "Save reviewed wording"
          : "Keep this wording",
        () => decide("kept", { title: title.value, text: text.value }),
        "",
      );
    keep.dataset.reviewWrite = "true";
    const dismiss = button("Dismiss candidate", () => decide("dismissed"));
    dismiss.dataset.reviewWrite = "true";
    const reopen = button("Reopen review", () => decide("pending"));
    reopen.dataset.reviewWrite = "true";
    if (candidate.review !== "dismissed") actions.append(keep, dismiss);
    if (candidate.review !== "pending") actions.append(reopen);
    content.append(actions);
    const collection = element("div", undefined, "candidate-collection");
    collection.append(element("h3", "Add exact kept wording to a bank"));
    const bankLabel = element("label", "Choose a bank for this candidate"),
      bank = element("select");
    bank.id = "candidate-bank";
    bankLabel.htmlFor = bank.id;
    selectOptions(bank, review.banks, "");
    const add = button("Add kept wording to bank", () =>
      editing(async () => {
        const account = state.account,
          name = bank.value;
        const response = await mutation("/api/banks/add", {
          name,
          candidate: candidate.id,
          expected_revision: candidate.revision ?? 0,
        });
        if (account !== state.account) return;
        await loadBanks();
        if ($("bank-view").value === name) await loadBankItems();
        status(
          response.added
            ? `Kept wording added to ${name}.`
            : `This exact kept candidate is already in ${name}.`,
        );
      }),
    );
    add.dataset.reviewWrite = "true";
    const bankHint = element("p", undefined, "fineprint");
    collection.append(bankLabel, bank, bankHint, add);
    content.append(collection);
    function validity() {
      keep.dataset.invalid = String(
        !title.value.trim() ||
          !text.value.trim() ||
          unicodeLength(title.value) > 100 ||
          unicodeLength(text.value) > 4000,
      );
      limitNote.textContent = `${unicodeLength(title.value)} / 100 title characters · ${unicodeLength(text.value)} / 4,000 wording characters. Source provenance stays unchanged.`;
      const savedTitle = candidate.edited_title || boundedDefaultTitle,
        savedText = candidate.edited_text || candidate.quote;
      const unsaved = title.value !== savedTitle || text.value !== savedText;
      review.dirty = unsaved;
      draftNote.hidden = !unsaved;
      add.dataset.invalid = String(
        candidate.review !== "kept" || !bank.value || unsaved,
      );
      bankHint.textContent =
        candidate.review !== "kept"
          ? "Keep the reviewed wording first. Bank selection and addition are separate actions."
          : unsaved
            ? "Save reviewed wording before adding it. Unsaved edits are never added to a bank."
            : !bank.value
              ? "Choose a named bank. Nothing is added automatically."
              : `Only this candidate’s current kept wording will be added to ${bank.value}.`;
      access();
    }
    const rememberDraft = () => {
      review.drafts.set(candidate.id, { title: title.value, text: text.value });
      validity();
    };
    title.addEventListener("input", rememberDraft);
    text.addEventListener("input", rememberDraft);
    bank.addEventListener("change", validity);
    $("candidate-detail").append(content);
    validity();
    const curationHost = element("div");
    content.append(curationHost);
    document.dispatchEvent(
      new CustomEvent("vault:candidate", {
        detail: { candidate, host: curationHost, account: state.account },
      }),
    );
  }
  function chooseCandidate(candidate) {
    if (review.busy) return;
    review.candidate = candidate;
    renderCandidate();
    document
      .querySelectorAll("#candidates .result")
      .forEach((node, index) =>
        node.setAttribute(
          "aria-current",
          String(review.rows[index]?.id === candidate.id),
        ),
      );
    $("candidate-title").focus();
  }
  async function decide(decision, fields = {}) {
    const candidate = review.candidate,
      account = state.account;
    await editing(async () => {
      const { candidate: updated } = await mutation("/api/review/decide", {
        candidate: candidate.id,
        decision,
        expected_revision: candidate.revision ?? 0,
        ...fields,
      });
      if (account !== state.account) return;
      review.drafts.delete(candidate.id);
      review.candidate = { ...candidate, ...updated };
      renderCandidate();
      $("candidate-title").focus();
      await Promise.all([loadCandidates(), loadBanks()]);
      if ($("bank-view").value) await loadBankItems();
      status(
        `Candidate ${decision === "pending" ? "reopened for review" : decision}. ${decision === "kept" ? "Choose a bank separately to add it." : "Local bank membership reflects this decision."}`,
      );
    });
  }
  async function refreshLists() {
    await Promise.all([loadCandidates(), loadBanks()]);
    if ($("bank-view").value) await loadBankItems();
  }
  async function openCandidate(id, { discardDraft = false } = {}) {
    const account = state.account,
      sequence = ++review.openGeneration;
    const { candidate } = await request(
      query("/api/candidate", { account, id }),
    );
    if (account !== state.account || sequence !== review.openGeneration) return;
    if (discardDraft) review.drafts.delete(id);
    review.candidate = candidate;
    $("candidate-status").value = candidate.review;
    renderCandidate();
    showView("review");
    await loadCandidates(true);
    $("candidate-title").focus();
  }
  async function loadBankItems(reset = false) {
    if (reset) review.bankOffset = 0;
    const account = state.account,
      name = $("bank-view").value,
      offset = review.bankOffset;
    document.dispatchEvent(
      new CustomEvent("vault:bank", { detail: { account, name } }),
    );
    $("bank-previous").disabled = true;
    $("bank-next").disabled = true;
    if (!name) {
      $("bank-items").replaceChildren();
      $("bank-note").textContent =
        "Choose a bank to inspect its currently kept entries.";
      return;
    }
    const { items } = await request(
      query("/api/bank-items", {
        account,
        name,
        limit: "30",
        offset: String(offset),
      }),
    );
    if (
      account !== state.account ||
      name !== $("bank-view").value ||
      offset !== review.bankOffset
    )
      return;
    if (!items.length && offset > 0) {
      review.bankOffset = Math.max(0, offset - 30);
      return loadBankItems();
    }
    $("bank-note").textContent = items.length
      ? `${name} · entries ${offset + 1}–${offset + items.length}. These are explicitly added, current kept wordings.`
      : `${name} is empty. Keep a candidate, choose this bank, then add it explicitly.`;
    $("bank-previous").disabled = offset === 0;
    $("bank-next").disabled = items.length < 30;
    $("bank-items").replaceChildren(
      ...items.map((item) => {
        const article = element("article", undefined, "bank-item");
        article.append(
          element("h3", item.title),
          element("p", item.text, "bank-wording"),
        );
        const ref = element("code", item.source.ref, "bank-ref");
        article.append(ref);
        const remove = button("Remove from this bank", () =>
          editing(async () => {
            await mutation("/api/banks/remove", {
              name,
              candidate: item.candidateId,
            });
            await Promise.all([loadBanks(), loadBankItems()]);
            status(
              `Entry removed from ${name}. Its source and review decision remain in the vault.`,
            );
          }),
        );
        remove.dataset.reviewWrite = "true";
        article.append(remove);
        return article;
      }),
    );
    access();
  }
  async function compileSelected() {
    if (!state.selectedVersion)
      throw new Error("Choose a source conversation first.");
    await editing(async () => {
      const { outcome } = await mutation("/api/review/compile", {
        version: state.selectedVersion,
      });
      $("candidate-status").value = "pending";
      review.candidate = null;
      renderCandidate();
      await loadCandidates(true);
      status(
        `Compiled ${outcome.counts.candidates} candidate previews from the selected conversation. Nothing was kept or added to a bank.`,
      );
    });
  }
  $("review-confirm-form").addEventListener("submit", (event) => {
    event.preventDefault();
    run(() =>
      editing(async () => {
        const account = state.account;
        const grant = await request("/api/review/confirm", {
          account,
          confirmation: account,
        });
        if (account !== state.account) return;
        review.grant = grant;
        review.expires = Date.now() + grant.durationSeconds * 1000;
        status(
          `Local review enabled for ${account}. Other accounts remain locked.`,
        );
      }),
    );
  });
  $("review-lock").addEventListener("click", () =>
    run(async () => {
      if (review.grant) await mutation("/api/review/lock", {});
      clearGrant();
      status("Local review locked. Source browsing remains available.");
    }),
  );
  $("compile-conversation").addEventListener("click", () =>
    run(compileSelected),
  );
  $("suggest-conversation").addEventListener("click", () =>
    run(() => editing(async () => {
      status("Checking up to 15 source turns on this Mac…");
      const result = await mutation("/api/review/suggest", { version: state.selectedVersion });
      $("candidate-status").value = "pending";
      review.candidate = null;
      renderCandidate();
      await loadCandidates(true);
      status(`Checked ${result.inspected} source turns. Added ${result.proposed} pending passages. ${result.complete ? "Reached the end of this conversation." : "Choose Find passages again to continue."}`);
    })),
  );
  $("find-conversation").addEventListener("click", () => showView("archive"));
  $("candidate-status").addEventListener("change", () => {
    review.candidate = null;
    renderCandidate();
    run(() => loadCandidates(true));
  });
  $("candidate-previous").addEventListener("click", () => {
    review.candidate = null;
    renderCandidate();
    review.offset = Math.max(0, review.offset - 30);
    run(() => loadCandidates());
  });
  $("candidate-next").addEventListener("click", () => {
    review.candidate = null;
    renderCandidate();
    review.offset += 30;
    run(() => loadCandidates());
  });
  $("preview-next").addEventListener("click", () =>
    run(async () => {
      const index = review.rows.findIndex(
        (row) => row.id === review.candidate?.id,
      );
      if (index < review.rows.length - 1)
        chooseCandidate(review.rows[index + 1]);
      else {
        review.offset += 30;
        review.candidate = null;
        renderCandidate();
        await loadCandidates();
        $("candidate-title").focus();
      }
    }),
  );
  $("preview-previous").addEventListener("click", () =>
    run(async () => {
      const index = review.rows.findIndex(
        (row) => row.id === review.candidate?.id,
      );
      if (index > 0) chooseCandidate(review.rows[index - 1]);
      else if (review.offset) {
        review.offset = Math.max(0, review.offset - 30);
        review.candidate = null;
        renderCandidate();
        await loadCandidates();
        if (review.rows.length)
          chooseCandidate(review.rows[review.rows.length - 1]);
      }
    }),
  );
  $("bank-view").addEventListener("change", () =>
    run(() => loadBankItems(true)),
  );
  $("bank-previous").addEventListener("click", () => {
    review.bankOffset = Math.max(0, review.bankOffset - 30);
    run(() => loadBankItems());
  });
  $("bank-next").addEventListener("click", () => {
    review.bankOffset += 30;
    run(() => loadBankItems());
  });
  $("bank-create-form").addEventListener("submit", (event) => {
    event.preventDefault();
    run(() =>
      editing(async () => {
        const { bank } = await mutation("/api/banks/create", {
          name: $("bank-create-name").value,
        });
        $("bank-create-name").value = "";
        await loadBanks();
        $("bank-view").value = bank.name;
        await loadBankItems(true);
        status(
          `Created empty bank ${bank.name}. Add kept candidates explicitly.`,
        );
      }),
    );
  });
  document.addEventListener("vault:ready", access);
  document.addEventListener("vault:source-selected", access);
  document.addEventListener("vault:review-expired", () => {
    clearGrant();
    status(
      "Local editing permission expired. Confirm this account again to continue.",
      true,
    );
  });
  document.addEventListener("vault:view", (event) => {
    access();
    if (event.detail === "review")
      run(async () => {
        await Promise.all([loadCandidates(), loadBanks()]);
      });
  });
  document.addEventListener("vault:account", () => {
    const previous = review.grant;
    clearGrant();
    review.candidate = null;
    review.rows = [];
    review.offset = 0;
    review.bankOffset = 0;
    review.banks = [];
    review.drafts.clear();
    review.generation++;
    review.openGeneration++;
    $("candidate-status").value = "pending";
    $("bank-view").replaceChildren(element("option", "Choose a bank"));
    $("bank-view").firstChild.value = "";
    $("bank-items").replaceChildren();
    $("candidates").replaceChildren();
    $("bank-create-name").value = "";
    renderCandidate();
    if (previous)
      run(() =>
        request(
          "/api/review/lock",
          { account: previous.account },
          previous.reviewToken,
        ),
      );
    if (!$("review-view").hidden)
      run(async () => {
        await Promise.all([loadCandidates(true), loadBanks()]);
      });
  });
  setInterval(() => {
    if (review.grant && !permitted()) clearGrant();
  }, 1000);
  document.addEventListener("vault:stale-review", (event) => {
    const body = event.detail;
    if (
      review.candidate &&
      [body?.candidate, body?.previous, body?.replacement].includes(
        review.candidate.id,
      )
    ) {
      review.candidate.stale = true;
      renderCandidate();
    }
  });
  window.localReview = {
    permitted,
    mutation,
    editing,
    openCandidate,
    refreshLists,
    get candidate() {
      return review.candidate;
    },
    get dirty() {
      return review.dirty;
    },
    get busy() {
      return review.busy;
    },
  };
})();
