import type { NextConfig } from "next";
import { PHASE_DEVELOPMENT_SERVER } from "next/constants";
import worker from "../api/wrangler.json";

export default function config(phase: string): NextConfig {
  const target = process.env.SHAREDMIND_WEB_TARGET ?? (phase === PHASE_DEVELOPMENT_SERVER ? "development" : "staging");
  if (target !== "development" && target !== "staging" && target !== "production") {
    throw new Error("SHAREDMIND_WEB_TARGET must be development, staging or production.");
  }
  const { ORIGIN, ENVIRONMENT } = target === "development" ? worker.vars : worker.env[target].vars;
  if (ENVIRONMENT !== target || new URL(ORIGIN).origin !== ORIGIN ||
      (target !== "development" && !ORIGIN.startsWith("https://"))) {
    throw new Error("The selected web target needs a matching canonical Worker origin.");
  }
  return {
    output: "export",
    trailingSlash: true,
    images: { unoptimized: true },
    reactStrictMode: true,
    env: { NEXT_PUBLIC_SHAREDMIND_ENVIRONMENT: target, NEXT_PUBLIC_SHAREDMIND_ORIGIN: ORIGIN },
  };
}
