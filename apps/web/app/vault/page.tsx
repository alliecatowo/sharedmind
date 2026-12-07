import Link from "next/link";
import { MemoryImport } from "@/components/memory-import";
import Image from "next/image";
import { Archive, ArrowLeft, FileSearch, NotebookPen } from "lucide-react";
import { Button } from "@/components/ui/button";
import { CopyButton, Footer, Header } from "@/components/shared";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

export const metadata = { title: "Local vault" };

export default function VaultGuide() {
  return (
    <>
      <Header />
      <main className="wrap section space-y-8">
        <Link href="/" className="text-link inline-flex items-center gap-2 text-sm">
          <ArrowLeft aria-hidden="true" className="size-4" />
          Back to home
        </Link>
        <section className="max-w-2xl space-y-3">
          <h1 className="text-4xl font-semibold tracking-tight">Your local vault</h1>
          <p className="text-muted-foreground">Keep a complete conversation export on your computer. Search its original turns and choose the wording your assistants can use.</p>
        </section>
        <div className="grid items-start gap-6 lg:grid-cols-[minmax(18rem,0.8fr)_minmax(0,1.25fr)]">
          <div className="grid min-w-0 gap-6">
            <Card>
              <CardHeader><CardTitle>Browser notebook</CardTitle></CardHeader>
              <CardContent className="space-y-4">
                <p>Try the fictional field notebook or choose your own file. Review, edit and download selected notes. No account or installation needed.</p>
                <p className="text-sm text-muted-foreground">Your working copy stays in this tab until you close the notebook. Download any notes you want to keep.</p>
                <MemoryImport mode="download" />
              </CardContent>
            </Card>
            <Card>
              <CardHeader><CardTitle>Mac Vault for Apple silicon</CardTitle></CardHeader>
              <CardContent className="space-y-4">
                <p>The Mac app saves your full export in an encrypted archive. Download the Mac ZIP from the SharedMind release on GitHub.</p>
                <div className="flex flex-wrap gap-2">
                  <Button asChild variant="outline"><a href="https://github.com/alliecatowo/sharedmind/releases/tag/vault-v0.6.0">Mac alpha release on GitHub</a></Button>
                  <Button asChild variant="outline"><a href="sharedmind-vault://demo">Open installed Mac demo</a></Button>
                </div>
                <p className="text-sm text-muted-foreground">Download the macOS 27 arm64 ZIP, double-click it to extract the app, then move SharedMind Vault to Applications. Open it and choose “Try the demo”. This alpha uses an ad-hoc signature. If your Mac requires a notarized app, you can use the browser notebook above.</p>
                <p className="text-sm text-muted-foreground">From a source checkout with <code>uv</code> installed, open the same demo with this command.</p>
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-md bg-muted p-4">
                  <code>pnpm vault:demo</code><CopyButton text="pnpm vault:demo" label="Copy demo command" />
                </div>
                <p className="text-sm text-muted-foreground">The demo opens the Tideway field notebook. Choose “Inspect turn” beneath a passage to see its original record. Open “Review and banks” to choose which wording belongs in Fieldwork.</p>
                <section id="project-cli" className="space-y-3 border-t pt-4">
                  <h3 className="font-semibold">Install the command-line project reader</h3>
                  <p className="text-sm">Download the <a className="text-link" href="https://github.com/alliecatowo/sharedmind/releases/download/vault-v0.6.0/sharedmind_vault-0.6.0-py3-none-any.whl">Vault 0.6.0 Python wheel</a>. Compare its SHA-256 with the <a className="text-link" href="https://github.com/alliecatowo/sharedmind/releases/download/vault-v0.6.0/SHA256SUMS">release checksums</a>. In the download folder, install it with uv.</p>
                  <div className="flex flex-wrap items-center justify-between gap-3 rounded-md bg-muted p-4">
                    <code className="min-w-0 break-all">uv tool install --python 3.14 ./sharedmind_vault-0.6.0-py3-none-any.whl</code>
                    <CopyButton text="uv tool install --python 3.14 ./sharedmind_vault-0.6.0-py3-none-any.whl" label="Copy wheel install command" />
                  </div>
                  <p className="text-sm">To ask about a live project, enable Apple Intelligence and install the Swift command-line tools on your Mac. Then <Link className="text-link" href="/install/#projects">connect a read-only project key</Link> and run <code>sharedmind-vault project ask</code>.</p>
                </section>
                <a className="text-link" href="https://github.com/alliecatowo/sharedmind/blob/main/apps/vault/README.md">Mac setup and commands on GitHub</a>
              </CardContent>
            </Card>
          </div>
          <figure className="space-y-2">
            <a href="/vault-reader-preview.webp" aria-label="View the full-size Mac Vault conversation reader">
              <Image src="/vault-reader-preview.webp" width={1320} height={810} unoptimized alt="The Mac Vault showing Tideway in the source list and its field notes beside a footbridge illustration" className="h-auto w-full rounded-xl border" />
            </a>
            <figcaption className="text-sm text-muted-foreground">The fictional Tideway notebook open in the Mac Vault. Each passage links to its original turn.</figcaption>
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
