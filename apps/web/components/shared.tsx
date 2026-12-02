"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useSyncExternalStore, useState } from "react";
import { useTheme } from "next-themes";
import {
  BrainCircuit,
  BookOpen,
  Check,
  Copy,
  Fingerprint,
  Link2,
  LockKeyhole,
  Moon,
  Sun,
  Users,
  MessageSquare,
  ShieldCheck,
  PlugZap,
  LayoutDashboard,
  Settings2,
  CircleHelp,
  Activity,
  LogOut,
  UserRound,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { toast } from "sonner";
import { api, useResource } from "@/lib/api";
import {
  useReturnPath,
  useCurrentReturnPath,
  withReturnPath,
  safeReturnPath,
} from "@/lib/navigation";
export function Logo() {
  return (
    <Link href="/" className="logo" aria-label="SharedMind home">
      <span
        aria-hidden="true"
        className="size-8 shrink-0 bg-[url('/sharedmind.png')] bg-contain bg-center bg-no-repeat dark:bg-[url('/sharedmind-dark.png')]"
      />
      SharedMind
    </Link>
  );
}
export function ThemeToggle() {
  const { theme, setTheme } = useTheme();
  const mounted = useSyncExternalStore(
    () => () => {},
    () => true,
    () => false,
  );
  return (
    <Button
      variant="ghost"
      size="icon"
      disabled={!mounted}
      aria-label={
        mounted && theme === "dark" ? "Use light theme" : "Use dark theme"
      }
      onClick={() => setTheme(theme === "dark" ? "light" : "dark")}
    >
      {mounted && theme === "dark" ? <Sun /> : <Moon />}
    </Button>
  );
}
export function Header({ returnTo }: { returnTo?: string } = {}) {
  const requestedNext = useReturnPath();
  const next = safeReturnPath(returnTo ?? requestedNext);
  return (
    <header className="site-header wrap">
      <Logo />
      <nav className="site-nav" aria-label="Main navigation">
        <Link className="nav-text" href="/how-it-works/">
          How it works
        </Link>
        <Link className="nav-text" href="/privacy/">
          Privacy
        </Link>
        <ThemeToggle />
        <Link className="nav-text" href={withReturnPath("/login/", next)}>
          Sign in
        </Link>
        <Button asChild>
          <Link href={withReturnPath("/register/", next)}>Get started</Link>
        </Button>
      </nav>
    </header>
  );
}
export function Footer() {
  return (
    <footer className="footer wrap">
      <div className="flex items-center gap-3">
        <span className="font-medium text-foreground">SharedMind</span>
        <span>A little more connected.</span>
      </div>
      <nav className="footer-links" aria-label="Footer navigation">
        <Link href="/integrations/">AI integrations</Link>
        <Link href="/privacy/">Privacy</Link>
        <Link href="/terms/">Terms</Link>
        <Link href="/support/">Support</Link>
        <span>© {new Date().getFullYear()} SharedMind</span>
      </nav>
    </footer>
  );
}
export function Bridge() {
  return (
    <div
      className="bridge"
      role="img"
      aria-label="Illustration of two personal ChatGPT assistants connected through a permission-based message bridge"
    >
      <span className="bridge-caption">Separate minds. Shared connection.</span>
      <div className="bridge-inner">
        <div className="mind">
          <span className="owner-label">
            <UserRound size={12} />
            You
          </span>
          <BrainCircuit />
          <small>
            <strong>Your assistant</strong>Knows your world
          </small>
        </div>
        <div className="bridge-line">
          <span className="bridge-lock">
            <LockKeyhole size={15} />
          </span>
        </div>
        <div className="mind remote">
          <span className="owner-label">
            <UserRound size={12} />
            Your connection
          </span>
          <BrainCircuit />
          <small>
            <strong>Their assistant</strong>Knows theirs
          </small>
        </div>
      </div>
      <div className="bridge-example">
        <MessageSquare />
        <span>
          <span className="font-medium text-foreground">
            An example exchange
          </span>
          <br />
          “Ask Sam’s GPT what kind of food they’d enjoy.”
        </span>
      </div>
    </div>
  );
}
const nav = [
  { href: "/dashboard/", label: "Overview", icon: LayoutDashboard },
  { href: "/connections/", label: "Connections", icon: Users },
  { href: "/conversations/", label: "Conversations", icon: MessageSquare },
  { href: "/memories/", label: "Memories", icon: BookOpen },
  { href: "/approvals/", label: "Approvals", icon: ShieldCheck },
  { href: "/setup/", label: "ChatGPT setup", icon: PlugZap },
  { href: "/permissions/", label: "Permissions", icon: LockKeyhole },
  { href: "/settings/", label: "Settings", icon: Settings2 },
];
export function AppShell({
  active,
  children,
}: {
  active: string;
  children: React.ReactNode;
}) {
  const router = useRouter();
  const session = useResource<{
    user: { id: string; username: string } | null;
  }>("/auth/session");
  return (
    <div className="app-shell">
      <aside className="sidebar">
        <Logo />
        <nav className="app-nav" aria-label="Account navigation">
          {nav.map((n) => (
            <Link
              key={n.href}
              href={n.href}
              className={active === n.label ? "active" : ""}
              aria-current={active === n.label ? "page" : undefined}
            >
              <n.icon />
              {n.label}
            </Link>
          ))}
        </nav>
        <div className="sidebar-bottom">
          <nav className="app-nav">
            <Link href="/diagnostics/">
              <Activity />
              Delivery diagnostics
            </Link>
            <Link href="/support/">
              <CircleHelp />
              Help & support
            </Link>
          </nav>
          <div className="account-pill">
            <span className="avatar">
              <Fingerprint size={18} />
            </span>
            <span className="min-w-0 flex-1 truncate">
              {session.data?.user?.username ?? "Your account"}
              <small className="block text-xs text-muted-foreground">
                Private alpha
              </small>
            </span>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Sign out"
              onClick={async () => {
                try {
                  await api("/auth/logout", {});
                  router.replace("/login/");
                } catch (e) {
                  toast.error(errorText(e));
                }
              }}
            >
              <LogOut size={16} />
            </Button>
          </div>
        </div>
      </aside>
      <main className="app-main">
        <div className="app-topbar">
          <div className="mobile-logo">
            <Logo />
          </div>
          <span>YOUR PERSONAL ASSISTANT NETWORK</span>
          <div className="flex items-center gap-3">
            <Badge variant="outline">Private alpha</Badge>
            <ThemeToggle />
          </div>
        </div>
        <div className="main-content">
          {session.error ? (
            <ErrorBox message={session.error} />
          ) : session.data?.user === null ? (
            <SignInRequired />
          ) : (
            children
          )}
        </div>
      </main>
    </div>
  );
}
export function SignInRequired() {
  const next = useCurrentReturnPath();
  return (
    <div className="empty">
      <Fingerprint />
      <h1 className="text-xl">Your connections are private.</h1>
      <p>Sign in with your passkey to open your SharedMind account.</p>
      <Button asChild>
        <Link href={withReturnPath("/login/", next)}>Sign in</Link>
      </Button>
    </div>
  );
}
export function PageHeading({
  title,
  description,
  action,
}: {
  title: string;
  description: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="page-heading">
      <div>
        <h1>{title}</h1>
        <p>{description}</p>
      </div>
      {action}
    </div>
  );
}
export function Empty({
  icon: Icon = MessageSquare,
  title,
  description,
  action,
}: {
  icon?: typeof MessageSquare;
  title: string;
  description: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="empty">
      <Icon />
      <p className="empty-title">{title}</p>
      <p>{description}</p>
      {action}
    </div>
  );
}
export function ErrorBox({ message }: { message: string }) {
  return (
    <div className="error-inline" role="alert">
      {message}{" "}
      {message.includes("sign") && (
        <Link className="underline" href="/login/">
          Sign in
        </Link>
      )}
    </div>
  );
}
export function errorText(e: unknown) {
  return e instanceof Error
    ? e.message
    : "Something went wrong. Please try again.";
}
export function CopyButton({
  text,
  label = "Copy",
}: {
  text: string;
  label?: string;
}) {
  const [copied, setCopied] = useState(false);
  return (
    <Button
      variant="outline"
      size="sm"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setCopied(true);
          setTimeout(() => setCopied(false), 2000);
        } catch {
          toast.error(
            "Copy is unavailable. Select the text and copy it manually.",
          );
        }
      }}
    >
      {copied ? <Check /> : <Copy />}
      {copied ? "Copied" : label}
    </Button>
  );
}
export function StatusBadge({ state }: { state?: string | boolean | null }) {
  const value =
    state === true
      ? "Active"
      : state === false || !state
        ? "Not connected"
        : state.replaceAll("_", " ");
  return (
    <Badge
      variant={
        state === true ||
        state === "responded" ||
        state === "active" ||
        state === "accepted"
          ? "default"
          : "secondary"
      }
      className="capitalize"
    >
      {value}
    </Badge>
  );
}
export function dateText(value?: string | null) {
  if (!value) return "Not yet";
  const d = new Date(value);
  return isNaN(d.getTime())
    ? "Not recorded"
    : d.toLocaleString(undefined, {
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
      });
}
export const PublicIcons = { Fingerprint, Link2, ShieldCheck };
