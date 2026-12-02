import type { OAuthHelpers } from '@cloudflare/workers-oauth-provider';

export interface Env {
  DB: D1Database;
  QUEUE: Queue<{eventId:string}>;
  OAUTH_KV: KVNamespace;
  OAUTH_PROVIDER: OAuthHelpers;
  ASSETS: Fetcher;
  CALLBACK_TRANSPORT?: DurableObjectNamespace;
  CALLBACK_TRANSPORT_TOKEN?: string;
  CALLBACK_TRANSPORT_URL?: string;
  ORIGIN: string;
  ENVIRONMENT: 'development' | 'staging' | 'production';
  REVIEW_CREDENTIAL_A?: string;
  REVIEW_CREDENTIAL_B?: string;
  CONTENT_KEY: string;
  AUTH_LIMITER?: RateLimit;
  TURNSTILE_SITE_KEY?: string;
  TURNSTILE_SECRET?: string;
  OPENAI_DOMAIN_CHALLENGE?: string;
}
