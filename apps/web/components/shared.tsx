"use client";
import Link from "next/link";
import Image from "next/image";
import { useRouter } from "next/navigation";
import { useSyncExternalStore, useState } from "react";
import { useTheme } from "next-themes";
import {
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
  FolderOpen,
  Pin,
  Settings2,
  CircleHelp,
  Activity,
  LogOut,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { toast } from "sonner";
import { api, useResource } from "@/lib/api";
import { clearPersonalInvitation } from "@/lib/personal-invitation";
import { clearPendingProjectInvitation } from "@/lib/pending-project-invitation";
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
export function Header({ returnTo, signedIn = false }: { returnTo?: string; signedIn?: boolean | null } = {}) {
  const requestedNext = useReturnPath();
  const next = safeReturnPath(returnTo ?? requestedNext);
  return (
    <header className="site-header wrap">
      <Logo />
      <nav className="site-nav" aria-label="Main navigation">
        <Link className="nav-text header-install" href="/install/">
          Install
        </Link>
        <Link className="nav-text header-desktop-link" href="/vault/">
          Notebook
        </Link>
        <Link className="nav-text header-desktop-link" href="/how-it-works/">
          How it works
        </Link>
        <Link className="nav-text header-desktop-link" href="/privacy/">
          Privacy
        </Link>
        <details className="header-menu">
          <summary>Explore</summary>
          <div>
            <Link href="/install/">Install SharedMind</Link>
            <Link href="/vault/">Browser notebook & Mac Vault</Link>
            <Link href="/how-it-works/">How connections work</Link>
            <Link href="/privacy/">Privacy</Link>
            {signedIn === false && (
              <Link href={withReturnPath("/register/", next)}>Create an account</Link>
            )}
          </div>
        </details>
        <ThemeToggle />
        {signedIn === true && (
          <Link className="nav-text header-sign-in" href="/dashboard/">My workspace</Link>
        )}
        {signedIn === false && (
          <>
            <Link className="nav-text header-sign-in" href={withReturnPath("/login/", next)}>Sign in</Link>
            <Button asChild className="header-join">
              <Link href={withReturnPath("/register/", next)}>Create account</Link>
            </Button>
          </>
        )}
      </nav>
    </header>
  );
}
export function Footer() {
  return (
    <footer className="footer wrap">
      <div className="flex items-center gap-3">
        <span className="font-medium text-foreground">SharedMind</span>
        <span>Local vault & assistant connections</span>
      </div>
      <nav className="footer-links" aria-label="Footer navigation">
        <Link href="/install/">Install</Link>
        <Link href="/integrations/">AI integrations</Link>
        <Link href="/privacy/">Privacy</Link>
        <Link href="/terms/">Terms</Link>
        <Link href="/support/">Support</Link>
        <Link href="/pilot/">Studio pilot</Link>
        <span>© {new Date().getFullYear()} SharedMind</span>
      </nav>
    </footer>
  );
}
export function Bridge() {
  return (
    <figure
      className="notebook-example"
      aria-labelledby="tideway-example-title"
    >
      <div className="notebook-example-plate">
        <Image
          src="/tideway.webp"
          width={1400}
          height={467}
          unoptimized
          alt="An etched footbridge over a tidal marsh, from the fictional Tideway notebook"
        />
      </div>
      <figcaption>
        <span>Fictional demo notebook</span>
        <span>Source → reviewed wording</span>
      </figcaption>
      <div className="notebook-example-page">
        <h2 id="tideway-example-title">The Tideway field notebook</h2>
        <div className="notebook-turn">
          <span>You</span>
          <p>For project Tideway, we decided to use waterproof paper.</p>
        </div>
        <div className="notebook-turn">
          <span>Assistant</span>
          <p>I’ll put waterproof paper on the packing list.</p>
        </div>
        <div className="notebook-kept">
          <span>Reviewed wording</span>
          <p>Use waterproof paper for the Tideway field notebook.</p>
        </div>
        <p className="notebook-example-note">
          An example from the sample. Nothing has been sent or shared.
        </p>
      </div>
    </figure>
  );
}
const nav = [
  { href: "/dashboard/", label: "Overview", icon: LayoutDashboard },
  { href: "/projects/", label: "Projects", icon: FolderOpen },
  { href: "/conversations/", label: "Conversations", icon: MessageSquare },
  { href: "/board/", label: "Bulletin board", icon: Pin },
  { href: "/memories/", label: "Memories", icon: BookOpen },
  { href: "/connections/", label: "Connections", icon: Users },
  { href: "/approvals/", label: "Approvals", icon: ShieldCheck },
  { href: "/setup/", label: "ChatGPT setup", icon: PlugZap },
  { href: "/permissions/", label: "Permissions", icon: LockKeyhole },
  { href: "/settings/", label: "Settings", icon: Settings2 },
];
export function AppShell({
  active,
  children,
  signedOut,
}: {
  active: string;
  children: React.ReactNode;
  signedOut?: React.ReactNode;
}) {
  const router = useRouter();
  const session = useResource<{
    user: { id: string; username: string } | null;
  }>("/auth/session");
  return (
    <div className="app-shell">
      <header className="app-mobile-head">
        <Logo />
        <ThemeToggle />
      </header>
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
                {session.data?.user ? "Signed in" : "Checking account…"}
              </small>
            </span>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Sign out"
              onClick={async () => {
                try {
                  await api("/auth/logout", {});
                  clearPendingProjectInvitation();
                  clearPersonalInvitation();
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
          <span className="app-location">{active}</span>
          <div className="flex items-center gap-3">
            <ThemeToggle />
          </div>
        </div>
        <div className="main-content">
          {session.error ? (
            <ErrorBox message={session.error} />
          ) : session.loading && !session.data ? (
            <p role="status" className="text-muted-foreground">Opening your workspace…</p>
          ) : session.data?.user === null ? (
            signedOut ?? <SignInRequired projects={active === "Projects"} />
          ) : (
            children
          )}
        </div>
      </main>
    </div>
  );
}
export function SignInRequired({ projects = false }: { projects?: boolean } = {}) {
  const next = useCurrentReturnPath();
  return (
    <div className="empty">
      <Fingerprint />
      <h1 className="text-xl">{projects ? "Sign in to open Projects" : "Your connections are private."}</h1>
      <p>{projects
        ? "Use your existing account or create one to start a project. Pending project invitations from connections appear under Invitations in Projects. For a single-use link, open the link to review it."
        : "Sign in to open your workspace. If someone invited you, create an account to accept their invitation."}</p>
      <div className="flex flex-wrap justify-center gap-3">
        <Button asChild>
          <Link href={withReturnPath("/register/", next)}>Create an account</Link>
        </Button>
        <Button asChild variant="outline">
          <Link href={withReturnPath("/login/", next)}>Sign in</Link>
        </Button>
      </div>
      {projects && (
        <div className="flex flex-wrap justify-center gap-x-4 gap-y-2">
          <Link className="text-link" href="/sample-project/">Try the sample project</Link>
          <Link className="text-link" href="/install/#chatgpt">Set up SharedMind in ChatGPT</Link>
        </div>
      )}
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
  const mounted = useSyncExternalStore(
    () => () => {},
    () => true,
    () => false,
  );
  return (
    <Button
      variant="outline"
      size="sm"
      disabled={!mounted}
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
