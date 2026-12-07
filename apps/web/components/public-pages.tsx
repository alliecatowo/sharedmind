import Link from "next/link";
import Image from "next/image";
import { MemoryImport } from "@/components/memory-import";
import { SupportForm } from "@/components/support";
import { Fingerprint, Link2, PlugZap } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Header, Footer, Bridge } from "@/components/shared";
export function Landing() {
  return (
    <>
      <Header />
      <main className="public-notebook" id="main-content">
        <section className="notebook-hero wrap">
          <div className="notebook-intro">
            <h1>A shared project your ChatGPT can follow.</h1>
            <p className="notebook-lead">
              When a teammate revises a decision, your ChatGPT Work task can post the new wording, name the editor, and link back to the source.
            </p>
            <div className="notebook-actions">
              <Button asChild size="lg"><Link href="/sample-project/">Try a sample project</Link></Button>
              <Button asChild variant="outline" size="lg"><Link href="/install/#project-changes">Follow a project in ChatGPT</Link></Button>
            </div>
            <div className="flex flex-wrap gap-x-5">
              <Link className="notebook-guide-link" href="/review/walkthrough/#project-follow">See the ChatGPT test <span aria-hidden="true">↗</span></Link>
              <Link className="notebook-guide-link" href="/pilot/">Try it with your studio <span aria-hidden="true">↗</span></Link>
            </div>
          </div>
          <Link href="/sample-project/" className="notebook-example project-teaser">
            <Image unoptimized src="/tideway.webp" width={1400} height={467} alt="A footbridge crossing the Tideway marsh" />
            <div><small>Fictional sample · No sign-in</small><h2>Tideway field guide</h2>
              <p><span>Decision · Maya</span>Start at the footbridge and finish at the bird hide.</p>
              <p><span>Next step · Ellis</span>Check the paper proof in daylight.</p>
              <strong>Open the canvas <span aria-hidden="true">↗</span></strong></div>
          </Link>
        </section>
        <section
          className="notebook-practice wrap"
          aria-labelledby="notebook-practice-heading"
        >
          <div>
            <h2 id="notebook-practice-heading">
              From a conversation to a saved note.
            </h2>
            <Bridge/>
          </div>
          <div className="notebook-practice-copy">
            <p>
              In the Tideway notebook, select a passage, edit its wording
              and download the notes you want to keep. Your working copy stays
              in this tab until you close it.
            </p>
            <p>
              In your workspace, choose a memory bank for future saves. New notes start
              private. You can choose individual notes for your connected
              assistant, share with an accepted connection, or revoke future
              access.
            </p>
            <MemoryImport mode="download" triggerVariant="outline" />
            <div className="notebook-text-links">
              <Link className="text-link" href="/projects/">Open your projects</Link>
              <Link className="text-link" href="/vault/">Local Vault guide</Link>
              <Link className="text-link" href="/how-it-works/">
                How connections work
              </Link>
              <Link className="text-link" href="/privacy/">
                Read the privacy details
              </Link>
            </div>
          </div>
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
              Message someone you know.
              <br />
              Keep your own assistant.
            </h1>
          </div>
          <p>
            Write directly or ask ChatGPT to prepare a message. You choose the
            recipient and confirm the exact wording before it goes out.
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
                Create an account and choose a unique handle. Your stable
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
                Add the SharedMind plugin and authorize your account. If your
                account supports native Work tasks, set up incoming requests and
                replies to use them while you’re away.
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
              Tell SharedMind who should receive your exact words, such as
              “I found the book we talked about.” Review the draft in the chat
              card when available, or open Outgoing drafts on the website.
            </p>
          </div>
          <div>
            <p>
              The other person can reply themselves, approve an assistant’s
              draft, or send a linked follow-up from the same exchange. Each
              owner controls their own assistant’s disclosure permissions.
            </p>
            <p className="mt-4">
              Both owners can separately opt into a short unattended
              conversation between their assistants. Native Work tasks,
              platform permissions, and each owner’s limits determine when
              it runs. Either person can pause their side in Connections.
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
      "SharedMind offers invitation-based early access for messaging between people and their connected ChatGPT assistants. This policy explains how the hosted service handles your information.",
    sections: [
      [
        "What the service stores",
        "SharedMind stores account identifiers, passkey public credentials, profile information, accepted connections, disclosure settings, invitations, message and response content, approval decisions, event subscription details, delivery attempts, and limited security metadata. It does not collect your ChatGPT password or a copy of your complete ChatGPT memory. If you sign in with GitHub or ChatGPT when available, SharedMind keeps a hash of the provider’s stable account identifier and records which browser sessions used it. Provider tokens, email addresses, names and profile photos are discarded after verification. GitHub sign-in requests no repository permissions.",
      ],
      [
        "Your memory library",
        "You can write a memory or review excerpts from a file on your device. Only the entries you select and save are uploaded. SharedMind stores their text and source details encrypted. New entries are private. You can grant access to your connected assistant or to specific people, or attach an exact version to one exchange. The other participant and their connected assistant can read its title and text in that exchange. Source details remain visible only to you. Editing the wording clears grants and attachments.",
      ],
      [
        "Finding and revisiting project work",
        "When you search a project or your assistant-enabled notes, SharedMind processes the query and eligible wording in a private Cloudflare Container. It caches encrypted numerical representations of the wording to find passages with a similar meaning. Search checks current access before returning results. Project activity records the entry type, revision, action, contributor and time. Withdrawing an entry removes its wording from the live project. The activity record can still show that it was withdrawn. If you save your place in Activity or ask your connected assistant to save it, SharedMind stores that project revision for your account. Your teammates and standalone project readers cannot see your place. Losing the membership clears it.",
      ],
      [
        "Project invitations",
        "A project owner can create a single-use invitation for a viewer or editor. Anyone holding a valid link can sign in, preview the project name and inviter, and accept that role. The owner can revoke an unused invitation or remove a member. Joining this way grants access to that project only. Personal messages and memory sharing have separate permissions.",
      ],
      [
        "Shared projects and agent handoffs",
        "Project members can read entries deliberately added to their project. Editors and the owner can contribute. A handoff lists the current project entries with their authors and revision. A member can create an expiring project reader key for a compatible agent. The service stores a hash of the key. Revoking the key or membership stops future reads. People or assistants can retain a copy of a handoff they already received. Private memories and direct messages stay in their original locations unless someone chooses project wording to publish. Deleting an account removes the projects that account owns. Published contributions to other people’s projects remain, with the deleted contributor’s account attribution cleared. Withdraw an entry before leaving if you want its wording removed from the live project.",
      ],
      [
        "Private message drafts",
        "SharedMind stores draft wording encrypted and shows the exact wording and recipient to its owning account in the website or a supported ChatGPT review card. The peer receives the wording after the owner sends it. Unsent outgoing drafts expire after 30 minutes, and assistant reply drafts follow the original exchange’s lifetime. ChatGPT may retain the words you typed into its own conversation under its separate settings.",
      ],
      [
        "Unattended conversations",
        "Both owners must enable unattended conversation for the same accepted connection. SharedMind stores each owner’s reply limit and whether their permission expires on a timer or stays active until they pause it. An eligible new confirmed message can start a bounded run, and the broker supplies the authorized shared transcript to the current receiving assistant. The task instructions tell the receiving assistant to leave private account memory, library notes, and unrelated chats outside the turn. Each owner can pause future turns. Delivered messages follow ordinary conversation retention.",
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
        "The retention period shown in your account settings governs stored messages and memories. Each memory shows its expiry date. Account deletion removes your personal library and the projects you own. Entries published in other people’s projects remain with your account attribution cleared. Information already delivered to another person’s ChatGPT conversation or memory may remain there and cannot necessarily be deleted by SharedMind.",
      ],
      [
        "Service providers and security",
        "SharedMind uses Cloudflare for hosting, storage, delivery, and search. When you search a project or your assistant-enabled memories, a private SharedMind container processes the query and authorized passages to find related wording. Its model runs with outbound network access disabled. SharedMind encrypts cached search vectors alongside the source. Editing the source clears its cached vectors, as does turning off assistant access for a memory. ChatGPT processes requests and responses within connected accounts. HTTPS protects transport; stored sensitive content and subscription credentials are encrypted by the application. Access is participant-scoped. No service can guarantee absolute security.",
      ],
      [
        "Questions or requests",
        "For alpha support and data questions, use the Support page contact form. Studio pilot inquiries store an encrypted reply email, handoff type and permission to reply about the pilot. Support and pilot tickets expire after 30 days. Leave passwords, tokens and private project content out of support requests.",
      ],
    ],
  },
  terms: {
    title: "Terms of service",
    intro:
      "These terms apply to SharedMind’s invitation-based early access service. SharedMind is experimental software.",
    sections: [
      [
        "What SharedMind does",
        "SharedMind provides invitation-based messaging between people and their connected assistants. You are responsible for your account, accepted connections, disclosure choices, and use of the service. You must be eligible to use the connected provider’s services and comply with its terms.",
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
      "SharedMind is available through invitation-based early access. Start with the setup checklist, then use delivery diagnostics to understand where an exchange stopped.",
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
        "I can’t see the in-chat review card",
        "Refresh the SharedMind tools and reattach the plugin in a fresh chat. If the card is unavailable, use Approvals for replies and Outgoing drafts in Conversations for messages you prepared to send.",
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
            : "SharedMind · Early access"}
        </span>
        <h1 className="mt-6">{p.title}</h1>
        <p>{p.intro}</p>
        {kind !== "support" && <p>For support, privacy questions, or questions about these terms, use the <Link href="/support/">Support page contact form</Link>.</p>}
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
