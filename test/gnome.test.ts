import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { extensionId, isGnome, setupGnome } from '../src/gnome.js';

const options = { skip: process.platform !== 'linux' && 'GNOME runs on Linux' };
// Never runs the real gsettings: that would change the desktop running the tests.
async function using(listed: string, run: (f: { setup(): Promise<string>; calls: string[][]; data: string }) => Promise<void>, desktop = 'ubuntu:GNOME') {
  const data = await mkdtemp(join(tmpdir(), 'remote-code-gnome-'));
  const before = { XDG_DATA_HOME: process.env.XDG_DATA_HOME, XDG_CURRENT_DESKTOP: process.env.XDG_CURRENT_DESKTOP };
  Object.assign(process.env, { XDG_DATA_HOME: data, XDG_CURRENT_DESKTOP: desktop });
  const calls: string[][] = [];
  try {
    await run({ data, calls, setup: () => setupGnome(async (file, args) => {
      calls.push([file, ...args]);
      if (args[0] === 'set') listed = args[3];
      return { stdout: listed + '\n' };
    }) });
  } finally {
    for (const [key, value] of Object.entries(before)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
    await rm(data, { recursive: true, force: true });
  }
}

test('GNOME-SETUP installs the add-on and keeps the ones already enabled', options, () => using(`['dock@ubuntu.com', 'tiling@ubuntu.com']`, async f => {
  const target = await f.setup();
  assert.equal(target, join(f.data, 'gnome-shell/extensions', extensionId));
  const metadata = JSON.parse(await readFile(join(target, 'metadata.json'), 'utf8'));
  assert.equal(metadata.uuid, extensionId);
  for (const version of ['46', '50']) assert.ok(metadata['shell-version'].includes(version));
  assert.match(await readFile(join(target, 'extension.js'), 'utf8'), /dev\.remotecode\.Windows/);
  assert.deepEqual(f.calls.at(-1), ['gsettings', 'set', 'org.gnome.shell', 'enabled-extensions', `['dock@ubuntu.com', 'tiling@ubuntu.com', '${extensionId}']`]);
}));

test('GNOME-SETUP starts from an empty list and can be repeated', options, () => using('@as []', async f => {
  await f.setup();
  await f.setup();
  assert.deepEqual(f.calls.filter(call => call[1] === 'set').map(call => call[4]), [`['${extensionId}']`]);
}));

test('GNOME-SETUP changes nothing on other desktops', options, () => using('@as []', async f => {
  await assert.rejects(f.setup(), /Only GNOME/);
  assert.deepEqual(f.calls, []);
}, 'KDE'));

test('GNOME-DETECT recognises GNOME among several desktop names', () => {
  for (const [name, expected] of [['GNOME', true], ['ubuntu:GNOME', true], ['GNOME-Classic:GNOME', true], ['KDE', false], ['', false]] as const) {
    assert.equal(isGnome({ XDG_CURRENT_DESKTOP: name }), expected, name);
  }
  assert.equal(isGnome({}), false);
});
