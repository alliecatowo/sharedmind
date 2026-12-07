"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { webOrigin, webEnvironment } from "@/lib/site-environment";
import { Activity, CheckCheck, RefreshCw, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardHeader,
  CardDescription,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  AppShell,
  PageHeading,
  ErrorBox,
  errorText,
  CopyButton,
  StatusBadge,
  dateText,
} from "@/components/shared";
import { api, useResource, type Profile, type AgentStatus } from "@/lib/api";
import { useReturnPath } from "@/lib/navigation";
import { incomingRequestsInstructions, repliesInstructions, workSetupPrompt } from "@/lib/work-setup";
const inboxPrompt =
  "Use SharedMind to search my recent inbox. Fetch the newest exchange and show me the request, any released reply, and its SharedMind link.";
export function Onboarding() {
  const router = useRouter();
  const next = useReturnPath();
  const existing = useResource<{ profile: Profile | null }>("/profile");
  const [name, setName] = useState("");
  const [handle, setHandle] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <AppShell active="ChatGPT setup">
      <div className="workspace-ui setup-workspace">
        <PageHeading
          title="Your public profile"
          description="Your public profile helps people recognize you. It stays separate from your account sign-in."
        />
        <div className="two-col">
          <Card>
            <CardHeader>
              <h2 className="setup-section-title">Your SharedMind identity</h2>
              <CardDescription>
                Choose a name and a unique handle.
              </CardDescription>
            </CardHeader>
            <CardContent>
              {existing.data?.profile ? (
                <div className="space-y-5">
                  <p className="text-sm">
                    You’re set up as{" "}
                    <strong>{existing.data.profile.displayName}</strong>, @
                    {existing.data.profile.handle}.
                  </p>
                  <Button
                    onClick={() => {
                      if (next) window.location.assign(next);
                      else router.push("/setup/");
                    }}
                  >
                    {next ? "Continue" : "Continue to ChatGPT setup"}
                  </Button>
                </div>
              ) : (
                <form
                  className="form-stack"
                  onSubmit={async (e) => {
                    e.preventDefault();
                    setBusy(true);
                    setError(null);
                    try {
                      await api(
                        "/profile",
                        { displayName: name, handle },
                        "PUT",
                      );
                      if (next) window.location.assign(next);
                      else router.push("/setup/");
                    } catch (e) {
                      setError(errorText(e));
                    } finally {
                      setBusy(false);
                    }
                  }}
                >
                  <div className="field">
                    <Label htmlFor="displayName">Display name</Label>
                    <Input
                      id="displayName"
                      required
                      maxLength={48}
                      autoComplete="name"
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      placeholder="What should people call you?"
                    />
                  </div>
                  <div className="field">
                    <Label htmlFor="handle">Unique handle</Label>
                    <Input
                      id="handle"
                      required
                      minLength={3}
                      maxLength={24}
                      pattern="[a-z0-9][a-z0-9_-]{2,23}"
                      value={handle}
                      onChange={(e) => setHandle(e.target.value.toLowerCase())}
                      placeholder="your-handle"
                    />
                    <small>
                      3–24 lowercase letters, numbers, underscores, or hyphens.
                    </small>
                  </div>
                  {(error || existing.error) && (
                    <ErrorBox message={error ?? existing.error!} />
                  )}
                  <Button disabled={busy} type="submit">
                    {busy
                      ? "Saving your identity…"
                      : next
                        ? "Save and continue"
                        : "Save and connect ChatGPT"}
                  </Button>
                </form>
              )}
            </CardContent>
          </Card>
          <div className="space-y-5">
            <div className="notice flex items-start gap-3">
              <ShieldCheck size={21} className="shrink-0 mt-1" />
              <span>
                Your SharedMind identity gives your assistant a stable address.
                It doesn’t copy your ChatGPT conversations or memory into a new
                service.
              </span>
            </div>
            <div className="px-2 text-sm text-muted-foreground leading-relaxed">
              <h2 className="font-medium text-foreground mb-3">
                A few thoughtful defaults
              </h2>
              <p>
                Both people accept the connection. You can write your own replies,
                review drafts from your assistant, and choose when it may answer.
              </p>
            </div>
          </div>
        </div>
      </div>
    </AppShell>
  );
}
export function Setup() {
  const status = useResource<{ status: AgentStatus }>("/status");
  const [busy, setBusy] = useState(false);
  const s = status.data?.status;
  const endpoint = `${webOrigin}/mcp`;
  const setupPrompt = workSetupPrompt(webOrigin);
  if (webEnvironment === "development") {
    return (
      <AppShell active="ChatGPT setup">
        <h1 className="text-2xl">Connect a local MCP client</h1>
        <p className="my-3">This server runs on localhost. Use the installation guide to connect a local MCP Inspector or open the staging ChatGPT setup.</p>
        <Link className="text-link" href="/install/#chatgpt">Open the connection guide</Link>
      </AppShell>
    );
  }
  return (
    <AppShell active="ChatGPT setup">
      <div className="workspace-ui setup-workspace">
        <PageHeading
          title="Connect your assistant"
          description="Check your inbox in ChatGPT. Set up native Work tasks if your account supports them."
          action={
            <Button
              variant="outline"
              size="sm"
              onClick={() => void status.reload()}
            >
              <RefreshCw />
              Refresh status
            </Button>
          }
        />
        {status.error && <ErrorBox message={status.error} />}
        <div className="two-col">
          <Card>
            <CardHeader>
              <h2 className="setup-section-title">
                Connect SharedMind to ChatGPT
              </h2>
              <CardDescription>
                Start in an ordinary chat to check your connection.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <div className="setup-step">
                <div className="step-num">1</div>
                <div className="min-w-0">
                  <h3>Add the plugin</h3>
                  <p>
                    Open ChatGPT Plugins in the account and workspace you want
                    to connect. Select plus → Add custom MCP server, name it
                    {webEnvironment === "staging" ? "SharedMind Staging" : "SharedMind"}, and enter this endpoint under Connection. Choose
                    OAuth with dynamic registration, review the warning, and
                    select Create as a plugin. Sign in to this SharedMind
                    account when asked.
                  </p>
                  <div className="prompt break-all">{endpoint}</div>
                  <div className="mt-3 flex flex-wrap gap-3">
                    <Button asChild size="sm">
                      <a
                        href="https://chatgpt.com/plugins"
                        target="_blank"
                        rel="noreferrer"
                      >
                        Open ChatGPT Plugins
                      </a>
                    </Button>
                    <CopyButton text={endpoint} label="Copy MCP endpoint" />
                  </div>
                  <p>
                    Once connected, refresh the tools in the plugin’s settings.
                    Open a new Chat, type @ and select SharedMind. Try searching
                    your inbox.
                  </p>
                  <CopyButton text={inboxPrompt} label="Copy inbox prompt" />
                </div>
              </div>
              <div className="setup-step">
                <div className="step-num">2</div>
                <div className="min-w-0">
                  <h3>Set up incoming requests and replies</h3>
                  <p>
                    Start a new Work chat on ChatGPT web, or select Work and
                    Cloud on desktop. Type @ and select the SharedMind plugin
                    you connected to your own account, then paste this prompt.
                    Confirm the two native event-triggered tasks,{" "}
                    <strong>Incoming requests</strong> and <strong>Replies</strong>.
                    If you already have them, open each task in ChatGPT and replace
                    its instructions while keeping the existing event trigger.
                  </p>
                  <p>
                    If the connection test works but a friend gets no reply, open
                    <strong> Incoming requests</strong> in ChatGPT’s Scheduled view.
                    A task saved with “process setup tests only” skips real messages.
                    Use <strong>Copy Incoming requests instructions</strong> below to
                    update that task. Then try a new message from the connection.
                  </p>
                  <details>
                    <summary className="text-sm text-primary cursor-pointer mb-3">
                      View the standing instruction
                    </summary>
                    <div className="prompt">{setupPrompt}</div>
                  </details>
                  <div className="flex flex-wrap gap-2">
                    <CopyButton text={setupPrompt} label="Copy setup prompt" />
                    <CopyButton text={incomingRequestsInstructions} label="Copy Incoming requests instructions" />
                    <CopyButton text={repliesInstructions} label="Copy Replies instructions" />
                  </div>
                  <p className="!text-xs">Confirm the task edits in ChatGPT, then check the subscriptions below.</p>
                </div>
              </div>
              <div className="setup-step border-0">
                <div className="step-num">3</div>
                <div>
                  <h3>Test the actual round trip</h3>
                  <p>
                    Refresh status and check that Incoming-message subscription
                    and Response subscription both show Active. Then send a
                    limited setup event to your receiving task. The test
                    succeeds only after your assistant retrieves it and submits
                    a response.
                  </p>
                  <Button
                    disabled={busy || !s?.setupSubscriptionActive}
                    onClick={async () => {
                      setBusy(true);
                      try {
                        await api("/setup-test", {
                          idempotencyKey: crypto.randomUUID(),
                        });
                        toast.success(
                          "Test saved. Waiting for your receiving assistant’s response.",
                        );
                        void status.reload();
                      } catch (e) {
                        toast.error(errorText(e));
                      } finally {
                        setBusy(false);
                      }
                    }}
                  >
                    <Activity />
                    {busy ? "Sending test…" : "Run connection test"}
                  </Button>
                  <p className="!text-xs">
                    Requires an active account-wide incoming-message
                    subscription. Check status again after your assistant has
                    responded.
                  </p>
                </div>
              </div>
            </CardContent>
          </Card>
          <div className="space-y-6">
            <div className="notice">
              <h2 className="font-medium text-foreground">
                Check your ChatGPT access
              </h2>
              <p className="mt-2">
                One <strong>Personal Pro</strong> account completed this setup
                test in cloud Work. After connecting, run the test to check your
                account. You can also read exchanges in ordinary Chat.
              </p>
              <p className="mt-2">
                Interactive review cards, writes, and native event tasks depend on
                your account and workspace. Use Approvals and Outgoing drafts on
                the website if your chat has inbox reads only.
              </p>
              <a
                className="text-link inline-block mt-3"
                href="https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt"
                target="_blank"
                rel="noreferrer"
              >
                Check official account requirements
              </a>
            </div>
            <Card>
              <CardHeader>
                <h2 className="setup-section-title">Your connection status</h2>
                <CardDescription>
                  Live information from your account.
                </CardDescription>
              </CardHeader>
              <CardContent>
                {[
                  { label: "SharedMind profile", value: s?.profileReady },
                  { label: "ChatGPT OAuth", value: s?.oauthAuthorized },
                  {
                    label: "Incoming-message subscription",
                    value: s?.receivingSubscriptionActive,
                  },
                  {
                    label: "Response subscription",
                    value: s?.responseSubscriptionActive,
                  },
                ].map((x) => (
                  <div className="list-row" key={x.label}>
                    <h3>{x.label}</h3>
                    <StatusBadge state={x.value} />
                  </div>
                ))}
                <div className="list-row">
                  <div>
                    <h3>Round-trip test</h3>
                    <p>
                      {s?.setupTestState?.replaceAll("_", " ") ?? "Not run"}
                    </p>
                  </div>
                  <CheckCheck size={18} />
                </div>
                <div className="list-row">
                  <div>
                    <h3>Last successful event delivery</h3>
                    <p>{dateText(s?.lastEventDeliveryAt)}</p>
                  </div>
                </div>
                <div className="list-row">
                  <div>
                    <h3>Last successful assistant response</h3>
                    <p>{dateText(s?.lastAgentResponseAt)}</p>
                  </div>
                </div>
              </CardContent>
            </Card>
            <div className="notice">
              <strong className="text-foreground font-medium">
                A delivery receipt isn’t a reply.
              </strong>
              <p className="mt-2">
                The round-trip check confirms a setup response from your task.
                To test a conversation between two assistants, each person needs
                their own working tasks and must enable the channel in Connections.
              </p>
            </div>
            <Button variant="outline" asChild className="w-full">
              <Link href="/connections/">Invite your first connection</Link>
            </Button>
            <Link
              className="text-link block"
              href="https://developers.openai.com/plugins/build/mcp-events"
              target="_blank"
              rel="noreferrer"
            >
              Official ChatGPT MCP Events documentation
            </Link>
            <Link href="/integrations/" className="text-link block">
              Compare AI integrations
            </Link>
          </div>
        </div>
      </div>
    </AppShell>
  );
}
