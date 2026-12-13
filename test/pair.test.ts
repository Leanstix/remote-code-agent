import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { createServer, type ServerResponse } from 'node:http';
import { once } from 'node:events';
import { access, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pair, workstationName } from '../src/pair.js';
import { loadConfig } from '../src/config.js';

type Reply = { status?: number; body?: unknown; raw?: string; drop?: boolean };
const approved = { body: { status: 'approved', device: { id: 'device-1', name: 'Office' } } };
const pending = { body: { status: 'pending' } };

async function fixture(t: TestContext, statuses: Reply[], created: Reply = { status: 201, body: { pairingToken: 'pairing-secret', code: 'ABCDEF1234', expiresAt: 0 } }) {
  const requests: { url: string; body: any }[] = [];
  const output: string[] = [];
  for (const method of ['log', 'error'] as const) t.mock.method(console, method, (line: string) => { output.push(line); });
  const reply = (response: ServerResponse, value: Reply) => {
    if (value.drop) return response.destroy();
    response.writeHead(value.status ?? 200, { 'content-type': value.raw ? 'text/html' : 'application/json' });
    response.end(value.raw ?? JSON.stringify(value.body));
  };
  const server = createServer(async (request, response) => {
    let raw = ''; for await (const chunk of request) raw += chunk;
    requests.push({ url: request.url!, body: JSON.parse(raw) });
    reply(response, request.url === '/v1/pairings' ? created : statuses.length > 1 ? statuses.shift()! : statuses[0]);
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const directory = await mkdtemp(join(tmpdir(), 'remote-code-pair-'));
  const previous = process.env.REMOTE_CODE_CONFIG;
  process.env.REMOTE_CODE_CONFIG = join(directory, 'device.json');
  t.after(async () => {
    if (previous === undefined) delete process.env.REMOTE_CODE_CONFIG; else process.env.REMOTE_CODE_CONFIG = previous;
    server.closeAllConnections(); server.close();
    await rm(directory, { recursive: true, force: true });
  });
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  return { origin, requests, output, run: (name?: string) => pair(origin, name, 1), saved: () => access(process.env.REMOTE_CODE_CONFIG!).then(() => true, () => false) };
}

test('PAIR-SUCCESS waits for approval and saves the device credential', async t => {
  const f = await fixture(t, [pending, pending, approved]);
  await f.run();
  assert.deepEqual(await loadConfig(), { server: f.origin, token: 'pairing-secret', device: { id: 'device-1', name: 'Office' } });
  assert.equal(f.requests[0].body.name, workstationName());
  assert.equal(f.requests.filter(request => request.url.endsWith('/status')).length, 3);
  assert.ok(f.output.some(line => line.includes('ABCDEF1234')));
  assert.equal(f.output.some(line => line.includes('pairing-secret')), false, 'The credential must not be printed');
});

for (const [label, reply] of [
  ['a dropped connection', { drop: true }], ['rate limiting', { status: 429, body: { message: 'Slow down' } }],
  ['a server error', { status: 500, body: { message: 'Try again' } }],
  ['a proxy error page', { status: 502, raw: '<html>Bad gateway</html>' }],
  ['a captive portal page', { status: 200, raw: '<html>Sign in to Wi-Fi</html>' }],
] as [string, Reply][]) {
  test(`PAIR-RECOVERY keeps the same code through ${label}`, async t => {
    const f = await fixture(t, [pending, reply, reply, approved]);
    await f.run();
    assert.equal((await loadConfig()).token, 'pairing-secret');
    assert.equal(f.requests.filter(request => request.url === '/v1/pairings').length, 1);
    assert.equal(f.output.filter(line => line.includes('Still waiting')).length, 1, 'One outage is reported once');
  });
}

test('PAIR-EXPIRED a rejected code stops without saving credentials', async t => {
  const f = await fixture(t, [pending, { status: 410, body: { message: 'Pairing expired' } }]);
  await assert.rejects(f.run(), /Pairing expired/);
  assert.equal(await f.saved(), false);
});

test('PAIR-DEADLINE stops after ten minutes by the local clock', async t => {
  const f = await fixture(t, [pending]);
  let now = 0;
  t.mock.method(performance, 'now', () => (now += 4 * 60 * 1000));
  await assert.rejects(f.run(), /Pairing expired\. Run the command again/);
  assert.equal(await f.saved(), false);
});

test('PAIR-START an unreachable or non-API server fails with a readable message', async t => {
  const f = await fixture(t, [pending], { status: 404, raw: '<html>Not found</html>' });
  await assert.rejects(f.run(), /unexpected response \(404\)/);
  await assert.rejects(pair('http://127.0.0.1:1', undefined, 1), /Could not reach http:\/\/127\.0\.0\.1:1/);
});

test('PAIR-ORIGIN insecure servers are refused before any request', async () => {
  await assert.rejects(pair('http://relay.example', undefined, 1), /Use HTTPS/);
});

for (const [value, expected] of [['office', 'office'], ['x'.repeat(200), 'x'.repeat(80)], ['  ', 'Workstation'], ['', 'Workstation']]) {
  test(`PAIR-NAME converts hostname ${JSON.stringify(value).slice(0, 12)} into an accepted name`, () => { assert.equal(workstationName(value), expected); });
}

test('PAIR-NAME uses the name chosen for this computer', async t => {
  const f = await fixture(t, [approved]);
  await f.run('  Office desk ');
  assert.equal(f.requests[0].body.name, 'Office desk');
});
