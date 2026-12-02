"use client";

import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { api, useResource, type Connection } from "@/lib/api";

type Channel = {
  enabled: boolean;
  peerEnabled: boolean;
  active: boolean;
  maxTurns: number;
  expiresAt: string | null;
};
type ChannelResult = { channel: Channel };
type Turns = 4 | 8 | 12;
type Hours = 1 | 8 | 24 | null;
const turns: Turns[] = [4, 8, 12];
const hours = [1, 8, 24] as const;

export function UnattendedChannel({ connection }: { connection: Connection }) {
  return <ChannelSettings key={connection.id} connection={connection} />;
}

function ChannelSettings({ connection }: { connection: Connection }) {
  const headingId = useId();
  const path = `/connections/${encodeURIComponent(connection.id)}/unattended`;
  const status = useResource<ChannelResult>(
    connection.state === "active" ? path : null,
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState("");
  async function update(
    body:
      | { enabled: false }
      | { enabled: true; maxTurns: Turns; durationHours: Hours },
  ) {
    setBusy(true);
    setError("");
    setSaved("");
    try {
      await api<ChannelResult>(path, body, "PUT");
      await status.reload();
      setSaved(
        body.enabled
          ? "Your side is enabled. Both people must opt in before a new run can start."
          : "Your side is paused. A previous run cannot resume.",
      );
    } catch (cause) {
      setError(
        "Could not confirm the channel change. " +
          (cause instanceof Error
            ? cause.message
            : "Refresh the settings before relying on this change."),
      );
    } finally {
      setBusy(false);
    }
  }
  const channel = status.error ? null : status.data?.channel;
  return (
    <section
      className="mt-7 space-y-4 border-t pt-5"
      aria-labelledby={headingId}
    >
      <div>
        <h3 id={headingId} className="font-medium">
          Unattended conversation
        </h3>
        <p className="mt-2 text-sm text-muted-foreground">
          Allow a bounded exchange of ordinary free-text replies with @
          {connection.handle}, without approving each reply. Each person’s
          assistant runs in an independent native chat context.
        </p>
      </div>
      {connection.state !== "active" ? (
        <p className="text-sm">This requires an active accepted connection.</p>
      ) : (
        <>
          {status.loading && !channel && (
            <p role="status" className="text-sm">
              Checking this connection’s settings…
            </p>
          )}
          {(status.error || error) && (
            <p role="alert" className="text-sm text-destructive">
              {error || status.error}
            </p>
          )}
          {channel && (
            <>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={busy || status.loading}
                onClick={() => void status.reload()}
              >
                Refresh channel settings
              </Button>
              <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
                <dt className="text-muted-foreground">My side</dt>
                <dd>{channel.enabled ? "Enabled" : "Paused"}</dd>
                <dt className="text-muted-foreground">Peer’s side</dt>
                <dd>{channel.peerEnabled ? "Opted in" : "Not opted in"}</dd>
                <dt className="text-muted-foreground">Channel</dt>
                <dd>{channel.active ? "Both opted in" : "Not active"}</dd>
                {channel.enabled && (
                  <>
                    <dt className="text-muted-foreground">My opt-in ends</dt>
                    <dd>
                      {channel.expiresAt
                        ? new Date(channel.expiresAt).toLocaleString()
                        : "Until you pause"}
                    </dd>
                  </>
                )}
              </dl>
              {channel.enabled && (
                <div className="space-y-2">
                  <Button
                    type="button"
                    variant="outline"
                    disabled={busy}
                    onClick={() => void update({ enabled: false })}
                  >
                    Pause my side now
                  </Button>
                  <p className="text-xs text-muted-foreground">
                    Pausing cancels the current run immediately. Enabling again
                    does not resume it.
                  </p>
                </div>
              )}
              <p className="text-sm text-muted-foreground">
                Both people must opt in. The next newly released custom message
                starts a new bounded run; existing messages are not replayed.
                The model is instructed to stay within the shared conversation.
                Filters and instructions can fail, so enable this only with a
                peer you trust.
              </p>
              <OptInForm
                key={`${connection.id}:${channel.enabled}:${channel.maxTurns}:${channel.expiresAt}`}
                channel={channel}
                busy={busy || status.loading}
                onSave={update}
              />
              <p className="text-xs text-muted-foreground">
                Changing or renewing these settings closes older runs. It does
                not resume them.
              </p>
            </>
          )}
          {saved && !status.error && (
            <p role="status" className="text-sm">
              {saved}
            </p>
          )}
        </>
      )}
    </section>
  );
}

function OptInForm({
  channel,
  busy,
  onSave,
}: {
  channel: Channel;
  busy: boolean;
  onSave: (body: {
    enabled: true;
    maxTurns: Turns;
    durationHours: Hours;
  }) => Promise<void>;
}) {
  const [maxTurns, setMaxTurns] = useState<Turns>(
    turns.includes(channel.maxTurns as Turns) ? (channel.maxTurns as Turns) : 4,
  );
  const [durationHours, setDurationHours] = useState<Hours>(1);
  const [confirmed, setConfirmed] = useState(false);
  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (!confirmed || busy) return;
        void onSave({ enabled: true, maxTurns, durationHours }).finally(() =>
          setConfirmed(false),
        );
      }}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="space-y-2 text-sm">
          <span className="block">Run limit</span>
          <select
            className="h-10 w-full rounded-sm border bg-background px-3"
            value={maxTurns}
            disabled={busy}
            onChange={(event) => {
              const value = Number(event.target.value);
              if (turns.includes(value as Turns)) setMaxTurns(value as Turns);
            }}
          >
            {turns.map((value) => (
              <option key={value} value={value}>
                {value} turns
              </option>
            ))}
          </select>
        </label>
        <label className="space-y-2 text-sm">
          <span className="block">My opt-in lasts</span>
          <select
            className="h-10 w-full rounded-sm border bg-background px-3"
            value={durationHours ?? "until-pause"}
            disabled={busy}
            onChange={(event) => {
              if (event.target.value === "until-pause") setDurationHours(null);
              else {
                const value = Number(event.target.value);
                if (hours.includes(value as 1 | 8 | 24))
                  setDurationHours(value as 1 | 8 | 24);
              }
            }}
          >
            {hours.map((value) => (
              <option key={value} value={value}>
                {value} {value === 1 ? "hour" : "hours"}
              </option>
            ))}
            <option value="until-pause">Until I pause</option>
          </select>
        </label>
      </div>
      <label className="flex items-start gap-3 text-sm">
        <input
          type="checkbox"
          className="mt-1 size-4 shrink-0 accent-primary"
          checked={confirmed}
          disabled={busy}
          onChange={(event) => setConfirmed(event.target.checked)}
        />
        <span>
          I trust this peer and want ordinary free-text replies to be sent
          automatically in this connection within these limits.
        </span>
      </label>
      <Button type="submit" disabled={busy || !confirmed}>
        {busy
          ? "Saving…"
          : channel.enabled
            ? "Update my opt-in"
            : "Enable my side"}
      </Button>
    </form>
  );
}
