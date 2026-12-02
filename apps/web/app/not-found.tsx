import { Header, Footer } from "@/components/shared";
import { Button } from "@/components/ui/button";
export default function NotFound() {
  return (
    <>
      <Header />
      <main className="wrap py-28 text-center">
        <p className="eyebrow">Connection not found</p>
        <h1 className="text-4xl tracking-tight mt-6">
          This page isn’t on the bridge.
        </h1>
        <p className="text-muted-foreground mt-5 mb-7">
          Check the link, or return to your SharedMind account.
        </p>
        <Button asChild>
          <a href="/dashboard/">Open your dashboard</a>
        </Button>
      </main>
      <Footer />
    </>
  );
}
