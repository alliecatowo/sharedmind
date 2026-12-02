"use strict";
(() => {
  const $ = (id) => document.getElementById("reply-" + id);
  const { element } = window.localVault;
  const review = window.localReview;
  let bank = "",
    flow = "",
    preview = "",
    stage = "begin",
    generation = 0,
    busy = false;

  function render() {
    const ready = review.permitted();
    $("panel").hidden = !bank || !window.localVault.state.reviewMode;
    $("help").textContent = ready
      ? "Only the wording you choose goes to SharedMind. You approve the draft there before your contact receives it."
      : "Enable editing for this account to prepare a reply.";
    for (const name of ["begin", "connect", "choose", "preview"]) {
      $(name).hidden =
        !ready ||
        (stage !== name && !(name === "choose" && stage === "preview"));
    }
    $("cancel").hidden = !ready || stage === "begin";
    $("approvals").hidden = stage !== "done";
    $("panel")
      .querySelectorAll("input,button")
      .forEach((n) => {
        n.disabled = !ready || busy;
      });
  }

  function reset() {
    generation++;
    flow = "";
    preview = "";
    stage = "begin";
    busy = false;
    for (const name of ["url", "code", "terms"]) $(name).value = "";
    for (const name of ["question", "peer", "wording", "options", "status"])
      $(name).replaceChildren();
    for (const name of ["consent", "approvals"])
      $(name).removeAttribute("href");
    render();
  }

  const path = "/api/review/local-reply";
  function abandon() {
    if (flow && review.permitted()) {
      // Only the matching old flow can be closed. Starting a new one also clears it.
      review.mutation(path, { action: "cancel", bank, flow }).catch(() => {});
    }
    reset();
  }

  async function perform(action, fields, complete) {
    if (busy || !review.permitted()) return;
    const current = generation;
    if (action === "search" || action === "preview") {
      stage = "choose";
      preview = "";
      $("wording").replaceChildren();
    }
    busy = true;
    $("status").textContent = "";
    render();
    try {
      const result = await review.mutation(path, {
        action,
        bank,
        ...(flow ? { flow } : {}),
        ...fields,
      });
      if (current === generation) complete(result);
    } catch (error) {
      if (current === generation) $("status").textContent = error.message;
    } finally {
      if (current === generation) {
        busy = false;
        render();
      }
    }
  }

  function choices(options) {
    stage = "choose";
    preview = "";
    $("wording").replaceChildren();
    $("options").replaceChildren();
    if (!options.length) {
      $("status").textContent =
        "No matching bank entries. Try a word from a reviewed note.";
    }
    for (const note of options) {
      const item = element("button", note.title, "quiet");
      item.type = "button";
      item.addEventListener("click", () =>
        perform("preview", { candidate: note.id }, (result) => {
          preview = result.preview;
          $("wording").textContent = result.wording;
          stage = "preview";
        }),
      );
      $("options").append(item);
    }
  }

  function submit(id, fn) {
    $(id).addEventListener("submit", (e) => {
      e.preventDefault();
      fn();
    });
  }
  submit("begin", () =>
    perform("begin", { url: $("url").value.trim() }, (result) => {
      flow = result.flow;
      $("consent").href = result.consentUrl;
      stage = "connect";
    }),
  );
  submit("connect", () => {
    const code = $("code").value.trim();
    $("code").value = "";
    return perform("connect", { code }, (result) => {
      $("consent").removeAttribute("href");
      $("peer").textContent =
        result.peer.displayName + " (@" + result.peer.handle + ")";
      $("question").textContent = result.question;
      choices(result.options);
    });
  });
  submit("search", () =>
    perform("search", { query: $("terms").value.trim() }, (r) =>
      choices(r.options),
    ),
  );
  $("send").addEventListener("click", () =>
    perform("send", { preview }, (r) => {
      reset();
      stage = "done";
      $("approvals").href = r.approvalsUrl;
      $("status").textContent =
        "Your draft is awaiting your approval in SharedMind.";
      render();
    }),
  );
  $("cancel").addEventListener("click", abandon);
  document.addEventListener("vault:bank", (e) => {
    if (bank !== e.detail.name) {
      abandon();
      bank = e.detail.name;
    }
    render();
  });
  document.addEventListener("vault:account", () => {
    bank = "";
    reset();
  });
  document.addEventListener("vault:permission", () => {
    if (!review.permitted() && stage !== "begin") reset();
    else render();
  });
  render();
})();
