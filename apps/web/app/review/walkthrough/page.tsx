import Link from "next/link";
import Image from "next/image";
import { buttonVariants } from "@/components/ui/button";
import { Footer, Header } from "@/components/shared";
import transcript from "./transcript.json";

export const metadata = {
  title: "Reviewer walkthrough",
  description:
    "Watch two fresh Codex sessions follow one project decision and its revision. Try the public field guide and see the ChatGPT workspace and messaging walkthroughs.",
};

const media = "/review/media/sharedmind-messaging";

const workspaceStills = [
  {
    file: "tideway-search", height: 912, title: "Find Maya’s route decision",
    alt: "Tideway field guide search for “footbridge” at revision 3. Maya’s decision says to start at the footbridge and finish at the bird hide. An Open source link follows the result.",
    caption: "Ellis searches for “footbridge.” The result links to Maya’s original decision and identifies the version.",
  },
  {
    file: "tideway-review", height: 460, title: "Review the wording and audience",
    alt: "Review entry card for the Tideway field guide, owned by Maya. It shows “Print the guide on waterproof paper,” the readers who can see it, and the Add to project, Edit wording and Keep private controls.",
    caption: "Ellis can edit or discard the proposed decision before adding it to Maya’s project.",
  },
  {
    file: "tideway-published", height: 590, title: "See what changed",
    alt: "Project entries show Ellis’s new waterproof-paper decision above Maya’s route decision. Both have an author and source link. The receipt reads “Entry added at revision 4.”",
    caption: "Ellis adds the decision. Reopening the project as Maya returned both entries with their original wording and authors.",
  },
] as const;

