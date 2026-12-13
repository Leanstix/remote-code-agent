import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { share } from '../src/share.js';
import { listPanes } from '../src/tmux.js';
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

test('TERMINAL-SELF-SHARE leaves the original shell available for local and remote commands', options, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'remote-code-self-share-'));
  const tmux = (...args: string[]) => execFileSync('tmux', ['-S', join(directory, 'socket'), ...args], { encoding: 'utf8' }).trim();
  const previous = process.env.TMUX;
  const config = () => process.env.REMOTE_CODE_CONFIG!;
  const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
  const f = await fixture({ start: async () => {
    tmux('new-session', '-d', '-s', 'assistant', '-c', process.cwd(), 'sh', '-i');
    const pane = tmux('list-panes', '-F', '#{pane_id}');
    const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url));
    const command = [process.execPath, '--import', 'tsx', cli, 'share', '--pane', pane, '--interactive'].map(quote).join(' ');
    tmux('send-keys', '-t', pane, '-l', `REMOTE_CODE_CONFIG=${quote(config())} ${command}`);
    tmux('send-keys', '-t', pane, 'Enter');
  } });
  try {
    const peer = await f.ready();
    const pane = tmux('list-panes', '-t', 'assistant:0', '-F', '#{pane_id}');
    process.env.TMUX = `${join(directory, 'socket')},0,0`;
    assert.deepEqual((await listPanes()).map(item => item.id), [pane]);
    assert.equal(tmux('list-panes', '-t', pane, '-F', '#{pane_current_command}'), 'sh');
    f.send(peer, { type: 'input', sourceId: peer.sources[0].id, requestId: 'command', text: "printf '%s\\n' remote-ok", enter: true });
    assert.equal((await f.next(peer, 'result')).ok, true);
    await f.next(peer, 'screen', message => message.text.split('\n').includes('remote-ok'));
    const helper = tmux('list-windows', '-F', '#{window_id} #{@remote-code-share}').split('\n').find(line => line.endsWith(' 1'))!.split(' ')[0];
    tmux('send-keys', '-t', helper, 'C-c');
    await peer.closed;
    assert.equal(tmux('list-panes', '-t', pane, '-F', '#{pane_current_command}'), 'sh');
  } finally {
    try { tmux('kill-server'); } catch {}
    if (previous === undefined) delete process.env.TMUX; else process.env.TMUX = previous;
    await f.cleanup();
    await rm(directory, { recursive: true, force: true });
  }
});
