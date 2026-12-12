import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout } from 'node:timers/promises';
import { fixture } from './support/agent.js';

test('AGENT-HEARTBEAT answered pings keep one connection alive', async () => {
  const f = await fixture({ timing: { heartbeat: 60, reconnect: 20 } });
  try {
    const peer = await f.ready(0, { heartbeat: true });
    for (let index = 0; index < 5; index++) { await f.next(peer, 'ping'); f.send(peer, { type: 'pong' }); }
    assert.equal(peer.socket.readyState, 1);
  } finally { await f.cleanup(); }
});

test('AGENT-DEADLINK a silent connection is abandoned and sharing resumes on a new one', async () => {
  const f = await fixture({ timing: { heartbeat: 60, reconnect: 20 } });
  try {
    const first = await f.ready(0, { heartbeat: true });
    first.socket.pause(); // Looks open but delivers nothing, like a changed network or a sleeping PC.
    const second = await f.ready(1);
    await f.next(second, 'frame');
    assert.equal(second.auth.instance, first.auth.instance);
    assert.equal(f.inputs.length, 0);
    assert.equal(f.closes, 0);
  } finally { await f.cleanup(); }
  assert.equal(f.closes, 1);
});

test('AGENT-DEADLINK input arriving late on an abandoned connection is never delivered', async () => {
  const f = await fixture({ timing: { heartbeat: 60, reconnect: 20 } });
  try {
    const first = await f.ready(0, { heartbeat: true });
    const raw = (first.socket as any)._socket;
    raw.cork(); // Holds relay output in transit until after the agent gives up.
    f.send(first, { type: 'key', sourceId: 'selected', requestId: 'late', key: 'Enter' });
    const second = await f.ready(1);
    raw.uncork();
    await setTimeout(100);
    assert.equal(f.inputs.length, 0);
    await f.next(second, 'frame');
  } finally { await f.cleanup(); }
});

test('AGENT-HEARTBEAT pings are not sent to relays that do not advertise support', async () => {
  const f = await fixture({ timing: { heartbeat: 30 } });
  try {
    const peer = await f.ready();
    await setTimeout(200);
    assert.equal(peer.messages.some((message: any) => message.type === 'ping'), false);
    assert.equal(peer.socket.readyState, 1);
  } finally { await f.cleanup(); }
});

test('AGENT-HANDSHAKE a relay that never becomes ready is retried', async () => {
  const f = await fixture({ timing: { handshake: 80, reconnect: 20 } });
  try {
    await f.next(await f.peer(), 'auth');
    const second = await f.ready(1);
    await f.next(second, 'frame');
  } finally { await f.cleanup(); }
});

test('AGENT-STOP Ctrl+C finishes promptly even when the link is dead', async () => {
  const f = await fixture({ timing: { closing: 50 } });
  try {
    const peer = await f.ready();
    peer.socket.pause();
    const started = Date.now();
    process.emit('SIGINT');
    await f.done;
    assert.ok(Date.now() - started < 1500);
    assert.equal(f.closes, 1);
  } finally { await f.cleanup(); }
});

for (const code of [1011, 1012, 1013]) {
  test(`AGENT-RETRY temporary relay closure ${code} reconnects`, async () => {
    const f = await fixture({ timing: { reconnect: 20 } });
    try {
      (await f.ready()).socket.close(code);
      await f.next(await f.ready(1), 'frame');
    } finally { await f.cleanup(); }
  });
}
