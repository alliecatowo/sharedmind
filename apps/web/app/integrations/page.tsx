import Link from "next/link";
import { Bot, ExternalLink, Layers2 } from "lucide-react";
import { Header, Footer } from "@/components/shared";
import { Card, CardHeader, CardTitle, CardContent } from "@/components/ui/card";
import { runtimeProviders } from "@/lib/runtime-providers";

export const metadata = { title: "AI integrations" };

export default function Integrations() {
  return (
    <>
      <Header />
      <main className="wrap section">
        <div className="section-top">
          <div>
            <h1 className="text-4xl tracking-tight font-semibold">
              AI integrations
            </h1>
            <p>
              Where SharedMind can reach an existing assistant, and what still
              needs a live test.
            </p>
          </div>
        </div>
        <p className="mb-7"><Link className="text-link" href="/install/">Install SharedMind</Link></p>
        <div className="grid gap-5 md:grid-cols-2">
          {runtimeProviders.map((provider) => (
            <Card key={provider.name}>
              <CardHeader>
                <div className="flex items-center gap-3">
                  <span className="vault-icon">
                    {provider.status === "verified" ? <Bot /> : <Layers2 />}
                  </span>
                  <CardTitle>{provider.name}</CardTitle>
                </div>
              </CardHeader>
              <CardContent className="space-y-4">
                <p className="text-sm font-medium text-primary">
                  {provider.status === "verified"
                    ? "Live SharedMind test completed"
                    : provider.status === "documented"
                      ? "Documented by provider"
                      : "Research · no live SharedMind connection"}
                </p>
                <p>{provider.summary}</p>
                <p className="text-sm text-muted-foreground">
                  <strong>Next test. </strong>
                  {provider.nextTest}
                </p>
                <div className="flex flex-wrap gap-3">
                  {provider.sources.map((source) => (
                    <a
                      key={source.url}
                      href={source.url}
                      target="_blank"
                      rel="noreferrer"
                      className="text-link inline-flex items-center gap-1 text-sm"
                    >
                      {source.label}
                      <ExternalLink size={13} />
                    </a>
                  ))}
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      </main>
      <Footer />
    </>
  );
}
