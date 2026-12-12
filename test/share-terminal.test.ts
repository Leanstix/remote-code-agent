import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { share } from '../src/share.js';
import { fixture } from './support/agent.js';

let available = true;
try { execFileSync('tmux', ['-V']); } catch { available = false; }
const options = { skip: !available && 'tmux is required', timeout: 30_000 };

// A private tmux server: the developer's own sessions are never listed or touched.
async function using(interactive: boolean, run: (f: Awaited<ReturnType<typeof fixture>>, tmux: (...args: string[]) => string) => Promise<void>) {
  const directory = await mkdtemp(join(tmpdir(), 'remote-code-terminal-'));
  const previous = { TMUX: process.env.TMUX, TMUX_TMPDIR: process.env.TMUX_TMPDIR };
  delete process.env.TMUX; process.env.TMUX_TMPDIR = directory;
  const tmux = (...args: string[]) => execFileSync('tmux', ['-u', ...args], { encoding: 'utf8' }).trim();
  tmux('new-session', '-d', '-s', 'assistant', 'cat');
  tmux('select-pane', '-t', 'assistant', '-T', 'Long task summary '.repeat(20));
  const f = await fixture({ start: () => share(tmux('list-panes', '-F', '#{pane_id}'), interactive) });
  try { await run(f, tmux); } finally {
    await f.cleanup();
    try { tmux('kill-server'); } catch {}
    for (const [key, value] of Object.entries(previous)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
    await rm(directory, { recursive: true, force: true });
  }
}

test('TERMINAL-SHARE a follow-up typed remotely appears in the real terminal and streams back', options, () => using(true, async f => {
  const peer = await f.ready();
  const [source] = peer.sources;
  assert.equal(source.kind, 'terminal'); assert.ok(source.name.length <= 160); assert.match(source.name, /^assistant: Long task/);
  f.send(peer, { type: 'input', sourceId: source.id, requestId: 'answer', text: 'yes, continue ✓', enter: true });
  assert.equal((await f.next(peer, 'result')).ok, true);
  assert.equal((await f.next(peer, 'screen', (message: any) => message.text.includes('yes, continue ✓'))).sourceId, source.id);
}));

test('TERMINAL-SHARE window gestures are refused', options, () => using(true, async f => {
  const peer = await f.ready();
  f.send(peer, { type: 'pointer', sourceId: peer.sources[0].id, requestId: 'tap', frameId: 1, x: 0, y: 0, button: 'left' });
  assert.match((await f.next(peer, 'result')).error, /terminal input/);
}));

test('TERMINAL-CLOSED the source is withdrawn when the terminal program exits', options, () => using(true, async (f, tmux) => {
  const peer = await f.ready();
  await f.next(peer, 'screen');
  tmux('kill-server');
  await f.next(peer, 'sources', (message: any) => message.sources.length === 0);
  await f.done;
}));

test('TERMINAL-STOP ending sharing leaves the terminal program running', options, () => using(true, async (f, tmux) => {
  await f.ready();
  process.emit('SIGINT');
  await f.done;
  assert.equal(tmux('list-panes', '-a', '-F', '#{pane_current_command}'), 'cat');
}));
