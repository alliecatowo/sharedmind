"use strict";
(() => {
  const { state, request, element } = window.localVault;
  const $ = (id) => document.getElementById("interview-" + id);
  const counted = (n, label) => n + " " + label + (n === 1 ? "" : "s");
  const format = "sharedmind.interview.v1";
  let items = [],
    source,
    sourceSpeaker,
    generation = 0,
    busy = false;
  const study = () => ({ format, questions: items });
  const api = (action, key, arms, bankRun) =>
    request("/api/interview", {
      account: state.account,
      action,
      study: key,
      ...(arms ? { arms } : {}),
      ...(bankRun ? { bankRun } : {}),
    });
  const say = (text) => {
    $("status").textContent = text;
  };

  function refresh() {
    $("example").hidden =
      !state.demoInterview || state.account !== "Demo" || items.length > 0;
    $("example").disabled = busy;
    const known = $("expect").value === "known";
    $("evidence").hidden = !known;
    $("answer").required = known;
    $("passage").textContent =
      (source && sourceSpeaker
        ? sourceSpeaker + " · " + source.quote
        : source?.quote) ||
      "Open an original turn under Source archive. Select up to 1,200 characters and choose Use selection in a recall question.";
    for (const id of ["packet", "key", "template", "score"])
      $(id).disabled = busy || !items.length;
    const bankEnabled = $("use-bank").checked;
    $("score").disabled ||= !$("arms").files.length && !bankEnabled;
    $("bank-settings").hidden = !bankEnabled;
    $("score").disabled ||=
      bankEnabled &&
      (!$("bank").value || !/^[A-Z][0-9]{1,3}$/.test($("arm-label").value));
    for (const name of ["use-bank", "bank", "arm-label", "method", "arms"])
      $(name).disabled = busy;
    $("add").querySelector("button").disabled = busy || (known && !source);
    $("load").disabled = busy;
    $("questions").replaceChildren(
      ...items.map((item, index) => {
        const row = element("li");
        row.append(element("span", item.question));
        const remove = element("button", "Remove", "quiet");
        remove.type = "button";
        remove.disabled = busy;
        remove.setAttribute("aria-label", "Remove question " + (index + 1));
        remove.addEventListener("click", () => {
          items.splice(index, 1);
          invalidate();
          refresh();
        });
        row.append(remove);
        return row;
      }),
    );
  }
  function invalidate() {
    generation++;
    $("results").replaceChildren();
    $("arms").value = "";
    say("");
  }
  function resetForm() {
    $("question").value = "";
    $("answer").value = "";
    $("expect").value = "unknown";
    source = null;
    sourceSpeaker = "";
  }
  async function work(fn) {
    if (busy) return;
    const current = generation;
    busy = true;
    say("");
    refresh();
    try {
      await fn(() => generation === current);
    } catch (e) {
      if (generation === current) say(e.message);
    } finally {
      if (generation === current) {
        busy = false;
        refresh();
      }
    }
  }
  async function read(file) {
    if (!file || file.size > 320 * 1024)
      throw new Error("Choose an interview JSON file under 320 KiB.");
    try {
      const decoder = new TextDecoder("utf-8", { fatal: true });
      return JSON.parse(decoder.decode(await file.arrayBuffer()));
    } catch {
      throw new Error("The selected file is not readable JSON.");
    }
  }
  function download(file, data) {
    const url = URL.createObjectURL(
      new Blob([JSON.stringify(data, null, 2) + "\n"], {
        type: "application/json",
      }),
    );
    const link = element("a");
    link.download = file;
    link.href = url;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  $("example").addEventListener("click", () =>
    work(async (current) => {
      const key = await request("/api/interview", {
        action: "example",
        account: state.account,
      });
      if (!current()) return;
      items = key.questions;
      $("score-panel").open = true;
      $("use-bank").checked = true;
      $("use-bank").dispatchEvent(new Event("change"));
      say(
        "Two sample questions are ready. Choose a method and score the Fieldwork bank.",
      );
    }),
  );
  $("expect").addEventListener("change", refresh);
  document.addEventListener("vault:account", () => {
    invalidate();
    items = [];
    source = null;
    sourceSpeaker = "";
    busy = false;
    $("panel").open = false;
    $("use-bank").checked = false;
    $("bank").replaceChildren();
    $("arm-label").value = "L1";
    $("load").value = "";
    resetForm();
    refresh();
  });
  document.addEventListener("vault:interview-source", ({ detail }) => {
    if (busy || detail.account !== state.account) return;
    sourceSpeaker = detail.speaker;
    source = {
      ref: detail.ref,
      start: detail.start,
      end: detail.end,
      quote: detail.quote,
    };
    $("expect").value = "known";
    $("panel").open = true;
    refresh();
    $("question").focus();
  });
  $("add").addEventListener("submit", (e) => {
    e.preventDefault();
    work(async (current) => {
      if (items.length >= 40)
        throw new Error("This interview already has 40 questions.");
      const known = $("expect").value === "known";
      const item = {
        id: crypto.randomUUID(),
        question: $("question").value.trim(),
        expectation: known ? "known" : "unknown",
        variants: known
          ? $("answer")
              .value.split(/\r?\n/)
              .map((v) => v.trim())
              .filter(Boolean)
          : [],
        sources: known && source ? [source] : [],
      };
      await api("verify", { format, questions: [item] });
      if (!current()) return;
      items.push(item);
      $("results").replaceChildren();
      $("arms").value = "";
      resetForm();
      say("Question added to this interview.");
      $("question").focus();
    });
  });
  for (const id of ["packet", "key", "template"]) {
    $(id).addEventListener("click", () =>
      work(async (current) => {
        const key = study(),
          verified = await api("verify", key);
        if (!current()) return;
        if (id === "key") download("sharedmind-private-answer-key.json", key);
        if (id === "packet")
          download("sharedmind-questions.json", {
            questions: verified.questions,
          });
        if (id === "template")
          download("sharedmind-responses.json", {
            arm: "A1",
            answers: verified.questions.map((q) => ({
              id: q.id,
              answer: "REPLACE WITH THE ACTUAL ANSWER",
              citations: [],
            })),
          });
        say("Download ready.");
      }),
    );
  }
  $("load").addEventListener("change", () =>
    work(async (current) => {
      const file = $("load").files[0];
      $("load").value = "";
      if (!file) return;
      const key = await read(file);
      if (!current()) return;
      await api("verify", key);
      if (!current()) return;
      if (
        items.length &&
        !window.confirm(
          "Replace the questions in this tab with the selected private answer key?",
        )
      )
        return;
      items = key.questions;
      resetForm();
      $("results").replaceChildren();
      $("arms").value = "";
      say(
        "Private answer key verified against this account’s archived sources.",
      );
    }),
  );
  $("arms").addEventListener("change", () => {
    $("results").replaceChildren();
    refresh();
  });
  document.addEventListener("vault:ready", () => {
    refresh();
    const select = document.getElementById("bank-ask-engine");
    for (const option of select.options) {
      if (option.value !== "lookup") $("method").append(option.cloneNode(true));
    }
  });
  $("use-bank").addEventListener("change", async () => {
    refresh();
    if (!$("use-bank").checked) return;
    const current = generation,
      account = state.account;
    try {
      const result = await request(
        "/api/banks?" + new URLSearchParams({ account }),
      );
      if (current !== generation || account !== state.account) return;
      const options = result.banks.map((bank) => {
        const option = element("option", bank.name + " (" + bank.count + ")");
        option.value = bank.name;
        return option;
      });
      $("bank").replaceChildren(...options);
      if (!options.length)
        say(
          "Create a named bank and add reviewed wording before running a local interview.",
        );
    } catch (error) {
      if (current === generation) say(error.message);
    }
    refresh();
  });
  for (const name of ["bank", "method", "arm-label"])
    $(name).addEventListener("input", () => {
      $("results").replaceChildren();
      refresh();
    });

  async function runBank(current, key) {
    const bank = $("bank").value,
      arm = $("arm-label").value,
      engine = $("method").value;
    const account = state.account;
    const verified = await api("verify", key);
    const selections = [];
    const wording = new Map();
    for (const [index, question] of verified.questions.entries()) {
      if (!current()) return;
      if (Array.from(question.question).length > 800)
        throw new Error(
          "For a local bank run, keep each question within 800 characters.",
        );
      say(
        "Asking the local bank · question " +
          (index + 1) +
          " of " +
          verified.questions.length,
      );
      const result = await request("/api/interview-answer", {
        account,
        name: bank,
        questionId: question.id,
        question: question.question,
        engine,
      });
      if (!current()) return;
      selections.push(result.selection);
      wording.set(question.id, result.wording);
    }
    return { bankRun: { bank, arm, engine, selections }, wording };
  }
  $("score").addEventListener("click", () =>
    work(async (current) => {
      const files = Array.from($("arms").files);
      const local = $("use-bank").checked;
      if (
        files.length + Number(local) < 1 ||
        files.length + Number(local) > 4 ||
        files.reduce((total, file) => total + file.size, 0) > 280 * 1024
      )
        throw new Error(
          "Choose up to four sets of answers, totalling at most 280 KiB.",
        );
      const arms = await Promise.all(files.map(read));
      if (!current()) return;
      const key = study(),
        localRun = local ? await runBank(current, key) : undefined;
      if (!current()) return;
      const result = await api("score", key, arms, localRun?.bankRun);
      if (!current()) return;
      const report = Object.entries(result.arms).map(([name, grade]) => {
        const box = element("section"),
          counts = grade.counts,
          bankRun = result.bank_run?.arm === name ? result.bank_run : null;
        box.append(
          element("h3", "Assistant " + name),
          element(
            "p",
            counts.known_correct +
              " correct · " +
              counts.known_incorrect +
              " incorrect · " +
              counted(counts.unknown_abstained, "expected abstention") +
              " · " +
              counted(counts.unknown_unsupported_answer, "unsupported answer"),
          ),
          element(
            "p",
            counted(
              counts.verified_source_refs + counts.verified_source_quotes,
              "verified citation",
            ) +
              " · " +
              counted(counts.unsupported_citations, "unsupported citation"),
            "fineprint",
          ),
        );
        if (bankRun) {
          const option = Array.from($("method").options).find(
            ({ value }) => value === bankRun.engine,
          );
          box.append(
            element("p", option?.textContent || bankRun.engine, "fineprint"),
            element(
              "p",
              "This run grades the full saved wording. Short answer variants may differ.",
              "fineprint",
            ),
          );
        }
        const list = element("ul");
        for (const row of grade.questions) {
          const q = items.find((q) => q.id === row.id);
          const item = element(
            "li",
            q.question + " — " + row.outcome.replaceAll("_", " "),
          );
          if (bankRun) {
            const wording = localRun.wording.get(row.id);
            if (wording === null) {
              item.append(
                element("p", "The local lookup returned no note.", "fineprint"),
              );
            } else {
              const details = element("details");
              details.append(
                element("summary", "Show wording scored"),
                element("blockquote", wording),
              );
              item.append(details);
            }
          }
          list.append(item);
        }
        box.append(list);
        return box;
      });
      $("results").replaceChildren(...report);
      say("Scored locally against the verified source passages.");
    }),
  );
  refresh();
})();
