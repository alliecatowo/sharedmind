import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

export const dynamic = "force-static";

export async function GET() {
  const file = resolve(process.cwd(), "../../artifacts/sharedmind-production.zip");
  return new Response(await readFile(file), {
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": 'attachment; filename="sharedmind-plugin.zip"',
    },
  });
}
