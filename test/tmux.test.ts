import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { existsSync } from 'node:fs';
import { setTimeout } from 'node:timers/promises';
import { capturePane, selectPane, sendInput, sendKey } from '../src/tmux.js';

let available = true;
try { execFileSync('tmux', ['-V']); } catch { available = false; }
test('sharing stops when a tmux server replaces a selected pane', { skip: !available && 'tmux is required' }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'remote-code-pane-'));
  const previous = { directory: process.env.TMUX_TMPDIR, tmux: process.env.TMUX };
  process.env.TMUX_TMPDIR = directory;
  delete process.env.TMUX;
  const tmux = (...args: string[]) => execFileSync('tmux', args, { encoding: 'utf8' });
  try {
    tmux('new-session', '-d', '-s', 'before');
    const pane = await selectPane(tmux('list-panes', '-F', '#{pane_id}').trim());
    await capturePane(pane);
    await assert.rejects(sendKey(pane, 'run-shell'), /Unsupported/);
    await sendKey(pane, 'Down');
    await assert.rejects(sendInput(pane, 'two\ncommands', true), /plain text/);
    const socketPath = tmux('display-message', '-p', '#{socket_path}').trim();
    tmux('kill-server');
    for (let attempt = 0; attempt < 100 && existsSync(socketPath); attempt++) await setTimeout(10);
    tmux('new-session', '-d', '-s', 'after');
    await assert.rejects(capturePane(pane), /replaced/);
    await assert.rejects(sendInput(pane, 'never send', true), /replaced/);
  } finally {
    try { tmux('kill-server'); } catch {}
    if (previous.directory === undefined) delete process.env.TMUX_TMPDIR;
    else process.env.TMUX_TMPDIR = previous.directory;
    if (previous.tmux === undefined) delete process.env.TMUX;
    else process.env.TMUX = previous.tmux;
    await rm(directory, { recursive: true, force: true });
  }
});
