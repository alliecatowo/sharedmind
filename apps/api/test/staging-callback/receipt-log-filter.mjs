/** Filters Wrangler tail JSON to generated control receipts only. */
let buffer = "";
let depth = 0;
let quoted = false;
let escaped = false;
function emitReceipts(event) {
  for (const log of event.logs ?? []) {
    const message = log.message;
    if (!Array.isArray(message) || message[0] !== "sharedmind.control.receipt")
      continue;
    let receipt;
    try {
      receipt =
        typeof message[1] === "string" ? JSON.parse(message[1]) : message[1];
    } catch {
      continue;
    }
    if (
      !receipt ||
      Object.keys(receipt).sort().join(",") !== "receiptId,timestamp"
    )
      continue;
    if (!/^[0-9a-f]{8}-[0-9a-f-]{27}$/.test(receipt.receiptId)) continue;
    if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(receipt.timestamp))
      continue;
    console.log(
      JSON.stringify({
        receiptId: receipt.receiptId,
        timestamp: receipt.timestamp,
      }),
    );
  }
}
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  for (const character of chunk) {
    if (!depth) {
      if (character !== "{") continue;
      buffer = "";
      quoted = false;
      escaped = false;
    }
    buffer += character;
    if (quoted) {
      if (escaped) escaped = false;
      else if (character === "\\") escaped = true;
      else if (character === '"') quoted = false;
    } else if (character === '"') quoted = true;
    else if (character === "{") depth++;
    else if (character === "}") depth--;
    if (depth === 0) {
      try {
        emitReceipts(JSON.parse(buffer));
      } catch {
        /* Drop all non-event output. */
      }
      buffer = "";
    }
    if (buffer.length > 2 * 1024 * 1024) {
      buffer = "";
      depth = 0;
      quoted = false;
    }
  }
});
