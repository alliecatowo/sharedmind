import { strict as assert } from 'node:assert';
import test from 'node:test';
import { deliverPinned, handleDelivery, isPublicAddress, parseDestination, type DeliveryInput } from './delivery.ts';

const token = 'a9b8'.repeat(16);
const input: DeliveryInput = {
  url: 'https://receiver.example.org/callback?key=opaque',
  webhookId: 'evt_test',
  subscriptionId: 'sub_test',
  signature: 'v1,' + 'A'.repeat(43) + '=',
  timestamp: String(Math.floor(Date.now() / 1000)),
  verification: false,
  body: JSON.stringify({
    eventId: 'evt_test', name: 'message.received', timestamp: new Date().toISOString(),
    data: { conversation_id: 'c_1', message_id: 'm_1' }, cursor: null,
  }),
};

function request(payload: unknown, authorization?: string): Request {
  return new Request('https://transport.example.org/api/deliver', {
    method: 'POST',
    headers: authorization ? { authorization } : {},
    body: JSON.stringify(payload),
  });
}

test('requires public-standard HTTPS hostnames and rejects ambiguous callback URL components', () => {
  for (const url of ['http://receiver.example.org/', 'https://127.0.0.1/', 'https://2130706433/',
    'https://[::1]/', 'https://receiver.local/', 'https://receiver.example.org:8443/',
    'https://user:pass@receiver.example.org/', 'https://@receiver.example.org/',
    'https://receiver.example.org/#fragment', 'https:///receiver.example.org/']) {
    assert.throws(() => parseDestination(url), url);
  }
  assert.equal(parseDestination('https://receiver.example.org.:443/callback?foo=opaque').href,
    'https://receiver.example.org/callback?foo=opaque');
});

test('rejects private, non-routable, mapped IPv6, and protocol-assigned DNS answers', () => {
  for (const address of ['0.0.0.0', '10.0.0.1', '100.64.0.1', '127.1.0.1', '169.254.169.254',
    '172.16.0.1', '192.0.2.1', '192.168.0.1', '198.18.0.1', '224.0.0.1', '240.0.0.1',
    '::', '::1', '::ffff:8.8.8.8', 'fc00::1', 'fe80::1', '2001:db8::1',
    '2002:c000:0201::1', '64:ff9b::a00:1', '3fff::1', '2606:4700::1%en0']) {
    assert.equal(isPublicAddress(address), false, address);
  }
  assert.equal(isPublicAddress('8.8.8.8'), true);
  assert.equal(isPublicAddress('2606:4700::1111'), true);
});

test('validates every address before dialing and calls the dialer with the exact address and original hostname', async () => {
  let resolves = 0;
  let dials = 0;
  const resolved = async (hostname: string) => {
    resolves += 1;
    assert.equal(hostname, 'receiver.example.org');
    return resolves === 1 ? ['8.8.8.8'] : ['8.8.8.8', '192.168.0.1'];
  };
  const dial = async (address: string, url: URL) => {
    dials += 1;
    assert.equal(address, '8.8.8.8');
    assert.equal(url.hostname, 'receiver.example.org');
    assert.equal(url.search, '?key=opaque');
    return { status: 302 };
  };
  assert.deepEqual(await deliverPinned(input, resolved, dial), { status: 302 });
  assert.deepEqual(await deliverPinned(input, resolved, dial), { reason: 'blocked_destination' });
  assert.equal(resolves, 2);
  assert.equal(dials, 1);
});

test('returns a TLS error without trying an unchecked fallback or disabling verification', async () => {
  let dials = 0;
  const result = await deliverPinned(input, async () => ['8.8.8.8', '8.8.4.4'], async () => {
    dials += 1;
    throw Object.assign(new Error('certificate mismatch'), { code: 'ERR_TLS_CERT_ALTNAME_INVALID' });
  });
  assert.equal(dials, 1);
  assert.deepEqual(result, { reason: 'tls_error' });
});

test('rejects unauthorized, malformed, or stale gateway calls before opening a connection', async () => {
  let count = 0;
  const deliver = async () => { count += 1; return { status: 202 }; };
  const stale = { ...input, timestamp: String(Number(input.timestamp) - 120) };
  const malformed = { ...input, body: JSON.stringify({ document: 'private text' }) };
  assert.equal((await handleDelivery(request(input), token, deliver)).status, 401);
  assert.equal((await handleDelivery(request(input, 'Bearer wrong'), token, deliver)).status, 401);
  assert.equal((await handleDelivery(request(stale, `Bearer ${token}`), token, deliver)).status, 400);
  assert.equal((await handleDelivery(request(malformed, `Bearer ${token}`), token, deliver)).status, 400);
  assert.equal(count, 0);
  const good = await handleDelivery(request(input, `Bearer ${token}`), token, deliver);
  assert.deepEqual(await good.json(), { status: 202 });
  assert.equal(good.headers.get('cache-control'), 'no-store');
  assert.equal(count, 1);
});

test('forwards only an opaque project ID and positive revision for a project change', async () => {
  const projectId = '349dca55-c4b2-4041-9335-a7cf38125fa2';
  const notice = { ...JSON.parse(input.body), name: 'project.changed' };
  const send = (name: string, data: object) => handleDelivery(request({
    ...input, body: JSON.stringify({ ...notice, name, data }),
  }, `Bearer ${token}`), token, async () => ({ status: 204 }));
  const data = { project_id: projectId, revision: 1 };
  assert.deepEqual(await (await send(notice.name, data)).json(), { status: 204 });
  for (const invalid of [{ ...data, text: 'private' }, { ...data, project_id: 'wrong' }, { ...data, revision: 0 },
    { ...data, revision: 1.5 }, { ...data, revision: '1' }, { conversation_id: 'c1', message_id: 'm1' }]) {
    assert.equal((await send(notice.name, invalid)).status, 400);
  }
  assert.equal((await send('message.received', data)).status, 400);
  assert.equal((await send('unknown.event', data)).status, 400);
});
