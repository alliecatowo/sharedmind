/** Local-only export readers. These are structural adapters, not provider APIs. */
export const IMPORT_MAX_BYTES = 10 * 1024 * 1024;
export const IMPORT_MAX_CANDIDATES = 250;
export const IMPORT_MAX_SELECTED = 20;
export type ImportFormat =
  "chatgpt" | "claude" | "gemini" | "text" | "json" | "csv";
export type ImportSource = {
  kind: "import";
  label: string;
  reference: string;
  capturedAt?: string;
};
export type ImportCandidate = {
  id: string;
  title: string;
  text: string;
  speaker: string;
  source: ImportSource;
};
export type ImportResult = {
  candidates: ImportCandidate[];
  warnings: string[];
};

const names: Record<ImportFormat, string> = {
  chatgpt: "ChatGPT",
  claude: "Claude",
  gemini: "Gemini activity",
  text: "Text",
  json: "JSON",
  csv: "CSV",
};
type Obj = Record<string, unknown>;
function object(value: unknown): Obj {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Obj)
    : {};
}
function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}
function date(value: unknown): string | undefined {
  if (typeof value !== "string" && typeof value !== "number") return undefined;
  const d = new Date(typeof value === "number" ? value * 1000 : value);
  return Number.isFinite(d.getTime()) ? d.toISOString() : undefined;
}
function clean(value: string, max: number) {
  return value
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .trim()
    .slice(0, max);
}

