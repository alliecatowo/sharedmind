"use client";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import {
  startAuthentication,
  startRegistration,
} from "@simplewebauthn/browser";
import { Fingerprint, ShieldCheck, LoaderCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Header, ErrorBox, errorText } from "@/components/shared";
import { api, useResource, type Profile } from "@/lib/api";
import { useReturnPath, withReturnPath } from "@/lib/navigation";
import { chatGptSignInError, startChatGptSignIn, useChatGptSignInResult, type ChatGptSignInStatus } from "@/lib/chatgpt-sign-in";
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
  const next = useReturnPath();
  const [username, setUsername] = useState("");
  const [busy, setBusy] = useState<"passkey" | "chatgpt" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const chatGpt = useResource<ChatGptSignInStatus>("/auth/chatgpt/status");
  const signInResult = useChatGptSignInResult();
  const authError = error ?? (busy ? null : chatGptSignInError(signInResult));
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
    const useChatGpt = (e.nativeEvent as SubmitEvent).submitter?.hasAttribute("data-oai-siwc-button");
    setBusy(useChatGpt ? "chatgpt" : "passkey");
    setError(null);
    try {
      if (useChatGpt) {
        await startChatGptSignIn(register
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
          <span className="eyebrow">A more personal connection</span>
          <h1>
            Your assistant knows you.
            <br />
            Now it can know your people.
          </h1>
          <p>
            Keep your own assistant, context, and boundaries. Start with one
            person you trust.
          </p>
          <div className="flex gap-3 items-start text-sm mt-7 text-muted-foreground">
            <ShieldCheck className="shrink-0 mt-0.5" size={20} />
            <span>
              Connections require both people’s consent. Sharing settings stay
              in your control.
            </span>
          </div>
        </div>
        <Card className="auth-card">
          <div className="step-icon mb-5">
            <Fingerprint />
          </div>
          <h2>{register ? "Create your SharedMind" : "Welcome back."}</h2>
          <p>
            {register
              ? chatGpt.data?.available
                ? "Choose a SharedMind username and a sign-in method."
                : "Choose a username and create a passkey. No password to remember."
              : chatGpt.data?.available
                ? "Use the sign-in method you set up for SharedMind."
                : "Sign in securely with the passkey you created for SharedMind."}
          </p>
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
            {chatGpt.data?.available === true && (
              <>
                <Button
                  type="submit"
                  data-oai-siwc-button=""
                  variant="outline"
                  size="lg"
                  disabled={Boolean(busy) || (register && (key === undefined || Boolean(key && !token)))}
                >
                  {busy === "chatgpt" ? "Opening ChatGPT…" : "Continue with ChatGPT"}
                </Button>
                <p className="text-xs text-muted-foreground leading-relaxed">
                  SharedMind uses an account identifier for sign-in. See the{" "}
                  <Link className="underline" href="/privacy/">Privacy Policy</Link>.
                </p>
              </>
            )}
            <p className="text-xs text-muted-foreground leading-relaxed">
              {register ? (
                <>
                  By creating an account, you agree to the{" "}
                  <Link className="underline" href="/terms/">
                    Terms
                  </Link>{" "}
                  and{" "}
                  <Link className="underline" href="/privacy/">
                    Privacy Policy
                  </Link>
                  . Your device may use a fingerprint, face, or screen lock.
                </>
              ) : (
                "Use your device, password manager, or security key when prompted."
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
        </Card>
      </main>
    </>
  );
}
