"use client";

import { useId, useState } from "react";
import { errorText } from "@/components/shared";
import type { MemoryBank } from "@/lib/memories";
import { api, useResource } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";

type Topic = { id: string; label: string; policy: "inherit" | "approval" | "deny"; shared: boolean };

export function ComposeTopic({
  connectionId,
  value,
  onChange,
}: {
  connectionId: string;
  value: string;
  onChange: (topicId: string) => void;
}) {
  const id = useId();
  const path = `/connections/${encodeURIComponent(connectionId)}/topics`;
  const topics = useResource<{ topics: Topic[] }>(path);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return (
    <div className="field">
      <Label htmlFor={id}>Topic</Label>
      <select
        id={id}
        className="border rounded-md p-2 bg-background"
        value={value}
        onChange={(event) => onChange(event.target.value)}
      >
        <option value="">General</option>
        {topics.data?.topics?.map((topic) => (
          <option key={topic.id} value={topic.id}>
            {topic.label}
          </option>
        ))}
      </select>
      <details>
        <summary className="cursor-pointer text-sm">Create a topic</summary>
        <div className="space-y-2 mt-2">
          <Label htmlFor={id + "-name"}>New topic name</Label>
          <Input
            id={id + "-name"}
            maxLength={60}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
          <p className="text-xs text-muted-foreground">
            The name stays private until you send a message with it. Then both of you can use it.
          </p>
          <Button
            variant="outline"
            type="button"
            disabled={busy || !name.trim()}
            onClick={async () => {
              setBusy(true);
              setError("");
              try {
                const { topic } = await api<{ topic: Topic }>(path, { label: name.trim() });
                await topics.reload();
                onChange(topic.id);
                setName("");
              } catch (cause) {
                setError(errorText(cause));
              } finally {
                setBusy(false);
              }
            }}
          >
            Create topic
          </Button>
        </div>
      </details>
      {(error || topics.error) && <p role="alert">{error || topics.error}</p>}
    </div>
  );
}

export function NamedTopicPermissions({ connectionId }: { connectionId: string }) {
  const id = useId();
  const path = `/connections/${encodeURIComponent(connectionId)}/topics`;
  const topics = useResource<{ topics: Topic[] }>(path);
  const hasTopics = !!topics.data?.topics?.length;
  const banks = useResource<{ banks: MemoryBank[] }>(hasTopics ? "/memory-banks" : null);
  const filing = useResource<{ routes: { topicId: string; bankId: string }[] }>(
    hasTopics ? `/connections/${connectionId}/topic-memory-banks` : null,
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState("");
  return (
    <section className="space-y-2">
      <h3 className="font-medium">Named topics</h3>
      <p className="text-sm text-muted-foreground">
        Create topics in New message. Each starts with your general reply rule. Named topics require an owner
        to send each free-text reply.
      </p>
      {topics.data?.topics?.map((topic) => (
        <div key={topic.id} className="space-y-2 border-t py-3">
          <div className="policy-row">
            <Label htmlFor={id + topic.id}>
              {topic.label}
              {!topic.shared && " · Private"}
            </Label>
            <select
              className="border rounded-md bg-background p-2"
              disabled={busy}
              id={id + topic.id}
              value={topic.policy}
              onChange={async (event) => {
                const mode = event.target.value;
                setBusy(true);
                setError("");
                setSaved("");
                try {
                  await api(path + "/" + topic.id + "/policy", { mode }, "PUT");
                  await topics.reload();
                  setSaved("Saved your rule for " + topic.label + ".");
                } catch (cause) {
                  setError(errorText(cause));
                } finally {
                  setBusy(false);
                }
              }}
            >
              <option value="inherit">Use general rule</option>
              <option value="approval">Ask me first</option>
              <option value="deny">Don’t share</option>
            </select>
          </div>
          {banks.data?.banks && filing.data?.routes && (
            <div className="policy-row">
              <Label htmlFor={id + topic.id + "-bank"}>Save notes from {topic.label} in</Label>
              <select
                id={id + topic.id + "-bank"}
                className="border rounded-md bg-background p-2"
                disabled={busy}
                value={filing.data.routes.find((route) => route.topicId === topic.id)?.bankId ?? ""}
                onChange={async (event) => {
                  const bankId = event.target.value || null;
                  setBusy(true);
                  setError("");
                  setSaved("");
                  try {
                    await api(path + "/" + topic.id + "/memory-bank", { bankId }, "PUT");
                    await filing.reload();
                    setSaved("Saved your filing rule for " + topic.label + ".");
                  } catch (cause) {
                    setError(errorText(cause));
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                <option value="">Use my default bank</option>
                {banks.data.banks.map((bank) => (
                  <option key={bank.id} value={bank.id}>
                    {bank.name}
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>
      ))}
      {hasTopics && (
        <p className="text-xs text-muted-foreground">
          Only notes you choose to save use these private filing rules. If a bank is hidden from ChatGPT,
          saves in chat use your default instead.
        </p>
      )}
      {(filing.error || banks.error) && <p role="alert">{filing.error || banks.error}</p>}
      {saved && <p role="status">{saved}</p>}
      {(error || topics.error) && <p role="alert">{error || topics.error}</p>}
    </section>
  );
}
