import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { windowControls } from '../src/desktop/controls.js';

// Stand-ins for the X11 tools record each call, so input ordering and safety checks
// run without moving the pointer or typing on the desktop running the tests.
const program = `#!/bin/sh
dir=\${0%/*}; name=\${0##*/}
{ printf '%s' "$name"; for value in "$@"; do printf '\\t%s' "$value"; done; printf '\\n'; } >> "$dir/log"
[ -f "$dir/fail-$name-$1" ] && exit 1
case "$name $1" in
  "xdotool getactivewindow") cat "$dir/active" ;;
  "xdotool getmouselocation") cat "$dir/location" ;;
  "xdotool mousemove") printf 'X=%s\\nY=%s\\nSCREEN=0\\nWINDOW=%s\\n' "$((100 + $4))" "$((200 + $5))" "$3" > "$dir/location" ;;
  xprop*) cat "$dir/identity" ;;
  xwininfo*) cat "$dir/geometry" ;;
  xclip*) cat >> "$dir/clipboard"; printf '|' >> "$dir/clipboard" ;;
esac
[ -f "$dir/on-$name-$1" ] && . "$dir/on-$name-$1"
exit 0
`;
const geometry = (width = 801, x = 100) => `xwininfo: Window id: 0x7b "Editor"
  Parent window id: 0x200 (has no name)
  Absolute upper-left X:  ${x}
  Absolute upper-left Y:  200
  Width: ${width}
  Height: 601
`;
const options = { skip: process.platform !== 'linux' && 'Linux X11 adapter' };

