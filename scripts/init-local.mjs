import { randomBytes } from "node:crypto";
import { writeFile } from "node:fs/promises";
const path = new URL("../apps/api/.dev.vars", import.meta.url);
try {
  await writeFile(
    path,
    "CONTENT_KEY=" + randomBytes(32).toString("base64") + "\n",
    { flag: "wx", mode: 0o600 },
  );
  console.log("Created a local content encryption key.");
} catch (error) {
  if (error.code !== "EEXIST") throw error;
  console.log("Local development secrets already exist.");
}
