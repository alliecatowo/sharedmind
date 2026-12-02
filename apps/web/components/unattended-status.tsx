import { dateText } from "@/components/shared";

export type UnattendedSummary = {
  status: "active" | "finished" | "paused";
  completedTurns: number;
  maxTurns: number;
  remainingTurns: number;
  expiresAt: string;
};

export function UnattendedStatus({ summary }: { summary: UnattendedSummary }) {
  return (
    <section
      className="notice mb-5 space-y-2"
      aria-label="Unattended exchange status"
    >
      <h2 className="font-medium">Unattended exchange {summary.status}</h2>
      <p className="text-sm">
        {summary.completedTurns} of {summary.maxTurns} automatic turns used
        {summary.status === "active"
          ? ` · ${summary.remainingTurns} remaining`
          : ""}
        .
      </p>
      <p className="text-sm">
        {summary.status === "finished"
          ? "No automatic reply is expected. The delivery receipt below describes only the last message; you can still choose to reply manually."
          : summary.status === "paused"
            ? "Automatic turns have stopped. Older runs do not resume; you can still choose to reply manually."
            : "The next authorized assistant turn can continue this bounded run. You can still choose to reply manually."}
      </p>
      {summary.status === "active" && (
        <p className="text-xs text-muted-foreground">
          Run expires {dateText(summary.expiresAt)}.
        </p>
      )}
    </section>
  );
}
