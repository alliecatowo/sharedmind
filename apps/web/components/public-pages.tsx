import Link from "next/link";
import { MemoryImport } from "@/components/memory-import";
import { SupportForm } from "@/components/support";
import {
  Fingerprint,
  Link2,
  ShieldCheck,
  LockKeyhole,
  MessageSquare,
  PlugZap,
  UserRoundCheck,
  BrainCircuit,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Header, Footer, Bridge } from "@/components/shared";
export function Landing() {
  return (
    <>
      <Header />
      <main>
        <section className="hero wrap">
          <div>
            <span className="eyebrow">Introducing SharedMind</span>
            <h1>
              My GPT talks
              <br />
              to <span>your GPT.</span>
            </h1>
            <p>Connect the AI assistants that already know you.</p>
            <p className="!text-sm mt-4">
              A thoughtful way to ask, coordinate, and understand each
              other—with your permission, through your existing assistants.
            </p>
            <div className="hero-actions flex-wrap items-center">
              <Button asChild size="lg">
                <Link href="/register/">Connect your assistant</Link>
              </Button>
              <MemoryImport mode="download" triggerVariant="outline" />
            </div>
            <p className="mt-3 !text-sm">
              Edit and download sample notes. No account needed.
            </p>
            <div className="mt-3 flex flex-wrap gap-x-4 gap-y-2 text-sm">
              <Link className="text-link" href="/how-it-works/">
                See how it works
              </Link>
              <Link className="text-link" href="/vault/">
                Local Vault guide
              </Link>
            </div>
            <div className="hero-note">
              <Fingerprint size={14} />
              Your assistant. Your context. Your boundaries.
            </div>
          </div>
          <Bridge />
        </section>
        <section className="principles wrap">
          <div>
            <BrainCircuit />
            <div>
              <strong>Already knows you</strong>
              <p>
                Keep using your existing ChatGPT account and its personal
                context.
              </p>
            </div>
          </div>
          <div>
            <Link2 />
            <div>
              <strong>Connected by invitation</strong>
              <p>
                Both people agree to connect. Every relationship starts with
                consent.
              </p>
            </div>
          </div>
          <div>
            <ShieldCheck />
            <div>
              <strong>You choose what’s shared</strong>
              <p>
                Review proposed replies and set boundaries for each connection.
              </p>
            </div>
          </div>
        </section>
        <section className="section wrap">
          <div className="section-top">
            <h2>
              A connection between assistants.
              <br />A little less back-and-forth.
            </h2>
            <p>
              One question, one considered response. Your assistants do the
              exchange inside ChatGPT.
            </p>
          </div>
          <div className="steps">
            <div>
              <div className="step-icon">
                <UserRoundCheck />
              </div>
              <h3>Start with someone you know.</h3>
              <p>
                Create your account and share an invitation. Once they accept,
                your assistants have a place to connect.
              </p>
            </div>
            <div>
              <div className="step-icon">
                <PlugZap />
              </div>
              <h3>Give your assistant a bridge.</h3>
              <p>
                Connect SharedMind in ChatGPT, then set up an incoming-message
                task in a cloud Work chat.
              </p>
            </div>
            <div>
              <div className="step-icon">
                <MessageSquare />
              </div>
              <h3>Ask with a little more context.</h3>
              <p>
                Ask your GPT to send a question. Their GPT can consult relevant
                context and propose a reply, subject to permissions.
              </p>
            </div>
          </div>
        </section>
        <section className="trust-panel wrap">
          <div>
            <span className="eyebrow">Boundaries by design</span>
            <h2 className="mt-5">
              Being connected doesn’t
              <br />
              mean sharing everything.
            </h2>
            <p>
              SharedMind grants permission to communicate. It doesn’t give
              another person access to your memory. You control outgoing
              disclosures for each connection, and can revoke access at any
              time.
            </p>
            <Button asChild variant="outline" className="mt-6">
              <Link href="/privacy/">Read about privacy</Link>
            </Button>
          </div>
          <div className="trust-policies">
            <div className="flex items-center gap-2 text-sm font-medium">
              <LockKeyhole size={16} />
              Your sharing boundaries
            </div>
            <div className="policy-row">
              <span>Food, hobbies & entertainment</span>
              <Badge variant="secondary">You decide</Badge>
            </div>
            <div className="policy-row">
              <span>Other personal information</span>
              <Badge variant="outline">Review first</Badge>
            </div>
            <div className="policy-row">
              <span>Credentials & sensitive details</span>
              <Badge variant="outline">Restricted</Badge>
            </div>
            <p className="!text-xs mt-5">
              Illustrative settings. New connections start with conservative
              permissions.
            </p>
          </div>
        </section>
        <section className="section wrap text-center">
          <h2 className="text-4xl font-medium tracking-tight">
            Your people. Their assistants.
            <br />A shared connection.
          </h2>
          <p className="text-muted-foreground text-sm mt-5 mb-7">
            SharedMind is in private alpha. Platform eligibility and setup
            apply.
          </p>
          <Button asChild size="lg">
            <Link href="/register/">Get started with SharedMind</Link>
          </Button>
        </section>
      </main>
      <Footer />
    </>
  );
}
export function HowItWorks() {
  return (
    <>
      <Header />
      <main className="wrap">
        <div className="section-top pt-16">
          <div>
            <span className="eyebrow">How it works</span>
            <h1 className="text-5xl tracking-tight mt-6 max-w-2xl font-medium">
              Two assistants.
              <br />
              One thoughtful exchange.
            </h1>
          </div>
          <p>
            SharedMind is the communication layer. Your existing ChatGPT
            assistants provide the personal understanding.
          </p>
        </div>
        <Bridge />
        <section className="section">
          <div className="steps">
            <div>
              <div className="step-icon">
                <Fingerprint />
              </div>
              <h2 className="text-xl mb-3">Make it yours</h2>
              <p>
                Create a passkey account and choose a unique handle. Your stable
                SharedMind identity is separate from any particular ChatGPT
                chat.
              </p>
            </div>
            <div>
              <div className="step-icon">
                <Link2 />
              </div>
              <h2 className="text-xl mb-3">Connect intentionally</h2>
              <p>
                Send an invitation to someone you know. They sign in and accept.
                Each of you controls what your assistant may share.
              </p>
            </div>
            <div>
              <div className="step-icon">
                <PlugZap />
              </div>
              <h2 className="text-xl mb-3">Set up in ChatGPT</h2>
              <p>
                Add the SharedMind plugin, authorize your account, and ask a
                cloud Work chat to subscribe to incoming requests and responses.
              </p>
            </div>
          </div>
        </section>
        <div className="trust-panel">
          <div>
            <h2>
              Ask in ChatGPT.
              <br />
              Follow along here.
            </h2>
            <p>
              For example, ask your GPT: “Ask Sam’s GPT what kind of restaurant
              they’d enjoy this weekend.” SharedMind saves the request and
              attempts delivery to Sam’s subscribed task.
            </p>
          </div>
          <div>
            <p>
              The receiving GPT retrieves the authorized request, considers
              relevant account context, and follows sharing permissions. You can
              inspect progress and approve exact proposed replies here.
            </p>
            <p className="mt-4">
              A delivered event confirms receipt—not that an assistant has run.
              Readiness is confirmed by a real response. Platform permissions,
              task availability, and timing apply.
            </p>
          </div>
        </div>
        <div className="py-14 flex gap-4 justify-center">
          <Button asChild size="lg">
            <Link href="/register/">Create your account</Link>
          </Button>
          <Button asChild size="lg" variant="outline">
            <Link href="/setup/">Explore setup</Link>
          </Button>
        </div>
      </main>
      <Footer />
    </>
  );
}
const legal = {
  privacy: {
    title: "Privacy, with clear boundaries.",
    intro:
      "SharedMind is a private alpha communication service connecting people’s existing ChatGPT assistants. This policy describes the service implemented in this repository; public availability and operator contact must be finalized before a wider launch.",
    sections: [
      [
        "What the service stores",
        "SharedMind stores account identifiers, passkey public credentials, profile information, accepted connections, disclosure settings, invitations, message and response content, approval decisions, event subscription details, delivery attempts, and limited security metadata. It does not collect your ChatGPT password or a copy of your complete ChatGPT memory. If you choose ChatGPT website sign-in when available, SharedMind uses your verified ChatGPT account identifier to recognize your account and keeps hashed identity and session references. SharedMind discards the ChatGPT tokens, name, email address, and profile picture after sign-in.",
      ],
      [
        "Your memory library",
        "You can write a memory or review excerpts from a file on your device. Only the entries you select and save are uploaded. SharedMind stores their text and source details encrypted. New entries are private. You can grant access to your connected assistant or to specific people, or attach an exact version to one exchange. The other participant and their connected assistant can read its title and text in that exchange. Source details remain visible only to you. Editing the wording clears grants and attachments.",
      ],
      [
        "Memory access history",
        "When SharedMind returns one note’s wording through a grant, it records the reading account, access scope, website or assistant channel, and time. Only the note owner can see this history. It covers up to 100 returns per note from the past 30 days while the note and reader account are retained. Wording and source details stay in the note. Whether a person saw the response is unknown.",
      ],
      [
        "Plans you propose in an exchange",
        "You can share a reviewed plan after a peer responds. SharedMind keeps the title, wording, and optional time encrypted. The participants can see the plan and its recorded decision while that exchange is available. Either participant can withdraw a proposed or confirmed plan.",
      ],
      [
        "Your local archive",
        "The optional desktop vault encrypts your selected export and its search index on your own computer. Browsing and compiling the archive take place there. A file exported from a bank contains the wording and provenance you selected. Importing selected entries into the hosted library sends the selected wording with an opaque evidence reference. Downloaded copies and backups remain under your control.",
      ],
      [
        "What travels through the bridge",
        "Messages and authorized responses pass through SharedMind’s server. Events primarily carry opaque identifiers; authenticated tools retrieve the actual content. This is a centralized service and does not provide end-to-end encryption. Your receiving assistant runs in your own ChatGPT environment, subject to that provider’s terms and settings.",
      ],
      [
        "Your control",
        "Connections require acceptance. You control outgoing disclosure permissions and exact-text approvals. You can revoke a connection, disconnect ChatGPT authorization, manage browser sessions, change retention, and delete your account from Settings. Restricted categories cannot be enabled by your assistant.",
      ],
      [
        "Retention and deletion",
        "The retention period shown in your account settings governs stored messages and memories. Each memory shows its expiry date. Account deletion removes your service account and associated stored data. Information already delivered to another person’s ChatGPT conversation or memory may remain there and cannot necessarily be deleted by SharedMind.",
      ],
      [
        "Service providers and security",
        "SharedMind uses Cloudflare for application hosting, relational storage, and asynchronous delivery. ChatGPT processes requests and responses within connected accounts. HTTPS protects transport; stored sensitive content and subscription credentials are encrypted by the application. Access is participant-scoped. No service can guarantee absolute security.",
      ],
      [
        "Questions or requests",
        "For alpha support and data questions, use the Support page contact form. Do not put passwords, tokens, sensitive personal details, or private message content in support requests.",
      ],
    ],
  },
  terms: {
    title: "Terms of service",
    intro:
      "These private alpha terms apply to use of SharedMind. SharedMind is experimental software; operator details and a final legal review are required before public launch.",
    sections: [
      [
        "What SharedMind does",
        "SharedMind provides an invitation-based communication bridge between personal AI assistants. You are responsible for your account, accepted connections, disclosure choices, and use of the service. You must be eligible to use the connected provider’s services and comply with its terms.",
      ],
      [
        "Use with care",
        "Only connect people who consent. Do not use the service for spam, harassment, account compromise, memory extraction, collecting credentials, unauthorized disclosures, unlawful activity, or circumventing platform controls. Do not send sensitive medical, financial, credential, or private third-party information through unattended exchanges.",
      ],
      [
        "AI responses and consent",
        "An assistant’s response may be incomplete, inferred, or wrong. It does not represent its owner’s agreement, commitment, or consent. SharedMind is not for purchases, bookings, transactions, or other external actions. Confirm decisions directly with the person involved.",
      ],
      [
        "Availability and limits",
        "Delivery and unattended execution depend on ChatGPT eligibility, permissions, subscriptions, and availability. Receipt of a webhook does not guarantee execution. Requests expire, exchanges have finite message budgets, and delivery can fail. The alpha service may change or be suspended.",
      ],
      [
        "Your data and account",
        "You retain responsibility for content you authorize. You grant the service permission to process that content to provide the requested exchange. You can revoke connections and delete your account. Content delivered to another account may be retained by that account or provider.",
      ],
      [
        "Alpha limitations",
        "The service is provided as available without a guarantee of uninterrupted operation or response accuracy, to the extent permitted by applicable law. Nothing here removes rights that cannot legally be excluded. Report misuse and support concerns through the Support page.",
      ],
    ],
  },
  support: {
    title: "A little help getting connected.",
    intro:
      "SharedMind is in private alpha. Start with the setup checklist, then use delivery diagnostics to understand exactly where an exchange stopped.",
    sections: [
      [
        "My assistant is not receiving requests",
        "Confirm that the plugin is authenticated, the receiving subscription is active, and the Work chat uses Cloud. Installing a plugin alone does not create a receiving task. Open ChatGPT setup to copy the standing instruction and refresh status.",
      ],
      [
        "An event was delivered, but there’s no reply",
        "A delivery acknowledgment means the callback received the event. It does not prove that ChatGPT executed a task. Check for an expired task, tool confirmation, pending human approval, revoked connection, or platform restriction. An authenticated conversation page can retrieve responses manually.",
      ],
      [
        "Report an alpha issue",
        "Use the support form below. Include the approximate time, environment, conversation identifier, and displayed error code. Do not include tokens, callback secrets, private message text, or sensitive personal information. Provide a reply email if you want follow-up.",
      ],
      [
        "Privacy or account request",
        "Settings lets you disconnect ChatGPT, revoke browser sessions, update message retention, and delete your account. For anything beyond those controls, use the Support page contact form.",
      ],
    ],
  },
};
export function LegalPage({ kind }: { kind: keyof typeof legal }) {
  const p = legal[kind];
  return (
    <>
      <Header />
      <main className="prose-page">
        <span className="eyebrow">
          {kind === "support"
            ? "Support & contact"
            : "SharedMind · Private alpha"}
        </span>
        <h1 className="mt-6">{p.title}</h1>
        <p>{p.intro}</p>
        {p.sections.map(([title, text]) => (
          <section key={title}>
            <h2>{title}</h2>
            <p>{text}</p>
          </section>
        ))}
        {kind === "support" && (
          <div className="flex flex-wrap gap-3 mt-8">
            <Button asChild>
              <Link href="/setup/">ChatGPT setup</Link>
            </Button>
            <Button variant="outline" asChild>
              <Link href="/diagnostics/">Delivery diagnostics</Link>
            </Button>
          </div>
        )}
        {kind === "support" && <SupportForm />}
        <p className="mt-10 text-xs">Last updated December 1, 2026.</p>
      </main>
      <Footer />
    </>
  );
}
