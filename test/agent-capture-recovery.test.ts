import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fixture } from './support/agent.js';
import { TemporaryCaptureError } from '../src/source.js';

// Runs the one-second capture loop quickly; other intervals are unchanged.
function fastCapture(t: { mock: { method: Function } }) {
  const native = globalThis.setInterval;
  t.mock.method(globalThis, 'setInterval', (callback: () => void, delay?: number) => native(callback, delay === 1000 ? 5 : delay));
}

test('AGENT-HICCUP temporary capture failures keep the source shared', async t => {
  fastCapture(t); t.mock.method(console, 'error', () => {});
  const f = await fixture();
  let failures = 29;
  const capture = f.source.capture;
  f.source.capture = async () => { if (failures-- > 0) throw new TemporaryCaptureError('tmux is busy'); return capture(); };
  try {
    const peer = await f.ready();
    await f.next(peer, 'frame');
    assert.equal(peer.messages.some((message: any) => message.type === 'sources' && message.sources.length === 0), false);
    assert.equal(f.closes, 0);
  } finally { await f.cleanup(); }
});

test('AGENT-HICCUP a capture that never recovers still withdraws the source', async t => {
  fastCapture(t); t.mock.method(console, 'error', () => {});
  const f = await fixture();
  let attempts = 0;
  f.source.capture = async () => { attempts++; throw new TemporaryCaptureError('tmux is busy'); };
  try {
    const peer = await f.ready();
    await f.next(peer, 'sources', (message: any) => message.sources.length === 0);
    await f.done;
    assert.equal(attempts, 30);
    assert.equal(f.closes, 1);
  } finally { await f.cleanup(); }
});

test('AGENT-HICCUP occasional failures never accumulate into a stop', async t => {
  fastCapture(t); t.mock.method(console, 'error', () => {});
  const f = await fixture();
  let calls = 0;
  const capture = f.source.capture;
  f.source.capture = async () => { if (++calls % 2) throw new TemporaryCaptureError('tmux is busy'); return capture(); };
  try {
    await f.ready();
    while (calls < 100) await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(f.closes, 0);
  } finally { await f.cleanup(); }
});
