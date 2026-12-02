import type { Metadata } from "next";
import "./globals.css";
import "./workspace-ui.css";
import { Providers } from "@/components/providers";
export const metadata: Metadata = {
  title: {
    default: "SharedMind — My GPT talks to your GPT.",
    template: "%s · SharedMind",
  },
  description:
    "Connect your assistants, exchange messages and choose which memories to share with each person.",
  metadataBase: new URL("https://sharedmind.alliecatowo.workers.dev"),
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