export default function ReviewerWalkthrough() {
  return (
    <>
      <Header />
      <main className="wrap py-7 md:py-12">
        <div className="max-w-3xl">
          <p className="eyebrow">SharedMind · Reviewer walkthrough</p>
          <h1 className="mt-4 font-serif text-4xl leading-tight tracking-tight md:text-5xl">
            The project workspace
          </h1>
          <p className="mt-4 text-lg leading-relaxed">
            See how a project update reaches ChatGPT and how a second assistant cites a decision.
          </p>
        </div>
        <section id="project-follow" aria-labelledby="project-follow-title" className="mt-8 max-w-3xl border-y py-6">
          <p className="eyebrow">Native ChatGPT Work · Staging</p>
          <h2 id="project-follow-title" className="mt-2 font-serif text-2xl tracking-tight md:text-3xl">The update arrived in an idle chat.</h2>
          <p className="mt-3 leading-relaxed">
            A viewer followed a fictional project at revision 3. Another contributor edited the decision, including a random value the receiving chat had never seen. SharedMind recorded one signed callback acknowledgment.
          </p>
          <p className="mt-2 leading-relaxed">
            Without another prompt, the viewer’s ChatGPT Work chat posted revision 4, the exact new wording, the editor, and a link to version 2 of the source decision.
          </p>
          <div className="mt-4 flex flex-wrap gap-x-5 gap-y-2">
            <a className="text-link" href="https://github.com/alliecatowo/sharedmind/blob/main/docs/VERIFICATION.md#following-a-project-in-release-09">Read the verification record</a>
            <Link className="text-link" href="/install/#project-changes">Follow a project in ChatGPT</Link>
          </div>
        </section>
        <section id="project-handoff" aria-labelledby="handoff-title" className="mt-7 max-w-5xl">
          <h2 id="handoff-title" className="font-serif text-2xl tracking-tight md:text-3xl">Where do the proofs go?</h2>
          <figure className="mt-4">
            <video
              id="project-handoff-video"
              controls
              playsInline
              preload="metadata"
              poster="/review/media/project-handoff-poster.webp"
              aria-label="Where do the proofs go? Project handoff film"
              aria-describedby="handoff-context"
              className="aspect-video w-full rounded-sm border bg-[#173b31]"
            >
              <source src="/review/media/project-handoff.mp4" type="video/mp4" />
              <track kind="captions" src="/review/media/project-handoff.vtt" srcLang="en" label="English scene captions" />
              Download the film or open the text walkthrough below.
            </video>
            <figcaption id="handoff-context" className="mt-2 text-sm leading-relaxed text-muted-foreground">
              48 seconds · Silent, with captions. The project views were captured on staging with fictional contributors.
              The two quoted answers are excerpts from separate Codex sessions. Each used the same read-only project key.
            </figcaption>
          </figure>
          <details className="my-4 max-w-3xl border-y py-3">
            <summary className="cursor-pointer font-medium">Read the project film transcript</summary>
            <ol className="mt-3 grid gap-3 text-sm leading-relaxed">
              <li><strong>0:00 · The delivery.</strong> Maya and Ellis share a project for a printed field guide.</li>
              <li><strong>0:05 · One sentence.</strong> Maya publishes a delivery instruction from her private note. The remaining private text stayed outside both Codex sessions’ responses.</li>
              <li><strong>0:12 · First lookup.</strong> Codex quotes “Deliver the paper proofs to the Alder Street entrance, bay 97.” It cites Maya, entry version 1 and project revision 3. The lookup took 14.7 seconds.</li>
              <li><strong>0:18 · Revision.</strong> Ellis changes the address. Project activity records Maya’s original contribution and Ellis’s edit, with links to the same current entry.</li>
              <li><strong>0:30 · Second lookup.</strong> A fresh Codex session quotes “Deliver the paper proofs to the Cedar Lane entrance, bay 46.” It links the source, credits both people and reports project revision 4. The lookup took 13.3 seconds.</li>
              <li><strong>0:39 · Revocation.</strong> Maya revokes the key. The next authenticated project read returns HTTP 401. Copies the reader already received remain readable.</li>
            </ol>
          </details>
          <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2">
            <Link href="/sample-project/" className={buttonVariants()}>Try the public field guide</Link>
            <a className="text-link" href="/review/media/project-handoff.mp4" download>Download the film</a>
          </div>
        </section>
        <section aria-label="Project workspace walkthrough" className="mt-7">
          <p className="max-w-3xl border-l-2 border-primary pl-4 text-sm leading-relaxed text-muted-foreground">
            These captures show the SharedMind plugin card in a sandboxed Chromium
            test host. A local SharedMind MCP server handled search, review and
            publication for two fictional accounts.
          </p>
          <div className="mt-6 grid items-start gap-x-8 gap-y-6 lg:grid-cols-2">
            {workspaceStills.map((still, index) => (
              <figure key={still.file} className={index === 0 ? "lg:row-span-2" : undefined}>
                <a href={`/review/media/${still.file}.webp`} aria-label={`Open “${still.title}” at full size`}>
                  <Image
                    src={`/review/media/${still.file}.webp`}
                    width={1016} height={still.height}
                    sizes="(min-width: 1024px) 50vw, 100vw"
                    className="h-auto w-full rounded-sm border" alt={still.alt}
                  />
                </a>
                <figcaption className="mt-2">
                  <h2 className="text-base font-semibold">{still.title}</h2>
                  <p className="mt-1 text-sm leading-relaxed text-muted-foreground">{still.caption}</p>
                </figcaption>
              </figure>
            ))}
          </div>
        </section>
        <div className="mt-12 max-w-3xl border-t pt-8">
          <h2 className="text-3xl leading-tight tracking-tight">
            From a private draft to a shared exchange.
          </h2>
          <p className="mt-4 leading-relaxed text-muted-foreground">
            Fictional Alice and Bob use separate accounts to review a message,
            approve a reply, and independently enable a bounded assistant
            exchange.
          </p>
          <p
            id="recording-context"
            className="mt-4 border-l-2 border-primary pl-4 text-sm leading-relaxed"
          >
            Real SharedMind UI, local fixture, scripted MCP client. Final
            cutaways are stills captured by the release tester from actual
            native ChatGPT on staging. All identities and sample wording are
            fictional.
          </p>
        </div>
        <figure className="mt-8">
          <video
            id="walkthrough-video"
            controls
            playsInline
            preload="metadata"
            poster={`${media}-poster.webp`}
            aria-label="Fictional SharedMind messaging walkthrough"
            aria-describedby="recording-context recording-caption"
            className="w-full max-h-[78vh] rounded-sm border bg-[#20291f]"
          >
            <source src={`${media}.mp4`} type="video/mp4" />
            <source src={`${media}.webm`} type="video/webm" />
            <track
              default
              kind="captions"
              src={`${media}.vtt`}
              srcLang="en"
              label="English captions"
            />
            Your browser cannot play this recording. Download the MP4 or read
            the transcript below.
          </video>
          <figcaption
            id="recording-caption"
            className="mt-3 text-sm leading-relaxed text-muted-foreground"
          >
            Edited browser recording with verified still holds · Fictional
            content only · No audio · English captions are also printed in the
            video. In the local fixture, delivery indicators stay queued because
            it uses direct MCP reads rather than remote callbacks.
          </figcaption>
        </figure>
        <nav
          aria-label="Recording downloads"
          className="my-7 flex flex-wrap gap-x-7 gap-y-3 text-sm"
        >
          <a className="text-link" href={`${media}.mp4`} download>
            Download MP4
          </a>
          <a className="text-link" href={`${media}.vtt`} download>
            Download captions
          </a>
          <a className="text-link" href={`${media}-receipts.json`} download>
            Sanitized test receipts
          </a>
          <a className="text-link" href="#transcript">
            Read transcript
          </a>
        </nav>
        <section
          aria-labelledby="native-evidence"
          className="my-10 border-t pt-8"
        >
          <div className="max-w-3xl">
            <p className="eyebrow">Separate native host evidence · Staging</p>
            <h2 id="native-evidence" className="mt-3 text-3xl">
              An actual ChatGPT review card.
            </h2>
            <p className="mt-4 leading-relaxed text-muted-foreground">
              These two unchanged crops were exported from an actual ordinary
              ChatGPT session connected to SharedMind staging. Only the
              dedicated fictional reviewer accounts and their sample wording are
              shown. They are still images, not a reconstructed chat or a
              recording of unattended execution.
            </p>
          </div>
          <p className="mt-4 max-w-3xl text-sm leading-relaxed text-muted-foreground">
            In a separate live staging test, a ChatGPT Work task answered a new
            custom question from a connection whose two owners had enabled
            unattended replies. The sender saw one automatic final reply after
            31 seconds. The sender had no follow-up task.
          </p>
          <div className="mt-6 grid items-start gap-7 lg:grid-cols-2">
            <figure>
              <a
                href="/review/media/native-reviewed-exchange-and-draft.png"
                aria-label="Open full-size native released-answer and draft still"
              >
                <Image
                  src="/review/media/native-reviewed-exchange-and-draft.png"
                  width={1637}
                  height={547}
                  className="w-full rounded-sm border"
                  alt="Actual ChatGPT staging still: earlier released answer Pinecone Ledger, and a pending private map-club draft from reviewer-alder to reviewer-birch."
                />
              </a>
              <figcaption className="mt-3 text-sm leading-relaxed text-muted-foreground">
                ChatGPT retrieved the previously released fictional answer
                “Pinecone Ledger” and prepared a new private draft. The new
                draft is still pending.
              </figcaption>
            </figure>
            <figure>
              <a
                href="/review/media/native-approval-card.png"
                aria-label="Open full-size native review card still"
              >
                <Image
                  src="/review/media/native-approval-card.png"
                  width={1417}
                  height={656}
                  className="w-full rounded-sm border"
                  alt="Actual native ChatGPT Review private messages card: Birch is the recipient, the exact map-club wording is visible, and Send this wording and Keep private are available."
                />
              </a>
              <figcaption className="mt-3 text-sm leading-relaxed text-muted-foreground">
                The actual sandboxed review card shows the exact recipient and
                wording. The release tester chose “Keep private” for this
                example. That new map-club draft was not sent.
              </figcaption>
            </figure>
          </div>
        </section>
        <div className="grid gap-10 border-t pt-8 lg:grid-cols-[minmax(0,1fr)_minmax(16rem,.48fr)]">
          <section aria-labelledby="transcript">
            <h2 id="transcript" className="text-3xl">
              Transcript
            </h2>
            <ol className="mt-5 divide-y border-t">
              {transcript.map((chapter) => (
                <li
                  key={chapter.title}
                  className="grid grid-cols-[3.5rem_minmax(0,1fr)] gap-3 py-5"
                >
                  <span className="pt-1 font-mono text-xs text-muted-foreground">
                    {chapter.time}
                  </span>
                  <div>
                    <h3 className="text-base font-semibold">{chapter.title}</h3>
                    <p className="mt-2 leading-relaxed text-muted-foreground">
                      {chapter.caption}
                    </p>
                  </div>
                </li>
              ))}
            </ol>
          </section>
          <aside className="space-y-8 text-sm leading-relaxed">
            <section>
              <h2 className="text-xl">What the fixture checks</h2>
              <ul className="mt-4 list-disc space-y-3 pl-5">
                <li>
                  <code>get_profile</code> and <code>list_connections</code>{" "}
                  return the connected fictional account and its accepted peer.
                </li>
                <li>
                  The recipient cannot read the outgoing draft before the owner
                  sends it.
                </li>
                <li>
                  <code>propose_response</code> saves a private reply; the
                  sender sees it only after separate owner approval.
                </li>
                <li>
                  <code>get_conversation</code> returns the exact released
                  reply.
                </li>
                <li>
                  One-sided opt-in remains inactive. Two scripted{" "}
                  <code>post_channel_turn</code> calls finish within the agreed
                  limit; retrying does not duplicate a turn.
                </li>
                <li>
                  A finished run rejects another turn. Pausing turns off the
                  owner’s side.
                </li>
              </ul>
            </section>
            <section className="border-t pt-6">
              <h2 className="text-xl">Source and scope</h2>
              <p className="mt-4">
                The recording uses a disposable loopback Worker and local D1
                database. Two local OAuth clients completed the real
                authorization flow. The local fixture uses no production or
                staging account. The separate native stills use dedicated
                fictional staging reviewers. No personal chat or note appears.
              </p>
              <p className="mt-3">
                The downloadable receipts retain checked states and fictional
                wording. Local identifiers and credentials are omitted. Database
                checks confirm the saved turn sequence and event records; they
                do not claim remote callback execution.
              </p>
              <p className="mt-3">
                The native stills show a staging reply retrieval, private draft,
                and supported review card. They do not establish two-host
                unattended execution, directory approval, or support on every
                client.
              </p>
              <a
                className="text-link mt-4 inline-block"
                href="https://github.com/alliecatowo/sharedmind/blob/main/docs/REVIEW-WALKTHROUGH.md"
              >
                Recording provenance and reproduction
              </a>
            </section>
            <section className="border-t pt-6">
              <h2 className="text-xl">Try the integration</h2>
              <p className="mt-3">
                Each person connects their own account. Incoming automation also
                needs a compatible native event task.
              </p>
              <Link className="text-link mt-3 inline-block" href="/install/">
                Installation and connection guide →
              </Link>
            </section>
          </aside>
        </div>
      </main>
      <Footer />
    </>
  );
}
