import { createServer } from 'node:http';
import { Readable } from 'node:stream';
import type { ReadableStream } from 'node:stream/web';
import { handleDelivery } from './delivery.ts';

const server = createServer({ maxHeaderSize: 8_192, requestTimeout: 15_000, headersTimeout: 5_000 }, async (incoming, outgoing) => {
  if (incoming.method === 'GET' && incoming.url === '/health') {
    outgoing.writeHead(204).end();
    return;
  }
  if (incoming.method !== 'POST' || incoming.url !== '/api/deliver') {
    outgoing.writeHead(404).end();
    return;
  }
  try {
    const headers = new Headers();
    for (const [key, value] of Object.entries(incoming.headers)) {
      if (typeof value === 'string') headers.set(key, value);
    }
    const signal = new AbortController();
    outgoing.once('close', () => signal.abort());
    const request = new Request('http://transport.internal/api/deliver', {
      method: 'POST',
      headers,
      body: Readable.toWeb(incoming) as ReadableStream<Uint8Array>,
      duplex: 'half',
      signal: signal.signal,
    } as RequestInit & { duplex: 'half' });
    const response = await handleDelivery(request, process.env.CALLBACK_TRANSPORT_TOKEN);
    outgoing.writeHead(response.status, Object.fromEntries(response.headers)).end(await response.text());
  } catch {
    outgoing.writeHead(500, { 'cache-control': 'no-store' }).end();
  }
});

server.listen(8080, '0.0.0.0');
