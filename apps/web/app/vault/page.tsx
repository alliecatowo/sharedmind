import Link from "next/link";
import { MemoryImport } from "@/components/memory-import";
import Image from "next/image";
import { Archive, FileSearch, NotebookPen } from "lucide-react";
import { Button } from "@/components/ui/button";
import { CopyButton, Footer, Header } from "@/components/shared";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

export const metadata = { title: "Local vault" };

export default function VaultGuide() {
  return (
    <>
      <Header />
      <main className="wrap section space-y-8">
        <section className="max-w-2xl space-y-3">
          <h1 className="text-4xl font-semibold tracking-tight">Your local vault</h1>
          <p className="text-muted-foreground">Keep a complete conversation export on your computer. Search its original turns and choose the wording your assistants can use.</p>
        </section>
        <div className="grid items-start gap-6 lg:grid-cols-[minmax(18rem,0.8fr)_minmax(0,1.25fr)]">
        <Card>
          <CardHeader><CardTitle>Open the sample notebook</CardTitle></CardHeader>
          <CardContent className="space-y-4">
            <p>Open the fictional notebook on your Mac, or use the command below from your private SharedMind checkout with <code>uv</code> installed.</p>
            <div className="flex flex-wrap gap-2">
              <MemoryImport mode="download" />
              <Button asChild variant="outline"><a href="sharedmind-vault://demo">Open Mac demo</a></Button>
              <Button asChild variant="outline"><a href="https://github.com/alliecatowo/sharedmind/releases/tag/vault-v0.3.0">Private alpha download</a></Button>
            </div>
            <p className="text-sm text-muted-foreground">The packaged Mac app includes its runtime. This build uses a local ad-hoc signature and was tested on Apple Silicon with macOS 27.</p>
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-md bg-muted p-4">
              <code>pnpm vault:demo</code><CopyButton text="pnpm vault:demo" label="Copy demo command" />
            </div>
            <p className="text-sm text-muted-foreground">Search for “footbridge” to find the original recording location. Open Review and banks to see the notebook decision and change which wording belongs in Fieldwork.</p>
            <a className="text-link" href="https://github.com/alliecatowo/sharedmind/blob/main/apps/vault/README.md">Setup and commands in the private repository</a>
          </CardContent>
        </Card>
        <figure className="space-y-2">
          <a href="/vault-preview.png" aria-label="View the full-size local memory review screen">
            <Image src="/vault-preview.png" width={1190} height={840} unoptimized alt="The local notebook with two pending memories and their source-linked review form" className="h-auto w-full rounded-xl border" />
          </a>
          <figcaption className="text-sm text-muted-foreground">The fictional notebook in the offline review screen.</figcaption>
        </figure>
        </div>
        <div className="grid gap-4 md:grid-cols-3">
          <Card><CardHeader><Archive aria-hidden="true" /><CardTitle>Preserve the export</CardTitle></CardHeader><CardContent>Capture the original ZIP or JSON in an encrypted file. Restore the exact bytes later, including attachments packaged with the export.</CardContent></Card>
          <Card><CardHeader><FileSearch aria-hidden="true" /><CardTitle>Check the source</CardTitle></CardHeader><CardContent>Open a search result to see its conversation, branch and original message. Each proposed memory links to its supporting quote.</CardContent></Card>
          <Card><CardHeader><NotebookPen aria-hidden="true" /><CardTitle>Choose what travels</CardTitle></CardHeader><CardContent>Keep or edit a proposal, add it to a named bank, then import selected entries into your <Link className="text-link" href="/memories/">memory library</Link>.</CardContent></Card>
        </div>
      </main>
      <Footer />
    </>
  );
}
