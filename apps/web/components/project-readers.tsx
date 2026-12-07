"use client";
import { useId, useState } from "react";
import { Cable, Check, Copy, KeyRound, RefreshCw } from "lucide-react";
import { api, useResource } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { ErrorBox, errorText } from "@/components/shared";

const clients = {
  codex: "Codex",
  "claude-code": "Claude Code",
  other: "Other MCP client",
} as const;
type Client = keyof typeof clients;
type Reader = {
  id: string;
  client: Client;
  sponsorHandle: string;
  expiresAt: string;
  status: "unread" | "behind" | "current";
  lastReadAt: string | null;
  lastReadRevision: number | null;
};
type Issued = { id: string; secret: string; endpoint: string; expiresAt: string };
type ReaderSnapshot = {
  projectId: string;
  projectRevision: number;
  checkedAt: string;
  visibility: "all" | "sponsored";
  readers: Reader[];
};
type Props = { projectId: string; role: "owner" | "editor" | "viewer"; projectRevision: number };

function ReaderPanel({ projectId, role, projectRevision }: Props) {
  const path = "/projects/" + encodeURIComponent(projectId) + "/readers";
  const uid = useId();
  const [open, setOpen] = useState(false);
  // The fragment keys the local snapshot by canvas revision and permission scope.
  // HTTP sends only the unchanged reader-list path to the server.
  const result = useResource<ReaderSnapshot>(open ? path + "#" + role + "-" + projectRevision : null, 30_000);
  const showsAllReaders = result.data ? result.data.visibility === "all" : role === "owner";
  const [client, setClient] = useState<Client>("codex");
  const [days, setDays] = useState(7);
  const [issued, setIssued] = useState<Issued | null>(null);
  const [busy, setBusy] = useState(false);
  const [removing, setRemoving] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const [showKey, setShowKey] = useState(false);
  async function createReader() {
    setBusy(true);
    setError("");
    setIssued(null);
    setCopied(false);
    setShowKey(false);
    try {
      const next = await api<Issued>(path, { client, days });
      setIssued(next);
      await result.reload();
    } catch (e) {
      setError(errorText(e));
      await result.reload();
    } finally {
      setBusy(false);
    }
  }
  async function revokeReader(id: string) {
    setBusy(true);
    setError("");
    try {
      await api(path + "/" + encodeURIComponent(id), undefined, "DELETE");
      if (issued?.id === id) setIssued(null);
      await result.reload();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
      setRemoving(null);
    }
  }
  function togglePanel(expanded: boolean) {
    setOpen(expanded);
    if (!expanded) {
      setIssued(null);
      setCopied(false);
      setShowKey(false);
      setRemoving(null);
    }
  }
  async function copyKey(secret: string) {
    try {
      await navigator.clipboard.writeText(secret);
      setCopied(true);
    } catch {
      setShowKey(true);
    }
  }
  return (
    <details
      className="my-4 border-y py-3"
      open={open}
      onToggle={(event) => togglePanel(event.currentTarget.open)}
    >
      <summary className="cursor-pointer font-medium">
        <Cable size={16} className="mr-2 inline" />
        Connect another agent
      </summary>
      {open && (
        <div className="space-y-4 pt-4 text-sm">
          <p>
            Give an MCP client a read-only key for this project. Anyone holding the key can read its
            shared entries until it expires or you revoke it.
          </p>
          {error && <ErrorBox message={error} />}
          {result.error && <ErrorBox message={result.error} />}
          <div className="flex flex-wrap items-end gap-3">
            <label htmlFor={uid + "client"} className="grid gap-1">
              Client
              <select
                id={uid + "client"}
                className="rounded border bg-background p-2"
                value={client}
                onChange={(e) => {
                  setClient(e.target.value as Client);
                  setIssued(null);
                }}
              >
                {Object.entries(clients).map(([id, name]) => (
                  <option key={id} value={id}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
            <label htmlFor={uid + "days"} className="grid gap-1">
              Expires in
              <select
                id={uid + "days"}
                className="rounded border bg-background p-2"
                value={days}
                onChange={(e) => setDays(Number(e.target.value))}
              >
                {[1, 7, 30].map((n) => (
                  <option key={n} value={n}>
                    {n} {n === 1 ? "day" : "days"}
                  </option>
                ))}
              </select>
            </label>
            <Button
              variant="outline"
              size="sm"
              disabled={busy || result.loading || !!result.error}
              onClick={createReader}
            >
              <KeyRound />
              Create read-only key
            </Button>
          </div>
          {issued && !result.error && (
            <div className="rounded border bg-muted p-4 space-y-3">
              <strong>Save your key now</strong>
              <p>
                Store the key in your client’s secret settings. This is the only time SharedMind
                displays it.
              </p>
              <div className="flex flex-wrap gap-2">
                <Button size="sm" onClick={() => copyKey(issued.secret)}>
                  {copied ? <Check /> : <Copy />}
                  {copied ? "Key copied" : "Copy key"}
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setShowKey(!showKey)}>
                  {showKey ? "Hide key" : "Show key"}
                </Button>
              </div>
              {showKey && <code className="block break-all select-all">{issued.secret}</code>}
              {client === "codex" ? (
                <div>
                  <p>
                    Set the key as <code>SHAREDMIND_PROJECT_TOKEN</code> in the environment that
                    starts Codex, then run
                  </p>
                  <code className="mt-2 block break-all select-all">
                    codex mcp add sharedmind-project --url {issued.endpoint} --bearer-token-env-var
                    SHAREDMIND_PROJECT_TOKEN
                  </code>
                </div>
              ) : (
                <div>
                  <p>
                    Use streamable HTTP and set the Authorization header to <code>Bearer</code>, a
                    space, then the key from your secret settings.
                  </p>
                  <code className="block break-all select-all">{issued.endpoint}</code>
                </div>
              )}
              <p>
                In a new agent session, ask it to read the current project and cite its revision.
              </p>
            </div>
          )}
          <section aria-labelledby={uid + "reader-status"} className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 id={uid + "reader-status"} className="font-medium">
                {showsAllReaders ? "Active project readers" : "Your active readers"}
              </h3>
              <Button size="sm" variant="ghost" disabled={result.loading || busy} onClick={result.reload}>
                <RefreshCw aria-hidden="true" /> Refresh status
              </Button>
            </div>
            <p className="text-muted-foreground">Each key records the last revision a tool fetched. A person may still need to read or act on the decision.</p>
            {result.data ? (
              <div>
                <p className="text-xs text-muted-foreground">
                  Project revision {result.data.projectRevision} · Checked{" "}
                  <time dateTime={result.data.checkedAt}>{new Date(result.data.checkedAt).toLocaleString()}</time>
                </p>
                {!result.data.readers.length && (
                  <p className="mt-1 text-muted-foreground">No active keys.</p>
                )}
                {result.data.readers.map((r) => (
                  <div
                    key={r.id}
                    className="flex flex-wrap items-center justify-between gap-2 border-b py-2"
                  >
                    <span>
                      {clients[r.client]} · @{r.sponsorHandle}{" "}
                      <span className="block font-medium">
                        {{
                          unread: "Unread · no revision fetched",
                          behind: `Behind · last fetched revision ${r.lastReadRevision}`,
                          current: `Current · fetched revision ${r.lastReadRevision}`,
                        }[r.status] ?? "Fetch status unavailable"}
                      </span>
                      <small className="block text-muted-foreground">
                        {r.lastReadAt && <>Last fetch <time dateTime={r.lastReadAt}>{new Date(r.lastReadAt).toLocaleString()}</time> · </>}
                        Expires {new Date(r.expiresAt).toLocaleDateString()}
                      </small>
                    </span>
                    {removing === r.id ? (
                      <div className="flex gap-1">
                        <Button
                          variant="destructive"
                          size="sm"
                          disabled={busy}
                          onClick={() => revokeReader(r.id)}
                        >
                          Confirm revocation
                        </Button>
                        <Button variant="ghost" size="sm" onClick={() => setRemoving(null)}>
                          Cancel
                        </Button>
                      </div>
                    ) : (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busy}
                        onClick={() => setRemoving(r.id)}
                      >
                        Revoke
                      </Button>
                    )}
                  </div>
                ))}
              </div>
            ) : result.loading && <p role="status" className="text-muted-foreground">Checking project readers…</p>}
          </section>
        </div>
      )}
    </details>
  );
}

export function ProjectReaders(props: Props) {
  return <ReaderPanel key={props.projectId} {...props} />;
}
