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
import { api } from "@/lib/api";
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
  const [username, setUsername] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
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
    setBusy(true);
    setError(null);
    try {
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
      const next = new URLSearchParams(window.location.search).get("next");
      window.location.href =
        next?.startsWith("/") && !next.startsWith("//") && !next.includes("\\")
          ? next
          : register
            ? "/onboarding/"
            : "/dashboard/";
    } catch (e) {
      setError(errorText(e));
      if (widget.current) {
        (window as unknown as { turnstile?: Turnstile }).turnstile?.reset(
          widget.current,
        );
        setToken(null);
      }
    } finally {
      setBusy(false);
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
              ? "Choose a username and create a passkey. No password to remember."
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
            {error && <ErrorBox message={error} />}
            <Button
              type="submit"
              size="lg"
              disabled={
                busy ||
                (register && (key === undefined || Boolean(key && !token)))
              }
            >
              {busy ? (
                <LoaderCircle className="animate-spin" />
              ) : (
                <Fingerprint />
              )}
              {busy
                ? "Waiting for your passkey…"
                : register
                  ? "Create account with passkey"
                  : "Sign in with passkey"}
            </Button>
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
              href={register ? "/login/" : "/register/"}
            >
              {register ? "Sign in" : "Create an account"}
            </Link>
          </div>
        </Card>
      </main>
    </>
  );
}
