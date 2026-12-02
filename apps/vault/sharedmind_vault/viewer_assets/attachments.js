"use strict";
// Imported names/text are always textContent. No remote URL or image is accepted.
(() => {
  const { state, request, query, element } = window.localVault;
  const $ = (id) => document.getElementById(id);
  let offset = 0,
    epoch = 0,
    selected = null,
    busy = false;
  function note(text, error = false) {
    $("attachment-status").textContent = text;
    $("attachment-status").classList.toggle("error", error);
  }
  async function run(action) {
    try {
      await action();
    } catch (error) {
      note(error.message, true);
    }
  }
  function clear() {
    epoch++;
    selected = null;
    $("attachment-detail").replaceChildren(
      element(
        "p",
        "Select an image member. Recognition is temporary and creates no memories.",
        "fineprint",
      ),
    );
  }
  function scope() {
    return {
      account: state.account,
      snapshot: Number($("attachment-snapshot").value),
    };
  }
  async function members(reset = false) {
    if (reset) offset = 0;
    clear();
    const generation = epoch;
    if (!$("attachment-snapshot").value) return;
    note("Reading the selected encrypted archive inventory…");
    const result = await request(
      query("/api/attachments", {
        ...scope(),
        query: $("attachment-query").value,
        limit: 30,
        offset,
      }),
    );
    if (generation !== epoch) return;
    $("attachment-members").replaceChildren(
      ...result.members.map((member) => {
        const image = /\.(png|jpe?g)$/i.test(member.name);
        const button = element("button", undefined, "result");
        button.type = "button";
        button.append(
          element("span", member.name, "result-title"),
          element(
            "span",
            `${Number(member.bytes).toLocaleString()} bytes · ${member.kind}${member.ambiguous ? " · ambiguous" : ""}`,
            "fineprint",
          ),
        );
        button.disabled =
          !image ||
          member.kind !== "file" ||
          member.ambiguous ||
          member.bytes > 8 * 1024 * 1024;
        button.addEventListener("click", () => run(() => inspect(member)));
        return button;
      }),
    );
    $("attachment-previous").disabled = offset === 0;
    $("attachment-next").disabled = offset + 30 >= result.total;
    note(
      `${result.total} matching members · showing ${result.members.length ? offset + 1 : 0}–${offset + result.members.length}. Select an image up to 8 MiB and 12 megapixels.`,
    );
  }
  async function inspect(member) {
    clear();
    selected = { ...scope(), member: member.name };
    const source = selected;
    const host = $("attachment-detail");
    host.replaceChildren();
    host.append(element("h2", member.name));
    const image = element("img", undefined, "attachment-image");
    image.alt = `Selected archived image: ${member.name}`;
    image.src = query("/api/attachment-image", source);
    image.addEventListener("error", () => {
      if (selected === source)
        note(
          "This member could not be safely previewed. Check its format, dimensions, path and integrity.",
          true,
        );
    });
    host.append(
      image,
      element(
        "p",
        "Only this selected image is decoded. Apple Vision runs locally; recognized text can be wrong. No transcript is saved.",
        "fineprint",
      ),
    );
    const recognize = element(
      "button",
      state.appleImageText
        ? "Recognize text on this Mac"
        : "Text recognition requires a Mac",
    );
    recognize.id = "attachment-recognize";
    recognize.type = "button";
    recognize.disabled = !state.appleImageText || busy;
    const omit = element("button", "Clear image and transcription", "quiet");
    omit.type = "button";
    omit.addEventListener("click", clear);
    const actions = element("div", undefined, "paging");
    actions.append(recognize, omit);
    const output = element("div");
    host.append(actions, output);
    if (matchMedia("(max-width: 760px)").matches)
      host.scrollIntoView({ block: "start" });
    recognize.addEventListener("click", () =>
      run(async () => {
        if (busy || selected !== source) return;
        busy = true;
        recognize.disabled = true;
        output.replaceChildren(
          element("p", "Recognizing this image locally…", "fineprint"),
        );
        try {
          const packet = await request("/api/attachment-ocr", source);
          if (selected !== source) return;
          render(packet, output);
          note(
            "Temporary attachment transcription ready. No memories, reviews or bank entries were created.",
          );
        } catch (error) {
          if (selected === source)
            output.replaceChildren(element("p", error.message, "error"));
          throw error;
        } finally {
          busy = false;
          const current = $("attachment-recognize");
          if (current) current.disabled = !state.appleImageText;
        }
      }),
    );
  }
  function render(packet, host) {
    const { result, source } = packet;
    host.replaceChildren(element("h3", "Attachment transcription"));
    host.append(
      element(
        "p",
        "This is machine-recognized attachment text, not an authoritative human statement. Compare it with the image. Clearing this panel discards the result.",
        "fineprint",
      ),
    );
    const transcript = element("textarea");
    transcript.readOnly = true;
    transcript.rows = Math.min(12, Math.max(4, result.lines.length + 1));
    transcript.value = result.text;
    transcript.setAttribute(
      "aria-label",
      "Temporary recognized attachment text",
    );
    host.append(transcript);
    if (!result.text)
      host.append(element("p", "Apple Vision found no text in this image."));
    const proof = element("details");
    proof.append(element("summary", "Source proof and recognition metadata"));
    proof.append(
      element(
        "pre",
        JSON.stringify(
          {
            role: packet.role,
            persisted: packet.persisted,
            source,
            engine: result.engine,
            revision: result.revision,
            orientation: result.orientation,
            coordinate_space: result.coordinate_space,
            language_correction: result.language_correction,
          },
          null,
          2,
        ),
      ),
    );
    proof.querySelector("pre").tabIndex = 0;
    host.append(proof);
    const geometry = element("details");
    geometry.append(
      element(
        "summary",
        `${result.lines.length} recognized lines · confidence and boxes`,
      ),
    );
    const lines = element("ol", undefined, "ocr-lines");
    result.lines.forEach((line) => {
      const item = element("li");
      item.append(
        element("p", line.text),
        element(
          "p",
          `${Math.round(line.confidence * 100)}% confidence · box ${Object.entries(
            line.box,
          )
            .map(([k, v]) => `${k}=${v.toFixed(4)}`)
            .join(", ")} · codepoints ${line.start}–${line.end}`,
          "fineprint",
        ),
      );
      lines.append(item);
    });
    geometry.append(
      element(
        "p",
        "Boxes use Apple Vision’s normalized bottom-left coordinates on the oriented image. Lines retain the engine’s order; confidence is not a factual accuracy score.",
        "fineprint",
      ),
      lines,
    );
    host.append(geometry);
  }
  function account() {
    clear();
    offset = 0;
    $("attachment-members").replaceChildren();
    $("attachment-query").value = "";
    $("attachment-snapshot").replaceChildren(
      ...state.snapshots
        .filter((s) => s.account === state.account)
        .map((s) => {
          const option = element("option", `#${s.id} · ${s.filename}`);
          option.value = s.id;
          return option;
        }),
    );
    note(
      "Choose a source snapshot, then list its members. Nothing is scanned outside the encrypted archive.",
    );
    $("attachment-previous").disabled = true;
    $("attachment-next").disabled = true;
  }
  $("attachment-filter").addEventListener("submit", (event) => {
    event.preventDefault();
    run(() => members(true));
  });
  $("attachment-snapshot").addEventListener("change", () => {
    clear();
    $("attachment-members").replaceChildren();
    note("List members in the selected snapshot.");
  });
  $("attachment-previous").addEventListener("click", () => {
    offset = Math.max(0, offset - 30);
    run(() => members());
  });
  $("attachment-next").addEventListener("click", () => {
    offset += 30;
    run(() => members());
  });
  document.addEventListener("vault:ready", account);
  document.addEventListener("vault:account", account);
})();
