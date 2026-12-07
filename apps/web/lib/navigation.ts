"use client";
import { useSyncExternalStore } from "react";
const uuid = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;
export function projectSourcePath(project: string, entry: string) {
  return uuid.test(project) && uuid.test(entry) ? `/projects/?id=${project}#entry-${entry}` : null;
}

/** Return destinations must remain relative to this origin, including OAuth consent. */
export function safeReturnPath(value: string | null): string | null {
  if (
    !value ||
    value.length > 4096 ||
    !value.startsWith("/") ||
    value.startsWith("//") ||
    value.includes("\\") ||
    /[\u0000-\u001f\u007f]/.test(value)
  )
    return null;
  // A project invitation is a bearer. Auth flows only need its clean return page.
  if (/^\/projects\/?(?:\?[^#]*)?#invite=/i.test(value)) return "/projects/";
  if (/^\/projects\/?\?[^#]*#entry-/i.test(value)) {
    const url = new URL(value, "https://sharedmind.invalid");
    return projectSourcePath(url.searchParams.get("id") ?? "", url.hash.slice(7)) ?? "/projects/";
  }
  if (/^\/invite\/?(?:[?#]|$)/i.test(value)) return "/invite/";
  return value;
}
const subscribe = (onChange: () => void) => {
  window.addEventListener("popstate", onChange);
  return () => window.removeEventListener("popstate", onChange);
};
const snapshot = () =>
  safeReturnPath(new URLSearchParams(window.location.search).get("next"));
export function useReturnPath() {
  return useSyncExternalStore(subscribe, snapshot, () => null);
}
const currentPathSnapshot = () =>
  safeReturnPath(
    window.location.pathname + window.location.search + window.location.hash,
  );
/** Preserve a private page's complete local destination when authentication is required. */
export function useCurrentReturnPath() {
  return useSyncExternalStore(subscribe, currentPathSnapshot, () => null);
}
export function withReturnPath(path: string, next: string | null) {
  return next ? `${path}?next=${encodeURIComponent(next)}` : path;
}
