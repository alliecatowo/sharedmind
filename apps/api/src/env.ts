import type { OAuthHelpers } from "@cloudflare/workers-oauth-provider";

export interface Env {
  DB: D1Database;
  QUEUE: Queue<{ eventId: string }>;
  OAUTH_KV: KVNamespace;
  OAUTH_PROVIDER: OAuthHelpers;
  ASSETS: Fetcher;
  CF_VERSION_METADATA?: { id: string };
  CALLBACK_TRANSPORT?: DurableObjectNamespace;
  CALLBACK_TRANSPORT_TOKEN?: string;
  ORIGIN: string;
  ENVIRONMENT: "development" | "staging" | "production";
  PROBE_CREDENTIAL_A?: string;
  PROBE_CREDENTIAL_B?: string;
  REVIEW_CREDENTIAL_A?: string;
  REVIEW_CREDENTIAL_B?: string;
  DIRECTORY_REVIEW_ENABLED?: string;
  DIRECTORY_REVIEW_PASSWORD_A?: string;
  DIRECTORY_REVIEW_PASSWORD_B?: string;
  CONTENT_KEY: string;
  AUTH_LIMITER?: RateLimit;
  SEARCH_LIMITER?: RateLimit;
  SEARCH_QUERY_LIMITER?: RateLimit;
  SEARCH_EMBEDDINGS?: DurableObjectNamespace;
  TURNSTILE_SITE_KEY?: string;
  TURNSTILE_SECRET?: string;
  OPENAI_DOMAIN_CHALLENGE?: string;
  GITHUB_SIGNIN_CLIENT_ID?: string;
  GITHUB_SIGNIN_CLIENT_SECRET?: string;
  OPENAI_SIWC_ENABLED?: string;
  OPENAI_SIWC_CLIENT_ID?: string;
  OPENAI_SIWC_TOKEN_AUTH?: string;
  OPENAI_SIWC_CLIENT_SECRET?: string;
  OPENAI_SIWC_IDENTITY_SCOPES?: string;
}
