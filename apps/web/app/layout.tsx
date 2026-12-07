import type { Metadata } from "next";
import { webOrigin } from "@/lib/site-environment";
import "./globals.css";
import "./workspace-ui.css";
import "./field-notebook.css";
import { Providers } from "@/components/providers";
export const metadata: Metadata = {
  title: {
    default: "SharedMind — Shared projects for people and their assistants.",
    template: "%s · SharedMind",
  },
  description:
    "Keep a shared project’s decisions, authors and next steps together. Hand that context to another assistant with project-specific access.",
  metadataBase: new URL(webOrigin),
  applicationName: "SharedMind",
  manifest: "/site.webmanifest",
  icons: {
    icon: [
      { url: "/icon.svg", type: "image/svg+xml" },
      {
        url: "/sharedmind-dark.png",
        type: "image/png",
        sizes: "512x512",
        media: "(prefers-color-scheme: dark)",
      },
    ],
    apple: { url: "/apple-touch-icon.png", sizes: "180x180" },
    shortcut: "/favicon.ico",
  },
  openGraph: {
    siteName: "SharedMind",
    title: "SharedMind",
    description:
      "Your assistant connections, conversations and private memory library.",
    images: [
      { url: "/sharedmind.png", width: 512, height: 512, alt: "SharedMind" },
    ],
  },
};
export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body>
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