/** Parse only a selected file; caller must also check File.size before reading. */
export function parseMemoryImport(
  input: string,
  format: ImportFormat,
  fileName: string,
  confirmedGemini = false,
): ImportResult {
  if (/\.(zip|tgz|gz)$/i.test(fileName) || input.startsWith("PK\u0003\u0004"))
    throw new Error(
      "Extract the archive on your device, then choose its conversation JSON file. Archives are not uploaded or opened here.",
    );
  if (
    input.length > IMPORT_MAX_BYTES ||
    new TextEncoder().encode(input).byteLength > IMPORT_MAX_BYTES
  )
    throw new Error(
      "Choose a file up to 10 MiB. For a larger export, locally copy a few chosen conversations into a smaller JSON or text file.",
    );
  if (!input.trim()) throw new Error("This file is empty.");
  const candidates: ImportCandidate[] = [];
  const warnings = new Set<string>();
  const label = clean(`${names[format]} · ${fileName}`, 120);
  let sequence = 0;
  const add = (
    title: string,
    text: string,
    speaker: string,
    reference: string,
    at?: unknown,
    portableLabel?: string,
  ) => {
    const value = text
      .replace(/\r\n?/g, "\n")
      .replace(/\u0000/g, "")
      .trim();
    if (!value) return;
    let rest = value;
    let part = 0;
    while (rest) {
      if (candidates.length >= IMPORT_MAX_CANDIDATES) {
        warnings.add(
          "Review is limited to the first 250 excerpts. To review later content, choose a smaller file containing those conversations.",
        );
        return;
      }
      let end = Math.min(rest.length, 4000);
      if (end < rest.length) {
        // Preserve complete Unicode characters and prefer a nearby word boundary.
        const boundary = Math.max(
          rest.lastIndexOf("\n", end),
          rest.lastIndexOf(" ", end),
        );
        if (boundary > end - 500) end = boundary;
        if (/[\uD800-\uDBFF]/.test(rest[end - 1])) end--;
        warnings.add(
          "Long messages are split into separate excerpts of at most 4,000 characters. Review each part in context.",
        );
      }
      part++;
      candidates.push({
        id: `excerpt-${++sequence}`,
        title:
          clean(title || "Imported excerpt", part > 1 ? 88 : 100) +
          (part > 1 ? ` (part ${part})` : ""),
        text: rest.slice(0, end).trim(),
        speaker,
        source: {
          kind: "import",
          label: portableLabel ?? label,
          reference: portableLabel && part === 1 ? reference : clean(`${reference};part:${part}`, 200),
          ...(date(at) ? { capturedAt: date(at) } : {}),
        },
      });
      rest = rest.slice(end).trim();
    }
  };
  if (format === "text") {
    let heading = fileName.replace(/\.[^.]+$/, "");
    input.split(/\n\s*\n/).forEach((paragraph, i) => {
      const match = paragraph.match(/^#{1,6}\s+([^\n]+)\n?/);
      if (match) heading = match[1];
      add(heading, paragraph, "Unspecified", `paragraph:${i + 1}`);
    });
  } else if (format === "csv") {
    const rows = parseCsv(input);
    const headers = rows.shift()?.map((v) => v.trim().toLowerCase()) ?? [];
    const title = headers.indexOf("title"),
      text = headers.indexOf("text"),
      captured = headers.indexOf("capturedat");
    if (title < 0 || text < 0 || new Set(headers).size !== headers.length)
      throw new Error(
        "CSV needs unique column names including title and text. Optional: capturedAt (ISO timestamp).",
      );
    rows.forEach((row, i) => {
      if (row.length !== headers.length)
        throw new Error(`CSV row ${i + 2} has a different number of columns.`);
      add(row[title], row[text], "Unspecified", `row:${i + 2}`, row[captured]);
    });
  } else {
    let data: unknown;
    try {
      data = JSON.parse(input.replace(/^\uFEFF/, ""));
    } catch {
      throw new Error(
        "This is not valid JSON. Choose the extracted JSON file, or select Text / Markdown for a readable excerpt.",
      );
    }
    const list = Array.isArray(data)
      ? data
      : format === "json" && Array.isArray(object(data).memories)
        ? (object(data).memories as unknown[])
        : null;
    if (!list)
      throw new Error(
        "Expected a JSON array of conversations or entries. For neutral JSON, use an array of {title, text} objects or {memories: [...] }.",
      );
    if (format === "chatgpt") {
      let recognized = false;
      for (const [i, raw] of list.entries()) {
        const conv = object(raw),
          mapping = object(conv.mapping);
        if (
          !conv.mapping ||
          typeof conv.mapping !== "object" ||
          Array.isArray(conv.mapping)
        )
          continue;
        recognized = true;
        let nodes: [string, unknown][];
        if (typeof conv.current_node === "string") {
          nodes = [];
          const seen = new Set<string>();
          let key: string | undefined = conv.current_node;
          while (key && !seen.has(key) && mapping[key]) {
            seen.add(key);
            const node = object(mapping[key]);
            nodes.push([key, node]);
            key = str(node.parent) || undefined;
          }
          nodes.reverse();
        } else {
          nodes = Object.entries(mapping);
          warnings.add(
            "This ChatGPT export has no active branch marker; visible messages may include alternate conversation branches.",
          );
        }
        for (const [key, rawNode] of nodes) {
          const message = object(object(rawNode).message),
            content = object(message.content);
          const role = str(object(message.author).role);
          if (
            !["user", "assistant"].includes(role) ||
            object(message.metadata).is_visually_hidden_from_conversation ===
              true
          )
            continue;
          if (
            content.content_type &&
            !["text", "multimodal_text"].includes(str(content.content_type))
          )
            continue;
          const text = Array.isArray(content.parts)
            ? content.parts.filter((p) => typeof p === "string").join("\n")
            : "";
          add(
            str(conv.title),
            text,
            role === "user" ? "You" : "Assistant",
            `conversation:${clean(str(conv.id) || str(conv.conversation_id) || String(i + 1), 70)};message:${clean(key, 70)}`,
            message.create_time,
          );
        }
      }
      if (!recognized)
        throw new Error(
          "No ChatGPT conversation mapping found. Export layouts can change; choose another format or use selected text excerpts.",
        );
      warnings.add(
        "Only visible text from user and assistant messages is included. Attachments, tool results, and hidden content are excluded.",
      );
    } else if (format === "claude") {
      let recognized = false;
      list.forEach((raw, i) => {
        const conv = object(raw);
        if (!Array.isArray(conv.chat_messages)) return;
        recognized = true;
        conv.chat_messages.forEach((rawMessage, n) => {
          const message = object(rawMessage),
            sender = str(message.sender);
          if (!["human", "assistant"].includes(sender)) return;
          const blocks = Array.isArray(message.content)
            ? message.content
                .filter((v) => object(v).type === "text")
                .map((v) => str(object(v).text))
                .join("\n")
            : "";
          add(
            str(conv.name),
            Array.isArray(message.content) ? blocks : str(message.text),
            sender === "human" ? "You" : "Assistant",
            `conversation:${clean(str(conv.uuid) || String(i + 1), 70)};message:${clean(str(message.uuid) || String(n + 1), 70)}`,
            message.created_at,
          );
        });
      });
      if (!recognized)
        throw new Error(
          "No Claude chat_messages found. Export layouts can change; choose another format or use selected text excerpts.",
        );
      warnings.add(
        "Only human and assistant text is included. Attachments, thinking, and tool blocks are excluded.",
      );
    } else if (format === "gemini") {
      if (!confirmedGemini)
        throw new Error(
          "Confirm this file is your Gemini Apps activity export before reading its entries.",
        );
      list.forEach((raw, i) => {
        const entry = object(raw);
        const products = Array.isArray(entry.products) ? entry.products : [];
        if (
          !products.some(
            (v) =>
              typeof v === "string" && /^(Gemini Apps|Gemini|Bard)$/i.test(v),
          ) ||
          !date(entry.time)
        )
          return;
        add(
          "Gemini activity excerpt",
          str(entry.title),
          "Activity entry",
          `activity:${i + 1}`,
          entry.time,
        );
      });
      warnings.add(
        "Gemini support reads only plain title/time entries marked Gemini Apps, Gemini, or Bard. It does not reconstruct conversations, HTML, media, or response bodies. Entries may include activity labels; edit before saving.",
      );
    } else {
      const envelope = object(data).format;
      const fromVault = envelope === "sharedmind.reviewed-memories.v1" || envelope === "sharedmind.memory-bank.v1";
      const fromLibrary = envelope === "sharedmind.memory-library.v1";
      for (const [i, raw] of list.entries()) {
        const entry = object(raw);
        if (typeof entry.title !== "string" || typeof entry.text !== "string")
          throw new Error(
            `JSON entry ${i + 1} must have string title and text fields.`,
          );
        if (fromVault && /^evidence_[a-f0-9]{64}$/.test(str(entry.candidateId))) {
          add(entry.title, entry.text, "Reviewed memory", str(entry.candidateId), entry.reviewedAt, "SharedMind local vault");
        } else if (fromLibrary && /^[0-9a-f-]{36}$/i.test(str(entry.recordId))) {
          const source = object(entry.source);
          const singleLine = (value: unknown, max: number) =>
            typeof value === "string" && value.length <= max && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value) ? value.trim() : "";
          const label = source.kind === "import" && singleLine(source.label, 120);
          const reference = label && singleLine(source.reference, 200);
          add(entry.title, entry.text, "Saved memory", reference || `note:${entry.recordId}`, source.capturedAt, label || "SharedMind memory library");
        } else {
          add(entry.title, entry.text, "Unspecified", `entry:${i + 1}`, entry.capturedAt);
        }
      }
    }
  }
  if (!candidates.length)
    throw new Error(
      "No supported text excerpts were found. Check the selected format, or save a few chosen passages as a text file.",
    );
  return { candidates, warnings: [...warnings] };
}

/** RFC-style quoted fields, including embedded newlines; never evaluates formulas. */
function parseCsv(input: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [],
    field = "",
    quoted = false,
    closed = false;
  const value = input.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const push = () => {
    row.push(field);
    field = "";
    closed = false;
  };
  for (let i = 0; i < value.length; i++) {
    const c = value[i];
    if (quoted) {
      if (c === '"' && value[i + 1] === '"') {
        field += '"';
        i++;
      } else if (c === '"') {
        quoted = false;
        closed = true;
      } else field += c;
    } else if (c === ",") push();
    else if (c === "\n") {
      push();
      if (row.some(Boolean)) rows.push(row);
      row = [];
    } else if (c === '"' && !field && !closed) quoted = true;
    else {
      if (closed || c === '"')
        throw new Error(
          "CSV has invalid quoting. Use double quotes around fields containing commas or newlines.",
        );
      field += c;
    }
  }
  if (quoted) throw new Error("CSV has an unclosed quoted field.");
  push();
  if (row.some(Boolean)) rows.push(row);
  return rows;
}
