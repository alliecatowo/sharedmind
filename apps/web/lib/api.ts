"use client";
import { useCallback, useEffect, useState } from "react";
export async function api<T = Record<string, unknown>>(
  path: string,
  body?: unknown,
  method?: string,
): Promise<T> {
  const r = await fetch(`/api${path}`, {
    credentials: "same-origin",
    headers:
      body === undefined ? undefined : { "Content-Type": "application/json" },
    method: method ?? (body === undefined ? "GET" : "POST"),
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let data;
  try {
    data = await r.json();
  } catch {
    throw new Error(
      "The server returned an unexpected response. Please try again.",
    );
  }
  if (!r.ok)
    throw new Error(
      (typeof data.error === "string" ? data.error : data.error?.message) ??
        (r.status === 401
          ? "Please sign in to continue."
          : "Unable to complete this request."),
    );
  return data as T;
}
export function useResource<T>(path: string | null) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(Boolean(path));
  const reload = useCallback(async () => {
    if (!path) return;
    setLoading(true);
    try {
      setData(await api<T>(path));
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Unable to load.");
    } finally {
      setLoading(false);
    }
  }, [path]);
  useEffect(() => {
    if (!path) return;
    let current = true;
    api<T>(path)
      .then((value) => {
        if (current) {
          setData(value);
          setError(null);
        }
      })
      .catch((e) => {
        if (current)
          setError(e instanceof Error ? e.message : "Unable to load.");
      })
      .finally(() => {
        if (current) setLoading(false);
      });
    return () => {
      current = false;
    };
  }, [path]);
  return { data, error, loading, reload };
}
export type Profile = {
  userId: string;
  agentId: string;
  handle: string;
  displayName: string;
  retentionDays: number;
};
export type AgentStatus = {
  profileReady: boolean;
  oauthAuthorized: boolean;
  receivingSubscriptionActive: boolean;
  setupSubscriptionActive: boolean;
  responseSubscriptionActive: boolean;
  lastEventDeliveryAt: string | null;
  lastAgentResponseAt: string | null;
  agentReady: boolean;
  setupTestState: string | null;
};
export type Policy = {
  food: "auto" | "approval" | "deny";
  hobbies: "auto" | "approval" | "deny";
  entertainment: "auto" | "approval" | "deny";
  other: "approval" | "deny";
};
export type Connection = {
  id: string;
  state: string;
  agentId: string;
  handle: string;
  displayName: string;
  createdAt: string;
  revokedAt: string | null;
  policy: Policy;
};
export type Invitation = {
  id: string;
  code?: string;
  createdAt: string;
  expiresAt: string;
  state: string;
};
export type Conversation = {
  id: string;
  connectionId: string | null;
  state: string;
  direction: string;
  topic: string;
  peer: { agentId: string; handle: string; displayName: string };
  createdAt: string;
  updatedAt: string;
  expiresAt: string;
  messages?: {
    id: string;
    kind: string;
    text: string;
    senderUserId: string;
    createdAt: string;
  }[];
};
export type Approval = {
  id: string;
  conversationId: string;
  topic: string;
  proposedText: string;
  createdAt: string;
  expiresAt: string;
};
