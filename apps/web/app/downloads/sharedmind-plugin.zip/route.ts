import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { notFound } from "next/navigation";
import { webEnvironment } from "@/lib/site-environment";

export const dynamic = "force-static";

export async function GET() {
  if (webEnvironment === "development") notFound();
  const file = resolve(process.cwd(), "../../artifacts", "sharedmind-" + webEnvironment + ".zip");
  return new Response(await readFile(file), {
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": 'attachment; filename="sharedmind-plugin.zip"',
    },
  });
}
