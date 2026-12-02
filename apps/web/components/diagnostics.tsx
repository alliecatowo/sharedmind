"use client";
import { Activity, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardHeader,
  CardContent,
  CardTitle,
  CardDescription,
} from "@/components/ui/card";
import {
  AppShell,
  PageHeading,
  Empty,
  ErrorBox,
  StatusBadge,
  dateText,
} from "@/components/shared";
import { useResource } from "@/lib/api";
type Diagnostics = {
  subscriptions: {
    eventType: string;
    callbackVerified: boolean;
    active: boolean;
    expiresAt: string | null;
  }[];
  deliveries: {
    eventId: string;
    eventType: string;
    occurredAt: string;
    enqueuedAt: string | null;
    lastAttemptAt: string | null;
    acknowledgedAt: string | null;
    state: string;
    agentResponseAt: string | null;
  }[];
};
export function Diagnostics() {
  const d = useResource<Diagnostics>("/event-diagnostics");
  return (
    <AppShell active="">
      <PageHeading
        title="See where the signal went."
        description="Staging-only diagnostics for your account. No message text, callback secrets, or another user’s private data."
        action={
          <Button variant="outline" size="sm" onClick={() => void d.reload()}>
            <RefreshCw />
            Refresh
          </Button>
        }
      />
      {d.error ? (
        <>
          <ErrorBox message={d.error} />
          <p className="text-sm text-muted-foreground mt-5">
            Diagnostics are available only in staging or development, after
            signing in. Production accounts cannot access this interface.
          </p>
        </>
      ) : (
        <div className="space-y-6">
          <Card>
            <CardHeader>
              <CardTitle>Event subscriptions</CardTitle>
              <CardDescription>
                Registration, callback verification, activity, and expiration
                are separate checks.
              </CardDescription>
            </CardHeader>
            <CardContent>
              {d.data?.subscriptions.length ? (
                d.data.subscriptions.map((s, i) => (
                  <div className="list-row" key={i}>
                    <div>
                      <h3 className="font-mono">{s.eventType}</h3>
                      <p>
                        Callback{" "}
                        {s.callbackVerified ? "verified" : "not verified"} ·
                        Expires {dateText(s.expiresAt)}
                      </p>
                    </div>
                    <StatusBadge state={s.active} />
                  </div>
                ))
              ) : (
                <Empty
                  icon={Activity}
                  title="No subscriptions recorded."
                  description="Establish your receiving task in a cloud Work chat, then refresh."
                />
              )}
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Delivery lifecycle</CardTitle>
              <CardDescription>
                Acknowledgment proves callback receipt. Response submission
                proves the assistant completed an exchange.
              </CardDescription>
            </CardHeader>
            <CardContent>
              {d.data?.deliveries.length ? (
                d.data.deliveries.map((event) => (
                  <div
                    key={event.eventId}
                    className="border-b last:border-0 py-5"
                  >
                    <div className="flex gap-3 justify-between mb-4">
                      <div>
                        <h3 className="text-sm font-medium font-mono">
                          {event.eventType}
                        </h3>
                        <p className="text-xs font-mono text-muted-foreground mt-2 break-all">
                          {event.eventId}
                        </p>
                      </div>
                      <StatusBadge state={event.state} />
                    </div>
                    <dl className="grid grid-cols-2 sm:grid-cols-3 gap-4 text-xs">
                      {[
                        { label: "Event persisted", at: event.occurredAt },
                        { label: "Queue submission", at: event.enqueuedAt },
                        { label: "Latest attempt", at: event.lastAttemptAt },
                        {
                          label: "Callback acknowledgment",
                          at: event.acknowledgedAt,
                        },
                        {
                          label: "Assistant response",
                          at: event.agentResponseAt,
                        },
                      ].map((stage) => (
                        <div key={stage.label}>
                          <dt className="text-muted-foreground mb-1.5">
                            {stage.label}
                          </dt>
                          <dd>{dateText(stage.at)}</dd>
                        </div>
                      ))}
                    </dl>
                  </div>
                ))
              ) : (
                <Empty
                  icon={Activity}
                  title="No delivery attempts yet."
                  description="Run the connection test after subscribing. Actual results will appear here."
                />
              )}
            </CardContent>
          </Card>
        </div>
      )}
    </AppShell>
  );
}