async function using(run: (f: { controls: Awaited<ReturnType<typeof windowControls>>; write(name: string, value?: string): Promise<void>;
  calls(filter?: RegExp): Promise<string[]>; clipboard(): Promise<string> }) => Promise<void>, id = 'window:123:0') {
  const directory = await mkdtemp(join(tmpdir(), 'remote-code-x11-'));
  const previous = { PATH: process.env.PATH, WAYLAND_DISPLAY: process.env.WAYLAND_DISPLAY, XDG_SESSION_TYPE: process.env.XDG_SESSION_TYPE };
  const write = (name: string, value = '') => writeFile(join(directory, name), value);
  const read = (name: string) => readFile(join(directory, name), 'utf8').catch(() => '');
  try {
    for (const name of ['xdotool', 'xprop', 'xwininfo', 'xclip']) { await write(name, program); await chmod(join(directory, name), 0o755); }
    await write('active', '123\n'); await write('identity', '_NET_WM_PID(CARDINAL) = 42\n'); await write('geometry', geometry());
    process.env.PATH = directory + delimiter + process.env.PATH; delete process.env.WAYLAND_DISPLAY; process.env.XDG_SESSION_TYPE = 'x11';
    const controls = await windowControls(id);
    await write('log');
    await run({ controls, write, clipboard: () => read('clipboard'),
      calls: async (filter = /\t(click|key|mousedown|mouseup)\t/) => (await read('log')).split('\n').filter(line => filter.test(line)) });
  } finally {
    for (const [key, value] of Object.entries(previous)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
    await rm(directory, { recursive: true, force: true });
  }
}
const line = (...parts: string[]) => parts.join('\t');

test('X11-CLICK activates the window and clicks the scaled point with the requested button', options, () => using(async f => {
  await f.controls.input({ type: 'pointer', x: 0.5, y: 0.5, button: 'left' });
  await f.controls.input({ type: 'pointer', x: 1, y: 1, button: 'right' });
  assert.deepEqual(await f.calls(/mousemove|\tclick\t/), [line('xdotool', 'mousemove', '--window', '123', '400', '300'), line('xdotool', 'click', '--clearmodifiers', '1'),
    line('xdotool', 'mousemove', '--window', '123', '800', '600'), line('xdotool', 'click', '--clearmodifiers', '3')]);
  assert.equal((await f.calls(/windowactivate/)).length, 2);
}));

test('X11-SCROLL maps both axes and directions to bounded wheel steps', options, () => using(async f => {
  await f.controls.input({ type: 'scroll', x: 0, y: 0, deltaX: -2, deltaY: 3 });
  await f.controls.input({ type: 'scroll', x: 0, y: 0, deltaX: 4, deltaY: -1 });
  assert.deepEqual((await f.calls()).map(call => call.split('\t').filter(value => /^\d+$/.test(value)).join(':')), ['3:30:5', '2:30:6', '1:30:4', '4:30:7']);
}));

test('X11-DRAG presses once, follows the path, and releases once', options, () => using(async f => {
  await f.controls.input({ type: 'drag', button: 'right', durationMs: 100, points: [{ x: 0, y: 0 }, { x: 0.5, y: 0.5 }, { x: 1, y: 1 }] });
  assert.deepEqual((await f.calls(/mousemove|mousedown|mouseup/)).map(call => call.split('\t').slice(1).join(' ')),
    ['mousemove --window 123 0 0', 'mousedown 3', 'mousemove --window 123 400 300', 'mousemove --window 123 800 600', 'mouseup 3']);
}));

test('X11-DRAG releases the button when the window moves mid-drag', options, () => using(async f => {
  await f.write('moved', geometry(801, 101)); await f.write('on-xdotool-mousedown', 'cp "$dir/moved" "$dir/geometry"');
  await assert.rejects(f.controls.input({ type: 'drag', durationMs: 100, points: [{ x: 0, y: 0 }, { x: 1, y: 1 }] }), /moved|changed|interrupted/);
  assert.equal((await f.calls(/mouseup/)).length, 1);
}));

test('X11-DRAG releases the button even when pressing it fails', options, () => using(async f => {
  await f.write('fail-xdotool-mousedown');
  await assert.rejects(f.controls.input({ type: 'drag', durationMs: 100, points: [{ x: 0, y: 0 }, { x: 1, y: 1 }] }), /Window input failed/);
  assert.equal((await f.calls(/mouseup/)).length, 1);
}));

for (const [label, override] of [['a window covering the point', 'WINDOW=999'], ['pointer movement by the local user', 'X=700']] as const) {
  test(`X11-INTERRUPT ${label} cancels the click`, options, () => using(async f => {
    await f.write('on-xdotool-mousemove', `echo "${override}" >> "$dir/location"`);
    await assert.rejects(f.controls.input({ type: 'pointer', x: 0.5, y: 0.5, button: 'left' }), /interrupted the tap/);
    assert.deepEqual(await f.calls(), []);
  }));
}

test('X11-FOCUS a window that cannot be activated receives nothing', options, () => using(async f => {
  await f.write('active', '999\n');
  for (const message of [{ type: 'key', key: 'Enter' }, { type: 'input', text: 'secret', enter: true }, { type: 'pointer', x: 0, y: 0 }] as const) {
    await assert.rejects(f.controls.input(message), /could not receive focus/);
  }
  assert.deepEqual(await f.calls(), []); assert.equal(await f.clipboard(), '');
}));

test('X11-REPLACED a reused window identifier is refused', options, () => using(async f => {
  await f.controls.validate();
  await f.write('identity', '_NET_WM_PID(CARDINAL) = 77\n');
  await assert.rejects(f.controls.validate(), /was replaced/);
  await assert.rejects(f.controls.input({ type: 'key', key: 'Enter' }), /was replaced/);
  assert.deepEqual(await f.calls(), []);
}));

test('X11-TEXT multiline text is pasted literally with Shift+Enter and one final Enter', options, () => using(async f => {
  await f.controls.input({ type: 'input', text: 'first $(whoami)\r\n\ncafé 日本', enter: true });
  assert.equal(await f.clipboard(), 'first $(whoami)|café 日本|');
  assert.deepEqual((await f.calls()).map(call => call.split('\t').at(-1)), ['ctrl+v', 'shift+Return', 'shift+Return', 'ctrl+v', 'Return']);
  assert.equal((await f.calls(/whoami/)).length, 0, 'Text must not appear in process arguments');
}));

test('X11-TEXT typing without Enter never submits', options, () => using(async f => {
  await f.controls.input({ type: 'input', text: 'draft', enter: false });
  assert.deepEqual((await f.calls()).map(call => call.split('\t').at(-1)), ['ctrl+v']);
}));

test('X11-TEXT losing focus after copying prevents the paste and the final Enter', options, () => using(async f => {
  await f.write('on-xclip--selection', 'echo 999 > "$dir/active"');
  await assert.rejects(f.controls.input({ type: 'input', text: 'private', enter: true }), /focus changed/i);
  assert.deepEqual(await f.calls(), []);
}));

test('X11-TEXT a clipboard failure is reported and nothing is pasted', options, () => using(async f => {
  await f.write('fail-xclip--selection');
  await assert.rejects(f.controls.input({ type: 'input', text: 'text', enter: true }), /not pasted/);
  assert.deepEqual(await f.calls(), []);
}));

for (const [message, expected] of [
  [{ key: 'Enter' }, 'Return'], [{ key: 'Space' }, 'space'], [{ key: 'C-c' }, 'ctrl+c'], [{ key: 'A', modifiers: ['Primary'] }, 'ctrl+a'],
  [{ key: 'P', modifiers: ['Primary', 'Shift'] }, 'ctrl+shift+p'], [{ key: 'F12', modifiers: ['Alt'] }, 'alt+F12'], [{ key: 'L', modifiers: ['Meta'] }, 'super+l'],
] as const) {
  test(`X11-KEY ${JSON.stringify(message)} becomes ${expected}`, options, () => using(async f => {
    await f.controls.input({ type: 'key', key: message.key, modifiers: [...('modifiers' in message ? message.modifiers : [])] as never });
    assert.deepEqual(await f.calls(), [line('xdotool', 'key', '--clearmodifiers', expected)]);
  }));
}

test('X11-TARGET only exact application window IDs are accepted', options, async () => {
  for (const id of ['screen:0:0', 'window:12a:0', 'window:1', '']) await assert.rejects(using(async () => {}, id), /exact application window ID/);
});
test('X11-WAYLAND the X11 adapter is refused in a Wayland session', options, async () => {
  const previous = process.env.WAYLAND_DISPLAY; process.env.WAYLAND_DISPLAY = 'wayland-0';
  try { await assert.rejects(windowControls('window:123:0'), /requires Linux X11/); }
  finally { if (previous === undefined) delete process.env.WAYLAND_DISPLAY; else process.env.WAYLAND_DISPLAY = previous; }
});
