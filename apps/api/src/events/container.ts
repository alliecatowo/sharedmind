import { Container } from '@cloudflare/containers';
import type { Env } from '../env';

export class WebhookTransportContainer extends Container<Env> {
  defaultPort = 8080;
  enableInternet = true;
  sleepAfter = '10m';
  pingEndpoint = 'transport.internal/health';
  envVars = { CALLBACK_TRANSPORT_TOKEN: this.env.CALLBACK_TRANSPORT_TOKEN ?? '' };
}
