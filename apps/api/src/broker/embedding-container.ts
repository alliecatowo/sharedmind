import { Container } from '@cloudflare/containers';
import type { Env } from '../env';

export class SearchEmbeddingContainer extends Container<Env> {
  defaultPort = 8080;
  enableInternet = false;
  sleepAfter = '2m';
  pingEndpoint = 'embedding.internal/health';
}
