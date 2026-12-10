import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { setTimeout } from 'node:timers/promises';
import type { SourceInput } from '../source.js';

const execute = promisify(execFile);
const keys: Record<string, string> = {
  Enter: 'Return', Escape: 'Escape', Up: 'Up', Down: 'Down', Left: 'Left', Right: 'Right',
  Tab: 'Tab', Space: 'space', 'C-c': 'ctrl+c',
};
async function command(program: string, args: string[]) {
  try { return (await execute(program, args, { timeout: 5000, maxBuffer: 32_768,
    env: { ...process.env, LC_ALL: 'C' } })).stdout.trim(); }
  catch { throw new Error(`Window input failed. Check that ${program} is installed and the selected X11 window is available.`); }
}

export function pixelPoint(x: number, y: number, width: number, height: number) {
  if (![x, y, width, height].every(Number.isFinite) || x < 0 || x > 1 || y < 0 || y > 1 || width < 1 || height < 1) {
    throw new Error('Tap coordinates are outside the selected window');
  }
  return { x: Math.round(x * (width - 1)), y: Math.round(y * (height - 1)) };
}

export function windowGeometry(info: string) {
  const value = (label: string) => Number(info.match(new RegExp(`${label}:\\s+(-?\\d+)`))?.[1]);
  return { x: value('Absolute upper-left X'), y: value('Absolute upper-left Y'), width: value('Width'),
    height: value('Height'), parent: Number(info.match(/Parent window id:\s+(0x[\da-f]+)/i)?.[1]) };
}

export async function x11Input(sourceId: string) {
  if (process.platform !== 'linux' || process.env.WAYLAND_DISPLAY || process.env.XDG_SESSION_TYPE === 'wayland') {
    throw new Error('Interactive application sharing currently requires Linux X11. Share this window without --interactive for viewing.');
  }
  const id = sourceId.match(/^window:(\d+):\d+$/)?.[1];
  if (!id) throw new Error('Select an exact application window ID');
  const identity = await command('xprop', ['-id', id, '_NET_WM_PID', 'WM_CLASS']);
  await command('xdotool', ['--version']);
  async function validate() {
    if (await command('xprop', ['-id', id!, '_NET_WM_PID', 'WM_CLASS']) !== identity) {
      throw new Error('The selected application was replaced. Select a window again.');
    }
  }
  async function activate() {
    await validate();
    await command('xdotool', ['windowactivate', '--sync', id!]);
    for (let attempt = 0; attempt < 20; attempt++) {
      const active = await command('xdotool', ['getactivewindow']).catch(() => '');
      if (active === id) return;
      await setTimeout(25);
    }
    throw new Error('The selected window could not receive focus');
  }
  async function focused() {
    await validate();
    if (await command('xdotool', ['getactivewindow']) !== id) throw new Error('Window focus changed. Select the field and try again.');
  }
  async function input(message: SourceInput) {
    await activate();
    if (message.type === 'pointer') {
      const geometry = windowGeometry(await command('xwininfo', ['-id', id!, '-all']));
      const point = pixelPoint(message.x!, message.y!, geometry.width, geometry.height);
      await command('xdotool', ['mousemove', '--window', id!, String(point.x), String(point.y)]);
      const location = await command('xdotool', ['getmouselocation', '--shell']);
      const pointer = Object.fromEntries(location.split('\n').map(line => line.split('=')));
      const hit = Number(pointer.WINDOW);
      if ((hit !== Number(id) && hit !== geometry.parent)
        || Math.abs(Number(pointer.X) - geometry.x - point.x) > 1
        || Math.abs(Number(pointer.Y) - geometry.y - point.y) > 1) {
        throw new Error('Another window or pointer movement interrupted the tap');
      }
      await focused();
      await command('xdotool', ['click', '--clearmodifiers', message.button === 'right' ? '3' : '1']);
      return;
    }
    await focused();
    if (message.type === 'key') {
      const key = keys[message.key ?? ''];
      if (!key) throw new Error('Unsupported window key');
      await command('xdotool', ['key', '--clearmodifiers', '--window', id!, key]);
      return;
    }
    if (!message.text || message.text.length > 8000 || /[\x00-\x1f\x7f]/.test(message.text)) {
      throw new Error('Send one line of plain text at a time');
    }
    await command('xdotool', ['type', '--clearmodifiers', '--window', id!, '--delay', '0', '--', message.text]);
    if (message.enter) {
      await focused();
      await command('xdotool', ['key', '--clearmodifiers', '--window', id!, 'Return']);
    }
  }
  return { input, validate };
}
