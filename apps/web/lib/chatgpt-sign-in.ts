"use client";
import { useSyncExternalStore } from "react";
import { api } from "./api";

export type SignInProvider = "chatgpt" | "github";
export const providerNames = { chatgpt: "ChatGPT", github: "GitHub" } as const;
export type SignInStatus = { available: boolean; linked?: boolean; hasPasskey?: boolean };
type Start = { mode: "login"; next: string | null }
  | { mode: "register"; next: string | null; username: string; turnstileToken: string | null }
  | { mode: "link" };

export async function startWebsiteSignIn(provider: SignInProvider, input: Start) {
  const { authorizationUrl } = await api<{ authorizationUrl: string }>(`/auth/${provider}/start`, input);
  const origin = provider === "github" ? "https://github.com" : "https://auth.openai.com";
  if (new URL(authorizationUrl).origin !== origin) throw new Error(`${providerNames[provider]} sign-in is unavailable.`);
  window.location.assign(authorizationUrl);
}

const subscribe = (update: () => void) => {
  window.addEventListener("popstate", update);
  return () => window.removeEventListener("popstate", update);
};
export function useSignInResult(provider: SignInProvider) {
  return useSyncExternalStore(subscribe, () => new URLSearchParams(window.location.search).get(provider), () => null);
}

export function signInError(provider: SignInProvider, result: string | null) {
  const label = providerNames[provider];
  switch (result) {
    case "cancelled": return `${label} sign-in was cancelled. You can try again.`;
    case "no-account": return `This ${label} identity has no SharedMind account. Create an account, or sign in with your passkey and link ${label} in Settings.`;
    case "link-conflict": return `That identity could not be linked. Check that your passkey sign-in is recent and the ${label} account is available to link.`;
    case "username-unavailable": return "Choose another SharedMind username and try again.";
    case "retry": return `${label} sign-in could not be verified. Start again from SharedMind.`;
    default: return null;
  }
}
