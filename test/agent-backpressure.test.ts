import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fixture } from './support/agent.js';

test('AGENT-BACKPRESSURE the final terminal screen is delivered after a slow link recovers', { timeout: 10_000 }, async t => {
  const f = await fixture();
  let congested = false;
  const native = Object.getOwnPropertyDescriptor(WebSocket.prototype, 'bufferedAmount')!;
  Object.defineProperty(WebSocket.prototype, 'bufferedAmount', { configurable: true, get() { return congested ? 300_000 : native.get!.call(this); } });
  t.after(() => Object.defineProperty(WebSocket.prototype, 'bufferedAmount', native));
  const screens = ['working', 'finished: answer needed'];
  let captures = 0;
  f.source.capture = async () => { captures++; const text = screens.shift(); return text === undefined ? undefined : { type: 'screen', sourceId: 'selected', text }; };
  try {
    const peer = await f.ready();
    assert.equal((await f.next(peer, 'screen')).text, 'working');
    congested = true;
    while (captures < 3) await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(peer.messages.some((message: any) => message.type === 'screen'), false);
    congested = false;
    assert.equal((await f.next(peer, 'screen')).text, 'finished: answer needed');
    const before = captures;
    while (captures < before + 2) await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(peer.messages.some((message: any) => message.type === 'screen'), false, 'An unchanged screen is sent once');
  } finally { await f.cleanup(); }
});
