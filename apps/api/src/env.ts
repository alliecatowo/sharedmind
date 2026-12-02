import type { OAuthHelpers } from '@cloudflare/workers-oauth-provider';

export interface Env {
  DB: D1Database;
  QUEUE: Queue<{outboxId:string}>;
  OAUTH_KV: KVNamespace;
  OAUTH_PROVIDER: OAuthHelpers;
  ASSETS: Fetcher;
  CALLBACK_TRANSPORT?: DurableObjectNamespace;
  ORIGIN: string;
  ENVIRONMENT: 'development' | 'staging' | 'production';
  CONTENT_KEY: string;
  AUTH_LIMITER?: RateLimit;
  TURNSTILE_SITE_KEY?: string;
  TURNSTILE_SECRET?: string;
  OPENAI_DOMAIN_CHALLENGE?: string;
}
