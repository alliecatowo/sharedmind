"use strict";
(() => {
  const { state, request, query, element, status, run, showView, evidence } =
    window.localVault;
  const review = window.localReview;
  const $ = (id) => document.getElementById(id);
  let releasePermissions = () => {};
  const reasonText = {
    prior_evidence_invalid: "The earlier source no longer verifies.",
    prior_audience_changed: "The earlier source is outside the visible active branch.",
    node_missing: "The matching source turn is missing from this import.",
    audience_changed: "The matching turn is hidden or on an alternate branch.",
    role_changed: "The matching turn has a different speaker role.",
    content_changed: "The matching turn has different text.",
    ancestry_changed: "The branch path or an earlier turn changed.",
    multiple_current_candidates: "Several current candidates use this passage. Review them individually.",
    current_evidence_conflict: "The current candidate’s source does not match this passage.",
    current_already_reviewed: "The current candidate already has its own review.",
  };

  function button(label, callback) {
    const action = element("button", label, "quiet");
    action.type = "button";
    action.addEventListener("click", () => run(callback));
    return action;
  }

  function scope() {
    return {
      account: state.account,
      version: state.conversation?.id,
      hidden: $("hidden-turns").checked ? 1 : 0,
      alternates: $("alternates").checked ? 1 : 0,
    };
  }

  function inScope(expected) {
    return JSON.stringify(expected) === JSON.stringify(scope());
  }

  function show(title) {
    releasePermissions();
    const host = element("div", undefined, "import-comparison");
    $("evidence-title").textContent = title;
    $("evidence").replaceChildren(host);
    return host;
  }

  function counts(report) {
    const items = report.counts;
    return `${items.added} added · ${items.changed} changed · ${items.removed} removed`;
  }

  function source(heading, side) {
    const view = element("section");
    view.append(element("h3", heading));
    if (!side) {
      view.append(element("p", "Turn unavailable.", "fineprint"));
      return view;
    }
    const text = side.quote ?? side.excerpt;
    if (text !== undefined) {
      view.append(element("blockquote", text || "No indexed text."));
      view.append(button("Open source turn", () => evidence(side.ref)));
    } else {
      view.append(element("p", "Text hidden in this scope.", "fineprint"));
    }
    return view;
  }

  async function open(offset = 0, reviewOffset = 0) {
    const expected = scope();
    if (!expected.version) return;
    const report = await request(query("/api/changes", {
      ...expected, offset, review_offset: reviewOffset,
    }));
    if (!inScope(expected)) return;
    const host = show("Compare imports");
    if (report.previous_version === null) {
      host.append(element("p", "This conversation has one captured version."));
      return;
    }
    host.append(element("p", `Version ${report.previous_version} → ${report.current_version}`));
    host.append(element("p", counts(report), "fineprint"));
    if (!report.items.length) host.append(element("p", "No changed turns on this page.", "fineprint"));
    for (const item of report.items) {
      const detail = element("details", undefined, "snapshots");
      const changes = item.changes.map((value) => value.replaceAll("_", " "));
      detail.append(element("summary", `${item.state} · ${item.node}${changes.length ? ` · ${changes.join(", ")}` : ""}`));
      detail.append(source("Earlier turn", item.previous), source("Current turn", item.current));
      host.append(detail);
    }
    if (offset) host.append(button("First page of changes", () => open(0, reviewOffset)));
    if (report.next_offset !== null)
      host.append(button("More changed turns", () => open(report.next_offset, reviewOffset)));
    const reviews = report.prior_reviews;
    host.append(element("h3", "Earlier kept reviews"));
    if (!reviews.total) host.append(element("p", "No kept reviews in the earlier version.", "fineprint"));
    for (const candidate of reviews.items) {
      const row = element("p");
      const label = candidate.kind.replaceAll("_", " ");
      row.append(button(`Preview ${label} ${candidate.id.slice(-8)}`, () =>
        preview(expected, candidate.id, offset, reviewOffset)));
      host.append(row);
    }
    if (reviewOffset) host.append(button("First page of reviews", () => open(offset, 0)));
    if (reviewOffset + reviews.items.length < reviews.total)
      host.append(button("More earlier reviews", () => open(offset, reviewOffset + reviews.items.length)));
  }

  async function preview(expected, candidate, offset, reviewOffset) {
    const { account, version } = expected;
    const plan = await request(query("/api/carry-forward", { account, version, candidate }));
    if (!inScope(expected)) return;
    const host = show("Preview carry-forward");
    host.append(button("Back to import changes", () => open(offset, reviewOffset)));
    host.append(element("p", counts(plan), "fineprint"));
    host.append(source("Earlier evidence", plan.previous));
    host.append(source("Current turn at the same offsets", plan.current));
    if (plan.previous?.wording) {
      host.append(element("h3", "Earlier reviewed wording"));
      if (plan.previous.title) host.append(element("p", plan.previous.title));
      host.append(element("blockquote", plan.previous.wording));
    }
    if (!plan.eligible) {
      host.append(element("p", reasonText[plan.reason] || "Review the new source individually."));
      return;
    }
    if (plan.already_applied) {
      host.append(element("p", "This wording has already been carried forward."));
      return;
    }
    host.append(element("p", "Carry-forward saves a kept review for this version. Adding it to a bank is a separate action.", "fineprint"));
    const permissionNote = state.reviewMode
      ? button("Enable editing in Review and banks", () => showView("review"))
      : element("p", "Open a review session to carry wording forward.", "fineprint");
    const confirm = button("Carry reviewed wording forward", async () => {
      if (!inScope(expected)) return;
      await review.editing(async () => {
        const result = await review.mutation("/api/review/carry-forward", {
          version, candidate, confirmation: plan.confirmation,
        });
        if (!inScope(expected) || !host.isConnected) return;
        confirm.remove();
        permissionNote.remove();
        releasePermissions();
        host.append(element("p", result.already_applied ? "This wording has already been carried forward." : "Saved as a kept review in this version."));
        host.append(button("Open the kept review", () => {
          showView("review");
          return review.openCandidate(result.candidate);
        }));
        status("Carry-forward saved locally.");
      });
    });
    confirm.dataset.reviewWrite = "true";
    host.append(permissionNote, confirm);
    const updatePermission = () => {
      if (!host.isConnected) { releasePermissions(); return; }
      const permitted = review.permitted();
      permissionNote.hidden = permitted;
      confirm.hidden = !permitted;
      confirm.disabled = !permitted || review.busy;
    };
    document.addEventListener("vault:permission", updatePermission);
    releasePermissions = () => document.removeEventListener("vault:permission", updatePermission);
    updatePermission();
  }

  for (const id of ["alternates", "hidden-turns"])
    $(id).addEventListener("change", () => {
      if ($("evidence").querySelector(".import-comparison")) {
        $("evidence").replaceChildren();
        run(() => open());
      }
    });
  window.localChanges = { open };
})();
