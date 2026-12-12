import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { capturePane, listPanes, selectPane, sendInput } from '../src/tmux.js';
import { TemporaryCaptureError } from '../src/source.js';

let available = true;
try { execFileSync('tmux', ['-V']); } catch { available = false; }
const posix = process.platform !== 'win32';

async function environment(changes: Record<string, string | undefined>, run: () => Promise<void>) {
  const previous = Object.fromEntries(Object.keys(changes).map(key => [key, process.env[key]]));
  const apply = (values: Record<string, string | undefined>) => {
    for (const [key, value] of Object.entries(values)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
  };
  apply(changes);
  try { await run(); } finally { apply(previous); }
}

test('TMUX-LOCALE panes, titles and Unicode survive a C locale', { skip: !available && 'tmux is required' }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'remote-code-locale-'));
  await environment({ TMUX_TMPDIR: directory, TMUX: undefined, LC_ALL: 'C', LANG: 'C' }, async () => {
    const tmux = (...args: string[]) => execFileSync('tmux', ['-u', ...args], { encoding: 'utf8' });
    try {
      tmux('new-session', '-d', '-s', 'work', 'cat');
      tmux('select-pane', '-t', 'work', '-T', 'Réviser le plan ✳');
      let panes = await listPanes();
      // tmux briefly reports its launcher until the pane's program starts.
      for (let attempt = 0; attempt < 200 && panes[0]?.command !== 'cat'; attempt++) {
        await new Promise(resolve => setTimeout(resolve, 20));
        panes = await listPanes();
      }
      assert.equal(panes.length, 1);
      assert.match(panes[0].id, /^%\d+$/);
      assert.deepEqual([panes[0].session, panes[0].title, panes[0].command], ['work', 'Réviser le plan ✳', 'cat']);
      const pane = await selectPane(panes[0].id);
      await sendInput(pane, 'café 日本', true);
      let screen = '';
      for (let attempt = 0; attempt < 50 && !screen.includes('café 日本'); attempt++) {
        await new Promise(resolve => setTimeout(resolve, 20));
        screen = await capturePane(pane);
      }
      assert.match(screen, /café 日本/);
    } finally { try { tmux('kill-server'); } catch {} }
  });
  await rm(directory, { recursive: true, force: true });
});

async function fakeTmux(script: string, run: () => Promise<void>) {
  const directory = await mkdtemp(join(tmpdir(), 'remote-code-fake-tmux-'));
  const program = join(directory, 'tmux');
  await writeFile(program, `#!/bin/sh\n${script}\n`);
  await chmod(program, 0o755);
  try { await environment({ PATH: directory + delimiter + process.env.PATH }, run); }
  finally { await rm(directory, { recursive: true, force: true }); }
}

test('TMUX-STALL an unresponsive tmux is reported as temporary', { skip: !posix && 'POSIX shell required', timeout: 15_000 }, async () => {
  await fakeTmux('exec sleep 30', async () => {
    await assert.rejects(listPanes(), error => error instanceof TemporaryCaptureError && /did not respond/.test(error.message));
  });
});

test('TMUX-FAILURE a tmux error is permanent and explains the pane is unavailable', { skip: !posix && 'POSIX shell required' }, async () => {
  await fakeTmux('exit 1', async () => {
    await assert.rejects(listPanes(), error => !(error instanceof TemporaryCaptureError) && /could not access/.test((error as Error).message));
  });
});

test('TMUX-MISSING a missing executable gives installation guidance', async () => {
  const empty = await mkdtemp(join(tmpdir(), 'remote-code-no-tmux-'));
  try { await environment({ PATH: empty }, async () => { await assert.rejects(listPanes(), /Install tmux/); }); }
  finally { await rm(empty, { recursive: true, force: true }); }
});

for (const id of ['', '0', '%', '%1; kill-server', '%-1', 'main:0.0']) {
  test(`TMUX-ID rejects inexact pane ${JSON.stringify(id)} before running tmux`, async () => {
    await assert.rejects(selectPane(id), /exact pane ID/);
  });
}
