import Link from "next/link";
import { Footer, Header } from "@/components/shared";
import { StudioPilotForm } from "@/components/studio-pilot-form";

export const metadata = {
  title: "Studio pilot",
  description: "Try a two-week SharedMind project handoff with a teammate, client or freelancer.",
};

export default function PilotPage() {
  return (
    <>
      <Header />
      <main id="main-content" className="wrap grid gap-10 py-12 md:grid-cols-2 md:gap-16 md:py-20">
        <section className="max-w-lg">
          <h1 className="font-serif text-5xl leading-tight tracking-tight md:text-6xl">The studio pilot</h1>
          <p className="mt-6 text-xl leading-relaxed">When a client changes a decision, how does the next person find out?</p>
          <p className="mt-4 leading-relaxed text-muted-foreground">Bring one project and a collaborator. Over two weeks, try passing a decision between your assistants, changing it, and checking whether the next person can find the current wording and its source.</p>
          <p className="mt-4 leading-relaxed text-muted-foreground">The pilot is free. We’re testing a follow-on price of $29 per studio per month for up to five people. Sending an inquiry creates no subscription.</p>
          <Link className="text-link mt-6 inline-block" href="/sample-project/">Try a fictional project first <span aria-hidden="true">↗</span></Link>
        </section>
        <section aria-labelledby="pilot-form-title" className="border-t pt-6">
          <h2 id="pilot-form-title" className="mb-5 font-serif text-3xl">Ask about the pilot</h2>
          <StudioPilotForm />
        </section>
      </main>
      <Footer />
    </>
  );
}
