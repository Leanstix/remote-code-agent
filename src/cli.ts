#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { pair } from './pair.js';
import { listPanes } from './tmux.js';
import { share } from './share.js';
import { listWindows, shareWindow } from './windows.js';
import { extensionId, setupGnome } from './gnome.js';

try {
  const { positionals, values } = parseArgs({ allowPositionals: true, options: {
    server: { type: 'string' }, help: { type: 'boolean' },
    pane: { type: 'string' }, interactive: { type: 'boolean', default: false },
    window: { type: 'string' }, 'keep-unlocked': { type: 'boolean', default: false }, json: { type: 'boolean', default: false },
  } });
  if (values.pane && values.window) throw new Error('Choose one application window or one terminal pane');
  if (values['keep-unlocked'] && !values.window) throw new Error('--keep-unlocked is for shared windows. Terminals work while the computer is locked.');
  if (positionals[0] === 'pair' && values.server) await pair(values.server);
  else if (positionals[0] === 'setup') {
    console.log(`Installed the GNOME add-on ${extensionId} in ${await setupGnome()}`);
    console.log('Log out of your computer and back in once to start it. Shared windows then come to the front by themselves.');
  }
  else if (positionals[0] === 'panes') console.table(await listPanes());
  else if (positionals[0] === 'windows') {
    const windows = await listWindows();
    if (values.json) console.log(JSON.stringify(windows)); else console.table(windows);
  }
  else if (positionals[0] === 'share' && (values.window || values.pane)) {
    if (values.window) await shareWindow(values.window, values.interactive, values['keep-unlocked']);
    else await share(values.pane!, values.interactive);
    // A dead relay socket must not keep a stopped command running.
    process.exit();
  }
  else {
    console.log('remote-code pair --server https://your-server.example');
    console.log('remote-code setup   (GNOME on Wayland: lets shared windows come to the front)');
    console.log('remote-code panes');
    console.log('remote-code windows');
    console.log('remote-code share --window window:123:0 [--interactive] [--keep-unlocked]');
    console.log('remote-code share --pane %0 [--interactive]');
    console.log('Run share again in another terminal to share more sessions at the same time.');
    if (positionals.length && !values.help) process.exitCode = 1;
  }
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 1;
}
