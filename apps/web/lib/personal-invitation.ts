import { safeReturnPath } from "./navigation";

export const personalInvitationStorageKey = "sharedmind.pending-personal-invitation";
const codePattern = /^[A-Za-z0-9_-]{43}$/;
let generation = 0;

export type PendingPersonalInvitation = {
  code: string;
  generation: number;
  stored: boolean;
  userId: string | null;
};

export function personalInvitationPath(code: string) {
  return "/invite/#code=" + encodeURIComponent(code);
}

export function personalInvitationCode(input: string) {
  const value = input.trim();
  if (codePattern.test(value)) return value;
  try {
    const url = new URL(value, window.location.origin);
    if (url.origin !== window.location.origin || !/^\/invite\/?$/.test(url.pathname)) return "";
    const code = new URLSearchParams(url.hash.slice(1)).get("code") ?? url.searchParams.get("code");
    return code && codePattern.test(code) ? code : "";
  } catch {
    return "";
  }
}

export function clearPersonalInvitation() {
  generation++;
  try {
    window.sessionStorage.removeItem(personalInvitationStorageKey);
  } catch {
    // The current review is invalidated even if tab storage is disabled.
  }
}

export function currentPersonalInvitation(pending: PendingPersonalInvitation) {
  const { pathname, search, hash } = window.location;
  return pending.generation === generation && pathname === "/invite/" && !search && !hash;
}

export function rememberPersonalInvitation(code: string, userId: string | null) {
  const pending = { code, userId, generation, stored: false };
  try {
    window.sessionStorage.setItem(personalInvitationStorageKey, JSON.stringify({ code, userId }));
    pending.stored = true;
  } catch {
    // An already signed-in person can still review in the open page.
  }
  return pending;
}

export function capturePersonalInvitation(): PendingPersonalInvitation | null {
  const { hash, search } = window.location;
  if (hash || search) {
    const fragment = new URLSearchParams(hash.slice(1));
    const query = new URLSearchParams(search);
    const values = [...fragment.getAll("code"), ...query.getAll("code")];
    window.history.replaceState(window.history.state, "", "/invite/");
    clearPersonalInvitation();
    if (values.length !== 1 || !codePattern.test(values[0]!)) {
      return { code: "", userId: null, generation, stored: false };
    }
    return rememberPersonalInvitation(values[0]!, null);
  }
  try {
    const raw = window.sessionStorage.getItem(personalInvitationStorageKey);
    if (!raw) return null;
    const saved = JSON.parse(raw);
    if (
      typeof saved.code === "string" &&
      codePattern.test(saved.code) &&
      (saved.userId === null || typeof saved.userId === "string")
    ) {
      return { code: saved.code, userId: saved.userId, generation, stored: true };
    }
  } catch {
    // Invalid or inaccessible storage requires the original invitation.
  }
  return null;
}

/** Recover the old auth bookmark before any sign-in or alternate-account link uses its return path. */
export function captureLegacyAuthInvitation() {
  const location = new URL(window.location.href);
  if (!/^\/(login|register)\/?$/.test(location.pathname)) return null;
  const destinations = location.searchParams.getAll("next");
  if (!destinations.length) return null;

  const raw = destinations[0]!;
  const localPath = safeReturnPath(raw) !== null;
  let target: URL | null = null;
  try {
    if (localPath || raw.startsWith(location.origin + "/")) target = new URL(raw, location.origin);
  } catch {
    // Drop an invalid or external return destination from the auth address.
  }
  const invitation =
    target?.origin === location.origin && /^\/invite\/?$/.test(target.pathname) ? target : null;
  if (destinations.length === 1 && localPath && !invitation) return null;
  if (destinations.length === 1 && raw === "/invite/" && !location.hash) return null;

  location.searchParams.delete("next");
  location.hash = "";
  if (invitation && destinations.length === 1) location.searchParams.set("next", "/invite/");
  window.history.replaceState(window.history.state, "", location.pathname + location.search);
  if (!invitation || destinations.length !== 1) return null;

  const fragment = new URLSearchParams(invitation.hash.slice(1));
  const fields = [...invitation.searchParams.entries(), ...fragment.entries()];
  if (!fields.length) return null;
  clearPersonalInvitation();
  if (fields.length !== 1 || fields[0]![0] !== "code" || !codePattern.test(fields[0]![1])) {
    return { invalid: true, recoveryCode: null };
  }
  const pending = rememberPersonalInvitation(fields[0]![1], null);
  return { invalid: false, recoveryCode: pending.stored ? null : pending.code };
}
