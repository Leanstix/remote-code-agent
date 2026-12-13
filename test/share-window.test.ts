import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout } from 'node:timers/promises';
import { identifyWindow, listWindows, shareWindow } from '../src/windows.js';
import { fixture } from './support/agent.js';
import { fakeHelper } from './support/helper.js';

const options = { skip: process.platform !== 'linux' && 'Uses the Linux portal adapter', timeout: 30_000 };
const accept = `onInput(message => emit({ type: 'result', requestId: message.requestId, ok: true }));`;
async function using(body: string, interactive: boolean, run: (f: Awaited<ReturnType<typeof fixture>>) => Promise<void>, keepUnlocked = false) {
  const helper = await fakeHelper(body);
  const f = await fixture({ start: () => shareWindow('portal:window', interactive, keepUnlocked) });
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
  `frame(1); setTimeout(() => frame(2), 1000); ${accept}`, true, async f => {
    const peer = await f.ready();
    await f.next(peer, 'frame');
    await setTimeout(6500);
    assert.equal(peer.messages.filter((message: any) => message.type === 'frame').length, 0);
    f.send(peer, { type: 'pointer', sourceId: peer.sources[0].id, requestId: 'late', frameId: 1, x: 0.5, y: 0.5, button: 'left' });
    assert.equal((await f.next(peer, 'result')).ok, true);
  }));

test('WINDOW-IDENTIFY a single match names the source and is the window brought forward', options, () => using(
  `emit({ type: 'choices', helped: true, windows: [{ id: 7, title: 'Project notes' }] }); frame(1);
   let chosen; onInput(message => { if ('choose' in message) chosen = message.choose;
     else emit({ type: 'result', requestId: message.requestId, ok: false, error: 'chosen ' + chosen }); });`, true, async f => {
    const peer = await f.ready();
    assert.equal(peer.sources[0].name, 'Project notes');
    f.send(peer, { type: 'key', sourceId: peer.sources[0].id, requestId: 'key', key: 'Enter' });
    assert.equal((await f.next(peer, 'result')).error, 'chosen 7');
  }));

test('WINDOW-UNKNOWN a window nobody identified is still shared', options, () => using(
  `emit({ type: 'choices', helped: true, windows: [{ id: 7, title: 'One' }, { id: 8, title: 'Two' }] }); frame(1); ${accept}`, true, async f => {
    assert.equal((await f.ready()).sources[0].name, 'Shared window');
  }));

test('WINDOW-IDENTIFY asks which window was chosen when several look alike', async t => {
  const printed: string[] = [];
  t.mock.method(console, 'log', (line: string) => { printed.push(line); });
  const windows = [{ id: 1, title: 'Editor' }, { id: 2, title: '' }];
  const answering = (...answers: string[]) => async () => answers.shift()!;
  assert.deepEqual(await identifyWindow({ helped: true, windows }, answering('1')), windows[0]);
  assert.deepEqual(printed, ['Several windows have that size. Which one did you choose?', '  1. Editor', '  2. Untitled window']);
  assert.deepEqual(await identifyWindow({ helped: true, windows }, answering('', '3', ' 2 ')), windows[1]);
  assert.equal(await identifyWindow({ helped: true, windows }, answering('x', '0', '9')), undefined);
  assert.match(printed.at(-1)!, /Keep it in front/);
  assert.equal(await identifyWindow({ helped: true, windows: [] }), undefined);
});

test('WINDOW-IDENTIFY without the add-on explains that the window must stay in front', async t => {
  const printed: string[] = [];
  t.mock.method(console, 'log', (line: string) => { printed.push(line); });
  const before = process.env.XDG_CURRENT_DESKTOP;
  try {
    process.env.XDG_CURRENT_DESKTOP = 'ubuntu:GNOME';
    assert.equal(await identifyWindow({ helped: false, windows: [] }), undefined);
    assert.match(printed.at(-1)!, /Keep this window in front.*remote-code setup/);
    process.env.XDG_CURRENT_DESKTOP = 'KDE';
    await identifyWindow({ helped: false, windows: [] });
    assert.doesNotMatch(printed.at(-1)!, /setup/);
  } finally { if (before === undefined) delete process.env.XDG_CURRENT_DESKTOP; else process.env.XDG_CURRENT_DESKTOP = before; }
});

// The helper answers like the real one and reports its state as the error of a key press.
const unlocking = `frame(1); let held = false; onInput(message => {
  if ('keepUnlocked' in message) { held = message.keepUnlocked; emit({ type: 'result', requestId: message.requestId, ok: true }); }
  else emit({ type: 'result', requestId: message.requestId, ok: false, error: 'held ' + held }); });`;
const held = async (f: any, peer: any) => {
  f.send(peer, { type: 'key', sourceId: peer.sources[0].id, requestId: 'state', key: 'Enter' });
  return (await f.next(peer, 'result')).error;
};

test('UNLOCKED the computer locks as usual until someone chooses otherwise, and the choice can be undone', options, () => using(unlocking, true, async f => {
  const peer = await f.ready(), sourceId = peer.sources[0].id;
  assert.equal(peer.sources[0].keepUnlocked, false);
  assert.equal(await held(f, peer), 'held false');
  for (const on of [true, false]) {
    f.send(peer, { type: 'keepUnlocked', sourceId, requestId: 'switch', on });
    assert.equal((await f.next(peer, 'sources')).sources[0].keepUnlocked, on);
    assert.deepEqual(await f.next(peer, 'result'), { type: 'result', requestId: 'switch', ok: true });
    assert.equal(await held(f, peer), `held ${on}`);
  }
}));

test('UNLOCKED can be chosen when sharing starts and is still shown after reconnecting', options, () => using(unlocking, true, async f => {
  const peer = await f.ready();
  assert.equal(peer.sources[0].keepUnlocked, true);
  assert.equal(await held(f, peer), 'held true');
  peer.socket.terminate();
  assert.equal((await f.ready(1)).sources[0].keepUnlocked, true);
}, true));

test('UNLOCKED a desktop that refuses is reported and the window is shared anyway', options, () => using(
  `frame(1); onInput(message => emit({ type: 'result', requestId: message.requestId, ok: false, error: 'This desktop does not let applications keep it unlocked.' }));`, true, async f => {
    const peer = await f.ready();
    assert.equal(peer.sources[0].keepUnlocked, false);
    f.send(peer, { type: 'keepUnlocked', sourceId: peer.sources[0].id, requestId: 'switch', on: true });
    const result = await f.next(peer, 'result');
    assert.equal(result.ok, false); assert.match(result.error, /does not let applications/);
    assert.equal(peer.messages.some((message: any) => message.type === 'sources'), false);
  }, true));

test('UNLOCKED view-only viewers cannot change it', options, () => using(unlocking, false, async f => {
  const peer = await f.ready();
  f.send(peer, { type: 'keepUnlocked', sourceId: peer.sources[0].id, requestId: 'switch', on: true });
  assert.equal((await f.next(peer, 'result')).ok, false);
}));

test('WINDOW-LIST Wayland offers only the system picker', options, async () => {
  const helper = await fakeHelper('');
  try {
    assert.deepEqual((await listWindows()).map(window => window.id), ['portal:window']);
    await assert.rejects(shareWindow('window:1:0'), /exact window ID/);
  } finally { await helper.close(); }
});
