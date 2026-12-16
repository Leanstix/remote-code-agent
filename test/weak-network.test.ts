import assert from 'node:assert/strict';
import os from 'node:os';
import { syncBuiltinESMExports } from 'node:module';
import { test } from 'node:test';
import { setTimeout } from 'node:timers/promises';
import { gunzipSync } from 'node:zlib';
import { apply, mark } from '../src/changes.js';
import { fixture } from './support/agent.js';

const modern = { heartbeat: true, features: ['compressed', 'changes'] };
const talk = (from: number) => Array.from({ length: 50 }, (_, at) => `Message ${from + at}: ${'words that repeat '.repeat(5)}`).join('\n');
// The relay as it looks from outside: raw messages, and pongs only when the test gives them.
async function chat(timing = {}) {
  const f = await fixture({ timing: { reconnect: 20, heartbeat: 60_000, ...timing } }); let text = talk(0), sent = '';
  Object.assign(f.source.info, { kind: 'terminal' });
  f.source.capture = async () => { if (text === sent) return; sent = text; return { type: 'screen', sourceId: 'selected', text }; };
  return { ...f, show: (next: string) => { text = next; sent = ''; } };
}
const read = (raw: any, binary: boolean) => JSON.parse(String(binary ? gunzipSync(raw) : raw));

test('WEAK screens are compressed, then only changes follow, each after the last has arrived', async () => {
  const f = await chat();
  try {
    const peer = await f.peer(), got: any[] = [], sizes: number[] = [];
    peer.socket.removeAllListeners('message'); peer.socket.on('message', (raw: any, binary: boolean) => { got.push(read(raw, binary)); sizes.push(raw.length); });
    const wait = async (type: string) => { for (let i = 0; i < 400; i++) { const at = got.findIndex(m => m.type === type); if (at >= 0) return { message: got.splice(at, 1)[0], size: sizes.splice(at, 1)[0] }; await setTimeout(10); } throw new Error('Missing ' + type); };
    f.send(peer, { type: 'ready', ...modern });
    let raw = ''; const follow = (message: any) => { raw = message.type === 'screen' ? JSON.stringify(message) : apply(raw, message.steps); return JSON.parse(raw).text; };
    const first = await wait('screen'); assert.ok(first.size < 1000); assert.ok(talk(0).endsWith(follow(first.message)), 'the newest comes first'); await wait('ping');
    f.send(peer, { type: 'pong' }); assert.equal(follow((await wait('screen.changes')).message), talk(0), 'and then the rest'); await wait('ping');
    f.show(talk(1)); await setTimeout(1300); f.show(talk(2)); await setTimeout(1300); assert.equal(got.some(m => m.type.startsWith('screen')), false, 'nothing queues behind what has not arrived');
    f.send(peer, { type: 'pong' }); const next = await wait('screen.changes'); assert.ok(next.size < 600, String(next.size));
    assert.equal(follow(next.message), talk(2), 'and then it is the newest');
    // It broke before the relay had the last one. It says what it has, and the next change is made from that.
    const held = raw; f.show(talk(3)); f.send(peer, { type: 'pong' }); await wait('ping'); await wait('screen.changes'); peer.socket.terminate();
    const again = await f.peer(1); await f.next(again, 'auth'); again.messages.length = 0; again.socket.removeAllListeners('message'); got.length = sizes.length = 0; again.socket.on('message', (data: any, binary: boolean) => { got.push(read(data, binary)); sizes.push(data.length); });
    f.send(again, { type: 'ready', ...modern, holds: { selected: mark(held) } }); const resumed = await wait('screen.changes'); assert.ok(resumed.size < 600, String(resumed.size)); assert.equal(follow(resumed.message), talk(3));
  } finally { await f.cleanup(); }
});

test('WEAK older relays get whole screens as before', async () => {
  const f = await chat();
  try {
    const peer = await f.ready(); assert.equal((await f.next(peer, 'screen')).text, talk(0)); f.show(talk(1)); assert.equal((await f.next(peer, 'screen')).text, talk(1));
    assert.equal(peer.messages.some((m: any) => m.type === 'ping' || m.type === 'screen.changes'), false);
  } finally { await f.cleanup(); }
});

test('WEAK silence shorter than three heartbeats is waited out, and one answer makes up for it', async () => {
  const f = await fixture({ timing: { heartbeat: 150, reconnect: 20 } });
  try {
    const peer = await f.ready(0, { heartbeat: true });
    for (let i = 0; i < 3; i++) { await setTimeout(380); f.send(peer, { type: 'pong' }); }
    assert.equal(peer.socket.readyState, 1); const started = Date.now(); await f.ready(1); assert.ok(Date.now() - started >= 400);
    assert.equal((await peer.closed)[0], 4000, 'the relay is told that it was not meant to stop');
  } finally { await f.cleanup(); }
});

test('WEAK what a request came to is told again after a lost connection, also when it ended meanwhile', async () => {
  let finish = () => {}; const f = await fixture({ timing: { reconnect: 20 } });
  f.source.input = async message => { if (message.type === 'input' && message.text === 'slow') await new Promise<void>(resolve => { finish = resolve; }); };
  try {
    const first = await f.ready(); f.send(first, { type: 'key', sourceId: 'selected', requestId: 'quick', key: 'Enter' }); await f.next(first, 'result');
    f.send(first, { type: 'input', sourceId: 'selected', requestId: 'slow', text: 'slow', enter: true }); await setTimeout(50); first.socket.terminate();
    const second = await f.ready(1); assert.equal((await f.next(second, 'result')).requestId, 'quick'); finish(); assert.deepEqual(await f.next(second, 'result'), { type: 'result', requestId: 'slow', ok: true });
  } finally { await f.cleanup(); }
});

test('WEAK a changed network is noticed at once', async t => {
  const real = os.networkInterfaces; let address = '192.168.1.5';
  os.networkInterfaces = () => ({ wifi: [{ address, family: 'IPv4', internal: false } as any] }); syncBuiltinESMExports();
  t.after(() => { os.networkInterfaces = real; syncBuiltinESMExports(); });
  const f = await fixture({ timing: { reconnect: 20 } });
  try {
    await f.ready(0, { heartbeat: true }); await setTimeout(2300); address = '10.0.0.7'; const started = Date.now();
    await f.ready(1); assert.ok(Date.now() - started < 3500);
  } finally { await f.cleanup(); }
});
