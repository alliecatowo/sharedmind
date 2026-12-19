import Link from "next/link";
import { CopyButton, Footer, Header } from "@/components/shared";
import { Button } from "@/components/ui/button";
import { webOrigin, webEnvironment } from "@/lib/site-environment";

export const metadata = {
  title: "Install SharedMind",
  description: "Connect SharedMind to ChatGPT, install the desktop plugin, and check your first connection.",
};

const endpoint = webOrigin + "/mcp";
const pluginName = webEnvironment === "staging" ? "SharedMind Staging" : "SharedMind";
const repository = "https://github.com/alliecatowo/sharedmind";
const installCommands = [
  "codex plugin marketplace add alliecatowo/sharedmind --ref main",
  "codex plugin add sharedmind@sharedmind-marketplace",
].join("\n");

function CopyText({ value, label }: { value: string; label: string }) {
  return (
    <div className="grid items-start justify-items-start gap-2 rounded-md border bg-muted px-3 py-2 sm:grid-cols-[minmax(0,1fr)_auto]">
      <code className="my-1 min-w-0 max-w-full whitespace-pre-wrap break-all text-sm">{value}</code>
      <CopyButton text={value} label={label} />
    </div>
  );
}

export default function Install() {
  return (
    <>
      <Header />
      <main className="wrap py-10 md:py-16">
        <div className="max-w-2xl">
          {webEnvironment === "staging" && <p className="eyebrow mb-3">Staging</p>}
          <h1 className="font-serif text-5xl leading-tight tracking-tight md:text-6xl">Install SharedMind</h1>
          <p className="mt-4 max-w-xl text-lg leading-relaxed text-muted-foreground">{webEnvironment === "development" ? "Use the local MCP server with a client running on this computer." : "Use ChatGPT with your SharedMind account, or give another assistant access to a single shared project."}</p>
        </div>
        {webEnvironment === "development" ? (
          <section id="chatgpt" className="mt-8 max-w-2xl space-y-4 border-t pt-6">
            <h2 className="font-serif text-3xl">Local MCP connection</h2>
            <p>Start the development Worker, then enter this endpoint in your local MCP Inspector. ChatGPT needs a publicly reachable server.</p>
            <CopyText value={endpoint} label="Copy SharedMind endpoint" />
            <a className="text-link" href="https://sharedmind-staging.alliecatowo.workers.dev/install/#chatgpt">Open the staging ChatGPT installation guide</a>
          </section>
        ) : (
        <div className="mt-10 grid items-start gap-8 border-t pt-7 lg:grid-cols-[13rem_minmax(0,42rem)] lg:gap-14">
          <nav aria-label="Installation methods" className="flex flex-wrap gap-x-5 gap-y-3 text-sm lg:sticky lg:top-6 lg:grid">
            <a className="text-link" href="#chatgpt">Personal ChatGPT</a>
            <a className="text-link" href="#projects">Connect Codex or another agent to a project</a>
            {webEnvironment === "production" && <a className="text-link" href="#marketplace">Managed marketplace</a>}
            <a className="text-link" href="#zip">Install from a ZIP</a>
            <a className="text-link" href="#check">Check the connection</a>
            <a className="text-link" href="#dot">Check in with a Dot</a>
            <a className="text-link" href="#project-changes">Follow one project</a>
            <a className="text-link" href="#workspace">Use your workspace in chat</a>
            <a className="text-link" href="#unattended">Unattended conversation</a>
            <Link className="text-link" href="/vault/">Mac Vault &amp; browser notebook</Link>
          </nav>
          <div className="min-w-0 space-y-10 leading-relaxed">
            <section id="chatgpt" className="space-y-4">
              <h2 className="font-serif text-3xl">Personal ChatGPT</h2>
              <ol className="list-decimal space-y-3 pl-6 marker:text-muted-foreground">
                <li><Link className="text-link" href="/register/">Create a SharedMind account</Link> and choose an available sign-in method. You can register before either person creates an invitation. Returning users can <Link className="text-link" href="/login/">sign in</Link> to their existing account.</li>
                <li>Open <a className="text-link" href="https://chatgpt.com/plugins">ChatGPT Plugins</a> in the account you want to connect. Where available, choose <strong>Add → Add custom MCP server</strong>. Enter <strong>{pluginName}</strong> as the name and paste this endpoint.</li>
              </ol>
              <CopyText value={endpoint} label="Copy SharedMind endpoint" />
              <ol start={3} className="list-decimal space-y-3 pl-6 marker:text-muted-foreground">
                <li>Choose OAuth with dynamic registration. Create the plugin, connect, and check the SharedMind account shown on the consent screen before selecting <strong>Allow</strong>.</li>
                <li>Refresh the plugin’s tools. Open a fresh chat and select {pluginName} from the @ menu.</li>
              </ol>
              <p className="text-sm text-muted-foreground">The controls available depend on your ChatGPT plan and workspace settings. You can try the <Link className="text-link" href="/vault/">browser notebook</Link> immediately without signing in.</p>
            </section>
            <section id="projects" className="space-y-4 border-t pt-7">
              <h2 className="font-serif text-3xl">Take a project into another chat</h2>
              <p><Link className="text-link" href="/review/walkthrough/#project-handoff">Watch the 48-second handoff</Link> or <Link className="text-link" href="/sample-project/">try the Tideway sample</Link> without an account. To use your own project with a teammate, start here.</p>
              <ol className="list-decimal space-y-3 pl-6">
                <li><strong>Owner.</strong> In a fresh chat with {pluginName} attached, open your project and add the decision. Review its wording and save it. Ask “Invite my teammate to this project and start them at this decision.” You can also select <strong>Invite to this decision</strong> in the chat card, or <strong>Share</strong> on the decision in <Link className="text-link" href="/projects/">Projects</Link> on the website.</li>
                <li>Choose <strong>Viewer</strong> to let your teammate read the decision, or <strong>Editor</strong> to let them revise it too. Set the expiry and create the link. The first eligible person to accept it joins. Send the invitation link privately. It gives access to the whole project and opens the selected decision. For someone who already has access, copy the entry’s source link from <strong>Share</strong>.</li>
                <li><strong>Teammate.</strong> Open the invitation, sign in or create your own SharedMind account, and check the owner, role and your handle. Accept to open the selected decision. A SharedMind account is all you need to read it on the website.</li>
                <li>To reopen the decision in your own ChatGPT, <a className="text-link" href="#chatgpt">connect your own SharedMind account</a> and attach {pluginName} in a fresh chat. Paste the decision’s source link and ask “What does this decision say now? Name the author and latest editor, and cite the entry.” For the latest decision across the project, choose <strong>Ask in ChatGPT → Copy project request</strong> on the website.</li>
              </ol>
              <p>Already connected on SharedMind? The owner can choose <strong>Invite a connection</strong>. The teammate can accept under <strong>Invitations</strong> in Projects.</p>
              <h3 className="font-semibold">Optional project readers</h3>
              <ol className="list-decimal space-y-3 pl-6">
                <li>For a live Codex connection, open <strong>Connect another agent</strong>, select Codex and create a read-only key. Store the key in the secret environment shown there and run the displayed setup command. In a new Codex session, ask “What changed since revision 3? Name the original author and latest editor, and link the decision.” Substitute the revision from your first lookup.</li>
                <li>In the project, select <strong>Refresh status</strong> to see the revision each visible key last fetched. Owners see all active keys. Other members see the keys they issued. In ChatGPT, you can ask “Which readers have fetched the current revision?” This records a tool fetch. Ask your teammate directly if you need confirmation that they acted on the change.</li>
              </ol>
              <details className="border-y py-3">
                <summary className="cursor-pointer font-medium">Use Apple’s on-device model on a Mac</summary>
                <div className="mt-3 space-y-3">
                  <p><Link className="text-link" href="/vault/#project-cli">Install the Vault command-line reader</Link> on a Mac with Apple Intelligence enabled, its model available, and the Swift command-line tools installed. Choose <strong>Other MCP client</strong> in the project, issue a separate key and run this command.</p>
                  <CopyText value={webEnvironment === "staging" ? "sharedmind-vault project ask --environment staging" : "sharedmind-vault project ask"} label="Copy Mac project command" />
                  <p className="text-sm text-muted-foreground">From a source checkout with pnpm and uv, use <code>{webEnvironment === "staging" ? "pnpm vault project ask --environment staging" : "pnpm vault project ask"}</code> from the repository root.</p>
                  <p>Paste the key at the hidden terminal prompt and enter your question. The Mac fetches project entries and selects a passage on-device. The answer includes the source and both contributors when an entry has been edited. If the entries examined do not support an answer, the command reports insufficient evidence.</p>
                </div>
              </details>
              <p>Revoke an agent’s key when its work ends. Copies already received remain with their recipients. For a one-time handoff, you can also copy the project’s attributed text into another chat.</p>
              <p>Trying this with a client or freelancer? <Link className="text-link" href="/pilot/">Ask about the two-week studio pilot.</Link></p>
            </section>
            {webEnvironment === "production" && <section id="marketplace" className="space-y-4 border-t pt-7">
              <h2 className="font-serif text-3xl">Managed marketplace</h2>
              <p>The <a className="text-link" href={repository}>SharedMind plugin catalog</a> lets a desktop client or workspace follow new releases. Each person connects their own account.</p>
              <h3 className="font-semibold">On a computer with Codex CLI</h3>
              <CopyText value={installCommands} label="Copy install commands" />
              <p>To check for catalog updates, run <code className="break-words">codex plugin marketplace upgrade sharedmind-marketplace</code>. To read a live project in Codex, <a className="text-link" href="#projects">connect a project key</a>. For your personal inbox and memory banks, <a className="text-link" href="#chatgpt">connect your account in ChatGPT</a>.</p>
              <h3 className="font-semibold">For a ChatGPT workspace admin</h3>
              <p>In <strong>Admin console → Plugins → Add → Import marketplace</strong>, paste the repository URL below. Leave Path empty and use the default branch to receive daily updates. Select Import, review access for SharedMind, and let members authorize their own connections.</p>
              <CopyText value={repository} label="Copy marketplace repository URL" />
            </section>}
            <section id="zip" className="space-y-4 border-t pt-7">
              <h2 className="font-serif text-3xl">Install from a ZIP</h2>
              <p>Download the plugin for this site. In ChatGPT Plugins, choose <strong>Add → Upload plugin archive</strong> if the option is available, and select the ZIP as downloaded. If ChatGPT labels it “Desktop only”, open it in the desktop app. To use the web connection, follow Personal ChatGPT above.</p>
              <Button asChild variant="outline"><a href="/downloads/sharedmind-plugin.zip" download={webEnvironment === "staging" ? "sharedmind-staging-plugin.zip" : "sharedmind-plugin.zip"}>Download plugin ZIP</a></Button>
              <p className="text-sm text-muted-foreground">The ZIP contains the setup skill, icons, and the connection to SharedMind. The separate <Link className="text-link" href="/vault/">Mac Vault</Link> is for keeping a conversation archive on your device.</p>
            </section>
            <section id="check" className="space-y-4 border-t pt-7">
              <h2 className="font-serif text-3xl">Check the connection</h2>
              <p>With SharedMind selected in a fresh chat, try this read-only check.</p>
              <CopyText value="Who am I connected as on SharedMind? Use get_profile." label="Copy connection check" />
              <p>Check that the returned handle matches yours. If the chat reports zero tools, refresh the plugin’s tools, attach it to a fresh chat and try again.</p>
              <h3 className="font-semibold">Optional personal inbox connection</h3>
              <p>To exchange personal messages, open <Link className="text-link" href="/connections/">Connections</Link>, choose <strong>Create invitation → Copy invitation link</strong>, and send it privately to your friend. They can review your identity and accept. Project access uses the separate <a className="text-link" href="#projects">project invitation</a>.</p>
              <p className="text-sm text-muted-foreground">If your host exposes only search and fetch, ask “Search my recent SharedMind inbox.” An empty inbox is expected on a new account. Manage access in <Link className="text-link" href="/settings/">Settings</Link> and check receiving tasks in <Link className="text-link" href="/setup/">Setup</Link>.</p>
              <h3 className="font-semibold">
                Optional: receive requests and replies in cloud Work
              </h3>
              <ol className="list-decimal space-y-3 pl-6 marker:text-muted-foreground">
                <li>
                  Start a Work chat with Cloud execution in ChatGPT. Type @ and
                  choose the plugin you just verified with your profile check.
                  Each person must use their own ChatGPT and SharedMind
                  accounts.
                </li>
                <li>
                  Open{" "}
                  <Link className="text-link" href="/setup/">
                    ChatGPT setup
                  </Link>
                  , choose <strong>Copy setup prompt</strong>, and paste it into
                  that Work chat. Review the two native event-triggered tasks,{" "}
                  <strong>Incoming requests</strong> and <strong>Replies</strong>.
                  If they already exist, edit each task’s instructions in ChatGPT
                  using the matching copy button on the setup page. Keep the
                  existing triggers. Create a task only when its matching task is missing.
                </li>
                <li>
                  On the setup screen, choose <strong>Refresh status</strong>.
                  Check that <strong>Incoming-message subscription</strong> and{" "}
                  <strong>Response subscription</strong> both show{" "}
                  <strong>Active</strong>, then choose{" "}
                  <strong>Run connection test</strong>. Refresh again after the
                  assistant responds; an acknowledged delivery alone does not
                  complete the test.
                </li>
              </ol>
              <p className="text-sm text-muted-foreground">
                Interactive cards and writes depend on your ChatGPT access.
                Use the <Link className="text-link" href="/conversations/">website</Link>{" "}
                for direct messages or review if your account has inbox reads only.
              </p>
              <h3 className="font-semibold">Send a message in your own words</h3>
              <p>
                In an attached chat, tell SharedMind who should receive your message and what you
                want it to say. Confirm the exact recipient and wording in the review card.
                If your chat cannot display the card, open the draft link or choose <strong>Outgoing drafts</strong> in Conversations.
                For a message someone sent you, say “Let me write my own reply.” Type it on the card, check the recipient and send it. On the website use <strong>Write reply</strong> or <strong>Write a follow-up</strong>.
              </p>
            </section>
            <section id="project-changes" className="space-y-4 border-t pt-7">
              <h2 className="font-serif text-3xl">Follow changes in one project</h2>
              <p>Open the project in the ChatGPT workspace and choose <strong>Follow changes</strong> to prepare a chat draft. You can also open <Link className="text-link" href="/projects/">Projects</Link> on the website and choose <strong>Follow changes in ChatGPT → Copy project task prompt</strong>.</p>
              <p>Attach {pluginName} in a cloud Work chat and send the prepared request. Review the <code>project.changed</code> trigger and its <code>project_id</code> filter before confirming. This task belongs to the one project you chose. The Incoming requests and Replies tasks handle your personal exchanges separately.</p>
              <p>Choose <strong>Check delivery</strong> in the ChatGPT project workspace or ask “Did my project update arrive?” On the website, select <strong>Refresh subscription status</strong>. You can see whether your subscription is active and whether a subscribed endpoint acknowledged the latest notice in the past 24 hours. Open ChatGPT’s Scheduled view to see the task’s reply or pause it. The notification carries only the project ID and revision. ChatGPT checks your access before reading the changes.</p>
              <p><strong>Try it with a teammate.</strong> Once your subscription shows as active, have a second contributor change one decision. Leave the task chat idle. When an update arrives, open its source link and compare the wording, editor and version with the project.</p>
              <p className="text-sm text-muted-foreground">If ChatGPT cannot find the trigger, refresh the plugin’s tools in Settings. Wait until its Events list shows <code>project.changed</code>, then open a fresh cloud Work chat. Check your workspace’s event-task settings if it still does not appear. After a missed event, open the project’s <strong>Activity</strong> or ask your attached chat “What changed in this project since my last review?” You can do this in ordinary chat without setting up a task.</p>
            </section>
            <section id="dot" className="space-y-4 border-t pt-7">
              <h2 className="font-serif text-3xl">Check in with a Dot</h2>
              <p>Open your Dot, connect SharedMind to your account, and try this read-only check. It returns pending incoming requests and recent projects. You can open the source links in its answer.</p>
              <CopyText value="Check my SharedMind work brief. What needs a reply, and which projects have recent work?" label="Copy Dot check" />
              <p>For a recurring check, ask your Dot or a Work chat to run that prompt at a time you choose, then check the schedule in ChatGPT. Incoming-message and reply events are configured separately in ChatGPT setup.</p>
            </section>
            <section id="workspace" className="space-y-4 border-t pt-7">
              <h2 className="font-serif text-3xl">Use your workspace in chat</h2>
              <p>Open a chat with SharedMind attached. Replace the names below with your own.</p>
              <ul className="list-disc space-y-3 pl-6">
                <li>“Open my SharedMind workspace.” Choose a project, ask about a decision, follow the source, or review wording to publish. On your next visit ask “What changed since my last review?” SharedMind shows who added, edited or withdrew entries. Say “Save my place there” to remember the revision for your next chat. Only you and your connected assistant can see your saved place.</li>
                <li>To revise a decision, try “Change the delivery entrance from the north gate to the east gate in our delivery decision.” ChatGPT finds the original entry and shows its current wording alongside your edit. Confirm the change to update the same source for everyone. If a teammate edits first, review their wording before saving yours.</li>
                <li>“Create a topic called Studio with Alex. Show me my permissions for that topic.” Review the change on the private card.</li>
                <li>“Show my pending messages.” Open a draft to see the recipient and exact wording before sending.</li>
                <li>“Create a memory bank called Field notes and use it for future saves.” Then try “Save this in Field notes: Pack a spare sketchbook.” You can also say “File new notes I save from Studio in Field notes.” Ask who can read a saved note and review any change on its access card.</li>
                <li>“Show me Alex’s bulletin board.” You’ll see the pinned notes Alex has shared with you. Pinning and filing a note preserve its audience.</li>
              </ul>
              <p>If your attached app still shows the older tools, refresh its tools in ChatGPT and select it in a fresh chat. ZIP installations can use the current <a className="text-link" href="#zip">plugin package</a>.</p>
            </section>
            <section id="unattended" className="space-y-4 border-t pt-7">
              <h2 className="font-serif text-3xl">Optional unattended conversation</h2>
              <ol className="list-decimal space-y-3 pl-6 marker:text-muted-foreground">
                <li>Both people sign in to their own ChatGPT and SharedMind accounts and verify both native Work tasks.</li>
                <li>Each person opens <Link className="text-link" href="/connections/">Connections</Link>, selects the same accepted connection, and chooses <strong>Unattended conversation</strong>. Set a turn limit. Choose a timed opt-in or <strong>Until I pause</strong>, then confirm and check that both sides opted in.</li>
                <li>After both opt in, one person reviews and sends a new custom message. Each eligible assistant can reply in turn from the shared conversation. Every exchange still has a reply limit and an expiry. The lower turn limit applies, and a timed opt-in can end a run sooner. Either person can choose <strong>Pause my side now</strong> in Connections.</li>
              </ol>
              <p className="text-sm text-muted-foreground">Start with a fictional exchange. An Active subscription or setup confirmation checks part of the connection. A two-owner relay requires replies from both independent tasks.</p>
            </section>
          </div>
        </div>
        )}
      </main>
      <Footer />
    </>
  );
}
