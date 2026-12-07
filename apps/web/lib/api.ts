"use client";
import { useCallback, useEffect, useRef, useState } from "react";
export class ApiError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}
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
    throw new ApiError(
      (typeof data.error === "string" ? data.error : data.error?.message) ??
        (r.status === 401
          ? "Please sign in to continue."
          : "Unable to complete this request."),
      r.status,
    );
  return data as T;
}
export function useResource<T>(path: string | null, refreshWhileVisibleMs?: number) {
  const [resource, setResource] = useState<{
    path: string; data: T | null; error: string | null; status: number | null; loading: boolean;
  } | null>(null);
  const requests = useRef({ version: 0, pending: false });
  const reload = useCallback(async () => {
    if (!path) return;
    const state = requests.current;
    const version = ++state.version;
    state.pending = true;
    setResource(previous => ({
      path, data: previous?.path === path ? previous.data : null, error: null,
      status: previous?.path === path ? previous.status : null, loading: true,
    }));
    try {
      const data = await api<T>(path);
      if (state.version === version) setResource({ path, data, error: null, status: null, loading: false });
    } catch (error) {
      if (state.version === version) {
        const inaccessible = error instanceof ApiError && [401, 403, 404, 410].includes(error.status);
        setResource(previous => ({
          path, data: !inaccessible && previous?.path === path ? previous.data : null, loading: false,
          error: error instanceof Error ? error.message : "Unable to load.",
          status: error instanceof ApiError ? error.status : null,
        }));
      }
    } finally {
      if (state.version === version) state.pending = false;
    }
  }, [path]);

  useEffect(() => {
    const state = requests.current;
    let active = true;
    queueMicrotask(() => { if (active) void reload(); });
    return () => {
      active = false;
      state.version++;
      state.pending = false;
    };
  }, [reload]);

  useEffect(() => {
    if (!path || !refreshWhileVisibleMs) return;
    const refresh = () => {
      if (document.visibilityState === "visible" && !requests.current.pending) void reload();
    };
    const timer = window.setInterval(refresh, refreshWhileVisibleMs);
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("focus", refresh);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("focus", refresh);
    };
  }, [path, reload, refreshWhileVisibleMs]);

  const current = resource?.path === path ? resource : null;
  return { data: current?.data ?? null, error: current?.error ?? null, status: current?.status ?? null, loading: current?.loading ?? Boolean(path), reload };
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
  previousConversationId?: string;
  id: string;
  connectionId: string | null;
  state: string;
  direction: string;
  topic: string;
  topicLabel?: string;
  peer: { agentId: string; handle: string; displayName: string };
  createdAt: string;
  updatedAt: string;
  expiresAt: string;
  messages?: {
    id: string;
    kind: string;
    authoring?: "owner"|"assistant_draft"|"automatic"|"reviewed";
    text: string;
    senderUserId: string;
    createdAt: string;
  }[];
};
export type Approval = {
  peerHandle?: string;
  id: string;
  conversationId: string;
  topic: string;
  topicLabel?: string;
  proposedText: string;
  reviewReasons?: string[];
  createdAt: string;
  expiresAt: string;
};
