"use client";
import { useSyncExternalStore } from "react";
import { api } from "./api";

export type ChatGptSignInStatus = { available: boolean; linked?: boolean; hasPasskey?: boolean };
type Start = { mode: "login"; next: string | null }
  | { mode: "register"; next: string | null; username: string; turnstileToken: string | null }
  | { mode: "link" };

export async function startChatGptSignIn(input: Start) {
  const { authorizationUrl } = await api<{ authorizationUrl: string }>("/auth/chatgpt/start", input);
  if (new URL(authorizationUrl).origin !== "https://auth.openai.com") throw new Error("ChatGPT sign-in is unavailable.");
  window.location.assign(authorizationUrl);
}

const subscribe = (update: () => void) => {
  window.addEventListener("popstate", update);
  return () => window.removeEventListener("popstate", update);
};
const snapshot = () => new URLSearchParams(window.location.search).get("chatgpt");
export function useChatGptSignInResult() {
  return useSyncExternalStore(subscribe, snapshot, () => null);
}

export function chatGptSignInError(result: string | null) {
  switch (result) {
    case "cancelled": return "ChatGPT sign-in was cancelled. You can try again.";
    case "no-account": return "This ChatGPT identity has no SharedMind account. Create an account, or sign in with your passkey and link ChatGPT in Settings.";
    case "link-conflict": return "That identity could not be linked. Check that this sign-in is recent and the ChatGPT account is available to link.";
    case "username-unavailable": return "Choose another SharedMind username and try again.";
    case "retry": return "ChatGPT sign-in could not be verified. Start again from SharedMind.";
    default: return null;
  }
}
