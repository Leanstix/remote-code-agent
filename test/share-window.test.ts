import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout } from 'node:timers/promises';
import { listWindows, shareWindow } from '../src/windows.js';
import { fixture } from './support/agent.js';
import { fakeHelper } from './support/helper.js';

const options = { skip: process.platform !== 'linux' && 'Uses the Linux portal adapter', timeout: 30_000 };
const accept = `onInput(message => emit({ type: 'result', requestId: message.requestId, ok: true }));`;
async function using(body: string, interactive: boolean, run: (f: Awaited<ReturnType<typeof fixture>>) => Promise<void>) {
  const helper = await fakeHelper(body);
  const f = await fixture({ start: () => shareWindow('portal:window', interactive) });
  try { await run(f); } finally { await f.cleanup(); await helper.close(); }
}

test('WINDOW-SHARE advertises the chosen window, streams it, and delivers a tap on a live image', options, () => using(
  `frame(1); ${accept}`, true, async f => {
    const peer = await f.ready();
    const [source] = peer.sources;
    assert.deepEqual([source.kind, source.interactive], ['window', true]);
    const image = await f.next(peer, 'frame');
    assert.equal(image.sourceId, source.id);
    f.send(peer, { type: 'pointer', sourceId: source.id, requestId: 'tap', frameId: 1, x: 0.5, y: 0.5, button: 'left' });
    assert.deepEqual(await f.next(peer, 'result'), { type: 'result', requestId: 'tap', ok: true });
  }));

test('WINDOW-STALE taps on unknown or resized images never reach the application', options, () => using(
  `frame(1); onInput(message => { emit({ type: 'result', requestId: message.requestId, ok: true }); frame(2, { width: 900, geometryVersion: 2 }); });`, true, async f => {
    const peer = await f.ready();
    const sourceId = peer.sources[0].id;
    await f.next(peer, 'frame');
    const tap = async (requestId: string, type: string, frameId: number, extra: object) => {
      f.send(peer, { type, sourceId, requestId, frameId, x: 0.5, y: 0.5, ...extra });
      return f.next(peer, 'result', (message: any) => message.requestId === requestId);
    };
    assert.match((await tap('unknown', 'pointer', 99, { button: 'left' })).error, /changed or expired/);
    f.send(peer, { type: 'key', sourceId, requestId: 'resize', key: 'Enter' });
    await f.next(peer, 'result');
    await f.next(peer, 'frame', (message: any) => message.frameId === 2);
    for (const [type, extra] of [['pointer', { button: 'left' }], ['scroll', { deltaY: 1 }], ['drag', { points: [{ x: 0, y: 0 }, { x: 1, y: 1 }] }]] as const) {
      const result = await tap(`old-${type}`, type, 1, extra);
      assert.equal(result.ok, false); assert.match(result.error, /changed or expired/);
    }
    assert.equal((await tap('current', 'pointer', 2, { button: 'left' })).ok, true);
  }));

test('WINDOW-VIEWONLY view-only sharing refuses all input', options, () => using(`frame(1); ${accept}`, false, async f => {
  const peer = await f.ready();
  assert.equal(peer.sources[0].interactive, false);
  f.send(peer, { type: 'key', sourceId: peer.sources[0].id, requestId: 'denied', key: 'Enter' });
  assert.equal((await f.next(peer, 'result')).ok, false);
}));

test('WINDOW-CLOSED closing the application withdraws the source and ends the command', options, () => using(
  `frame(1); globalThis.setTimeout(() => emit({ type: 'error', error: 'The selected Wayland application closed' }), 2500);`, true, async f => {
    const peer = await f.ready();
    await f.next(peer, 'frame');
    for (let attempt = 0; attempt < 500 && !peer.messages.some((m: any) => m.type === 'sources' && !m.sources.length); attempt++) await setTimeout(10);
    await f.next(peer, 'sources', (message: any) => message.sources.length === 0);
    await f.done;
  }));

test('WINDOW-DENIED refusing the picker never contacts the relay', options, async () => {
  const helper = await fakeHelper(`emit({ type: 'error', error: 'Window selection was cancelled' }); process.stdin.resume();`);
  try { await assert.rejects(shareWindow('portal:window', true), /cancelled/); } finally { await helper.close(); }
});

test('WINDOW-STILL an unchanged picture stays valid and is not sent again', options, () => using(
  `frame(1); ${accept}`, true, async f => {
    const peer = await f.ready();
    await f.next(peer, 'frame');
    await setTimeout(6500);
    assert.equal(peer.messages.filter((message: any) => message.type === 'frame').length, 0);
    f.send(peer, { type: 'pointer', sourceId: peer.sources[0].id, requestId: 'late', frameId: 1, x: 0.5, y: 0.5, button: 'left' });
    assert.equal((await f.next(peer, 'result')).ok, true);
  }));

test('WINDOW-LIST Wayland offers only the system picker', options, async () => {
  const helper = await fakeHelper('');
  try {
    assert.deepEqual((await listWindows()).map(window => window.id), ['portal:window']);
    await assert.rejects(shareWindow('window:1:0'), /exact window ID/);
  } finally { await helper.close(); }
});
