"use client";
import Link from "next/link";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  startAuthentication,
  startRegistration,
} from "@simplewebauthn/browser";
import { Fingerprint, LoaderCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { CopyButton, Header, ErrorBox, errorText } from "@/components/shared";
import { api, useResource, type Profile } from "@/lib/api";
import { captureLegacyAuthInvitation } from "@/lib/personal-invitation";
import { useReturnPath, withReturnPath } from "@/lib/navigation";
import { signInError, startWebsiteSignIn, useSignInResult, providerNames, type SignInStatus, type SignInProvider } from "@/lib/chatgpt-sign-in";
type Turnstile = {
  render: (
    el: HTMLElement,
    options: {
      sitekey: string;
      callback: (token: string) => void;
      "expired-callback": () => void;
      "error-callback": () => void;
    },
  ) => string;
  remove: (id: string) => void;
  reset: (id: string) => void;
};
export function AuthPage({ register = false }: { register?: boolean }) {
  const requestedNext = useReturnPath();
  const [legacyInvite, setLegacyInvite] = useState<ReturnType<typeof captureLegacyAuthInvitation>>(null);
  useLayoutEffect(() => {
    const recovered = captureLegacyAuthInvitation();
    if (recovered) queueMicrotask(() => setLegacyInvite(recovered));
  }, []);
  const next = legacyInvite ? "/invite/" : requestedNext;
  const [username, setUsername] = useState("");
  const [busy, setBusy] = useState<"passkey" | SignInProvider | null>(null);
  const [error, setError] = useState<string | null>(null);
  const chatGpt = useResource<SignInStatus>("/auth/chatgpt/status");
  const chatGptAvailable = chatGpt.data?.available === true;
  const github = useResource<SignInStatus>("/auth/github/status");
  const githubAvailable = github.data?.available === true;
  const externalAvailable = chatGptAvailable || githubAvailable;
  const chatResult = useSignInResult("chatgpt");
  const githubResult = useSignInResult("github");
  const authError = error ?? (busy ? null : signInError("chatgpt", chatResult) ?? signInError("github", githubResult));
  const [key, setKey] = useState<string | null | undefined>(undefined);
  const [token, setToken] = useState<string | null>(null);
  const captcha = useRef<HTMLDivElement>(null);
  const widget = useRef<string | null>(null);
  useEffect(() => {
    if (register)
      api<{ turnstileSiteKey: string | null }>("/auth/config")
        .then((c) => setKey(c.turnstileSiteKey))
        .catch((e) => setError(errorText(e)));
  }, [register]);
  useEffect(() => {
    if (!key) return;
    let canceled = false;
    const render = () => {
      const ts = (window as unknown as { turnstile?: Turnstile }).turnstile;
      if (!ts || !captcha.current || canceled) return;
      widget.current = ts.render(captcha.current, {
        sitekey: key,
        callback: setToken,
        "expired-callback": () => setToken(null),
        "error-callback": () => {
          setToken(null);
          setError(
            "The verification could not load. Please refresh and try again.",
          );
        },
      });
    };
    const existing = document.querySelector<HTMLScriptElement>(
      "script[data-turnstile]",
    );
    if (existing) {
      if ((window as unknown as { turnstile?: Turnstile }).turnstile) render();
      else existing.addEventListener("load", render);
    } else {
      const script = document.createElement("script");
      script.src =
        "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
      script.async = true;
      script.dataset.turnstile = "true";
      script.onload = render;
      script.onerror = () =>
        setError(
          "Could not load verification. Check your connection and refresh.",
        );
      document.head.appendChild(script);
    }
    return () => {
      canceled = true;
      const ts = (window as unknown as { turnstile?: Turnstile }).turnstile;
      if (widget.current) ts?.remove(widget.current);
    };
  }, [key]);
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const method = (e.nativeEvent as SubmitEvent).submitter?.getAttribute("data-provider");
    const provider = method === "github" || method === "chatgpt" ? method : null;
    setBusy(provider ?? "passkey");
    setError(null);
    try {
      if (provider) {
        await startWebsiteSignIn(provider, register
          ? { mode: "register", username, turnstileToken: token, next }
          : { mode: "login", next });
        return;
      }
      if (register) {
        const options = await api<
          Parameters<typeof startRegistration>[0]["optionsJSON"]
        >("/auth/register/options", { username, turnstileToken: token });
        const credential = await startRegistration({ optionsJSON: options });
        await api("/auth/register/verify", { credential });
      } else {
        const options = await api<
          Parameters<typeof startAuthentication>[0]["optionsJSON"]
        >("/auth/login/options", {});
        const credential = await startAuthentication({ optionsJSON: options });
        await api("/auth/login/verify", { credential });
      }
      // A fresh account must establish its agent identity before invitation
      // acceptance or OAuth consent. Keep the original destination throughout.
      const needsProfile =
        register ||
        !(await api<{ profile: Profile | null }>("/profile")).profile;
      window.location.href = needsProfile
        ? withReturnPath("/onboarding/", next)
        : (next ?? "/dashboard/");
    } catch (e) {
      setError(errorText(e));
      if (widget.current) {
        (window as unknown as { turnstile?: Turnstile }).turnstile?.reset(
          widget.current,
        );
        setToken(null);
      }
    } finally {
      setBusy(null);
    }
  }
  return (
    <>
      <Header />
      <main className="auth-layout wrap">
        <div className="auth-story">
          <p className="notebook-section-label">Your SharedMind account</p>
          <h1>
            {register
              ? "Start your private library."
              : "Return to your notebook."}
          </h1>
          <p>
            Keep useful details in one place. Choose the wording your connected
            assistant or an accepted connection can read.
          </p>
          <dl className="auth-facts">
            <div>
              <dt>Sign-in</dt>
              <dd>{["Passkey", ...(githubAvailable ? ["GitHub"] : []), ...(chatGptAvailable ? ["ChatGPT"] : [])].join(" · ")}</dd>
            </div>
            <div>
              <dt>New notes</dt>
              <dd>Private until you choose to share them</dd>
            </div>
          </dl>
          <Link className="text-link" href="/">
            Try the browser notebook first <span aria-hidden="true">↗</span>
          </Link>
        </div>
        <section
          className="auth-card"
          aria-label={register ? "Create an account" : "Sign in"}
        >
          <div className="auth-mark" aria-hidden="true">
            <Fingerprint />
          </div>
          <h2>
            {register ? "Create your account" : externalAvailable ? "Sign in to SharedMind" : "Sign in with your passkey"}
          </h2>
          <p>
            {register
              ? externalAvailable
                ? "Choose a SharedMind username and a sign-in method."
                : "Choose a username. When you continue, your device or password manager will offer to create and save your first SharedMind passkey."
              : externalAvailable
                ? "Use the sign-in method you set up for SharedMind."
                : "Sign in securely with the passkey you created for SharedMind."}
          </p>
          {legacyInvite?.invalid && <p role="status">This invitation code is invalid. Ask the sender for a new link.</p>}
          {legacyInvite?.recoveryCode && (
            <div className="notice space-y-2">
              <p>Tab storage is unavailable. Keep this code, then paste it on the invitation page after signing in.</p>
              <CopyButton text={legacyInvite.recoveryCode} label="Copy invitation code" />
              <details><summary>Show code for manual copying</summary><code className="break-all">{legacyInvite.recoveryCode}</code></details>
            </div>
          )}
          <form onSubmit={submit} className="form-stack">
            {register && (
              <div className="field">
                <Label htmlFor="username">Account username</Label>
                <Input
                  id="username"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  required
                  pattern="[A-Za-z0-9_-]{3,32}"
                  minLength={3}
                  maxLength={32}
                  placeholder="Your username"
                  autoComplete="username webauthn"
                />
                <small>
                  3–32 letters, numbers, underscores, or hyphens. Your public
                  handle comes next.
                </small>
              </div>
            )}
            {register && key && <div ref={captcha} />}
            {authError && <ErrorBox message={authError} />}
            <Button
              type="submit"
              size="lg"
              disabled={
                Boolean(busy) ||
                (register && (key === undefined || Boolean(key && !token)))
              }
            >
              {busy === "passkey" ? (
                <LoaderCircle className="animate-spin" />
              ) : (
                <Fingerprint />
              )}
              {busy === "passkey"
                ? "Waiting for your passkey…"
                : register
                  ? "Create account with passkey"
                  : "Sign in with passkey"}
            </Button>
            {(["github", "chatgpt"] as const).map(provider => (provider === "github" ? githubAvailable : chatGptAvailable) && (
              <Button key={provider} type="submit" data-provider={provider}
                data-oai-siwc-button={provider === "chatgpt" ? "" : undefined}
                variant="outline" size="lg"
                disabled={Boolean(busy) || (register && (key === undefined || Boolean(key && !token)))}>
                {busy === provider ? `Opening ${providerNames[provider]}…` : `Continue with ${providerNames[provider]}`}
              </Button>
            ))}
            <p className="text-xs text-muted-foreground leading-relaxed">
              {register ? (
                <>
                  {externalAvailable ? "By creating an account, you agree to the " : "Your device or password manager saves your new passkey. By creating an account, you agree to the "}
                  <Link className="underline" href="/terms/">
                    Terms
                  </Link>{" "}
                  and{" "}
                  <Link className="underline" href="/privacy/">
                    Privacy Policy
                  </Link>
                  . {!externalAvailable && "Your device may use a fingerprint, face, or screen lock."}
                </>
              ) : (
                externalAvailable ? "For an existing account, choose the method you linked to it." : "Use your device, password manager, or security key when prompted."
              )}
            </p>
          </form>
          <div className="border-t pt-6 mt-6 text-sm text-muted-foreground">
            {register ? "Already have an account? " : "New to SharedMind? "}
            <Link
              className="font-medium text-primary underline underline-offset-4"
              href={withReturnPath(register ? "/login/" : "/register/", next)}
            >
              {register ? "Sign in" : "Create an account"}
            </Link>
          </div>
        </section>
      </main>
    </>
  );
}
