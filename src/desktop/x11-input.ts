import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { setTimeout } from 'node:timers/promises';
import { setTimeout as schedule } from 'node:timers';
import type { SourceInput } from '../source.js';
import { pixelPoint, shortcut, textInput, dragPoints, scrollSteps } from './input.js';
export { pixelPoint } from './input.js';

const execute = promisify(execFile);
async function command(program: string, args: string[], timeout = 5000) {
  try { return (await execute(program, args, { timeout, maxBuffer: 32_768,
    env: { ...process.env, LC_ALL: 'C.UTF-8' } })).stdout.trim(); }
  catch (error) { throw new Error(`Window input failed. Check that ${program} is installed and the selected X11 window is available.`, { cause: error }); }
}

// Clipboard paste avoids transient XKB mappings that can drop non-ASCII characters.
async function copyText(text: string) {
  await new Promise<void>((resolve, reject) => {
    const child = spawn('xclip', ['-selection', 'clipboard', '-in'], { stdio: ['pipe', 'ignore', 'ignore'] });
    const timer = schedule(() => child.kill(), 5000);
    child.stdin.on('error', () => {});
    child.on('error', error => { clearTimeout(timer); reject(new Error('Install xclip to paste text into X11 applications', { cause: error })); });
    child.on('exit', code => { clearTimeout(timer); if (code === 0) resolve(); else reject(new Error('X11 clipboard access failed. Check xclip and the graphical session.')); });
    child.stdin.end(text);
  });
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
    async function move(x: number, y: number) {
      const geometry = windowGeometry(await command('xwininfo', ['-id', id!, '-all']));
      const point = pixelPoint(x, y, geometry.width, geometry.height);
      await command('xdotool', ['mousemove', '--window', id!, String(point.x), String(point.y)]);
      await setTimeout(25);
      const location = await command('xdotool', ['getmouselocation', '--shell']);
      const pointer = Object.fromEntries(location.split('\n').map(line => line.split('=')));
      const hit = Number(pointer.WINDOW);
      if ((hit !== Number(id) && hit !== geometry.parent)
        || Math.abs(Number(pointer.X) - geometry.x - point.x) > 1
        || Math.abs(Number(pointer.Y) - geometry.y - point.y) > 1) {
        throw new Error('Another window or pointer movement interrupted the tap');
      }
      await focused();
      return geometry;
    }
    if (message.type === 'pointer' || message.type === 'scroll') {
      await move(message.x!, message.y!);
      if (message.type === 'scroll') {
        const { deltaX, deltaY } = scrollSteps(message);
        for (const [delta, negative, positive] of [[deltaY, 4, 5], [deltaX, 6, 7]]) {
          if (delta) await command('xdotool', ['click', '--clearmodifiers', '--repeat', String(Math.abs(delta)),
            '--delay', '30', String(delta < 0 ? negative : positive)]);
        }
        return;
      }
      await command('xdotool', ['click', '--clearmodifiers', message.button === 'right' ? '3' : '1']);
      return;
    }
    if (message.type === 'drag') {
      const path = dragPoints(message);
      const original = await move(path.points[0].x, path.points[0].y);
      const button = message.button === 'right' ? '3' : '1';
      try {
        await command('xdotool', ['mousedown', button]);
        for (const point of path.points.slice(1)) {
          await setTimeout(path.delay);
          const current = await move(point.x, point.y);
          if (JSON.stringify(current) !== JSON.stringify(original)) throw new Error('Window geometry changed during the drag');
        }
      } finally { await command('xdotool', ['mouseup', button]); }
      return;
    }
    await focused();
    if (message.type === 'key') {
      const value = shortcut(message);
      const modifiers: Record<string, string> = { Control: 'ctrl', Alt: 'alt', Shift: 'shift', Meta: 'super' };
      const name = value.key === 'Enter' ? 'Return' : value.key === 'Space' ? 'space' : /^[A-Z]$/.test(value.key) ? value.key.toLowerCase() : value.key;
      const key = [...value.modifiers.map(modifier => modifiers[modifier]), name].join('+');
      await command('xdotool', ['key', '--clearmodifiers', key]);
      return;
    }
    const lines = textInput(message).split('\n');
    for (let index = 0; index < lines.length; index++) {
      await focused();
      if (index) await command('xdotool', ['key', '--clearmodifiers', 'shift+Return']);
      if (lines[index]) {
        await copyText(lines[index]);
        await focused();
        await command('xdotool', ['key', '--clearmodifiers', 'ctrl+v']);
        await setTimeout(50);
      }
    }
    if (message.enter) {
      await focused();
      await command('xdotool', ['key', '--clearmodifiers', 'Return']);
    }
  }
  return { input, validate };
}
