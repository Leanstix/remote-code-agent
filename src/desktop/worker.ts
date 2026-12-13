import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import { randomUUID } from 'node:crypto';
import type { SourceInput } from '../source.js';
import { stallDetector } from './stall.js';
import { mkdtempSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export type WindowInfo = { id: string; name: string };
// Wayland windows that could be the one picked. `helped` tells whether the GNOME add-on answered.
export type Choices = { helped: boolean; windows: { id: number; title: string }[] };
export type WindowFrame = { type: 'frame'; frameId: number; width: number; height: number; jpeg: string; geometryVersion?: number };
type DesktopMessage = WindowFrame | { type: 'windows'; windows: WindowInfo[] } | { type: 'error'; error: string }
  | ({ type: 'choices' } & Choices)
  | { type: 'result'; requestId: string; ok: boolean; error?: string };

export const isWayland = () => process.platform === 'linux' && !!(process.env.WAYLAND_DISPLAY || process.env.XDG_SESSION_TYPE === 'wayland');

export function desktopWorker(mode: 'list' | 'capture', windowId?: string, options: { interactive?: boolean; focusWindow?: string } = {}) {
  const portal = windowId === 'portal:window';
  if (process.platform === 'linux' && !portal) {
    if (isWayland()) throw new Error('Use portal:window to choose a Wayland application in the system picker');
    if (!process.env.DISPLAY) throw new Error('Run window sharing from the workstation graphical session with DISPLAY configured.');
  }
  const nativeWindows = process.platform === 'win32' && mode === 'capture';
  const require = createRequire(import.meta.url);
  let executable: string;
  try { executable = portal ? process.env.REMOTE_CODE_PYTHON ?? '/usr/bin/python3' : nativeWindows ? process.execPath : require('electron'); }
  catch { throw new Error('Install the desktop runtime with npm run install:desktop'); }
  const env: NodeJS.ProcessEnv = { ...process.env, PYTHONDONTWRITEBYTECODE: '1' };
  delete env.ELECTRON_RUN_AS_NODE;
  const profile = portal ? undefined : mkdtempSync(join(tmpdir(), 'remote-code-desktop-'));
  const args = portal
    ? ['-u', fileURLToPath(new URL('../../scripts/wayland/main.py', import.meta.url)),
      ...(options.interactive ? ['--interactive'] : []), ...(options.focusWindow ? ['--focus-window', options.focusWindow] : [])]
    : [fileURLToPath(new URL(nativeWindows ? '../../dist/desktop/windows-worker.js' : '../../dist/desktop/main.js', import.meta.url)), mode, windowId ?? '', String(process.pid), profile!];
  const child = spawn(executable, args, {
    stdio: ['pipe', 'pipe', 'pipe'], env, windowsHide: true,
  });
  const lines = createInterface({ input: child.stdout });
  child.stdin.on('error', () => {});
  let diagnostics = '';
  let failure: Error | undefined;
  let latest: WindowFrame | undefined;
  const stall = stallDetector();
  let windows: WindowInfo[] | undefined;
  let choices: Choices | undefined;
  const pending = new Map<string, { resolve(): void; reject(error: Error): void; timer: ReturnType<typeof setTimeout> }>();
  function fail(error: Error) {
    failure = error;
    for (const request of pending.values()) { clearTimeout(request.timer); request.reject(error); }
    pending.clear();
  }
  function request(body: object) {
    if (failure) return Promise.reject(failure);
    const requestId = randomUUID();
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(requestId); reject(new Error('Input delivery is unknown. Check the application before retrying.'));
      }, 25_000);
      pending.set(requestId, { resolve, reject, timer });
      child.stdin.write(JSON.stringify({ requestId, ...body }) + '\n');
    });
  }
  child.stderr.on('data', chunk => { diagnostics = (diagnostics + chunk).slice(-1000); });
  lines.on('line', line => {
    if (!line.startsWith('REMOTE_CODE:')) return;
    try {
      const message: DesktopMessage = JSON.parse(line.slice('REMOTE_CODE:'.length));
      if (message.type === 'error') fail(new Error(message.error));
      if (message.type === 'frame') { latest = message; stall.progress(); }
      if (message.type === 'choices') choices = message;
      if (message.type === 'windows') windows = message.windows;
      if (message.type === 'result') {
        const request = pending.get(message.requestId);
        if (request) {
          clearTimeout(request.timer); pending.delete(message.requestId);
          if (message.ok) request.resolve(); else request.reject(new Error(message.error));
        }
      }
    } catch { fail(new Error('The desktop helper sent an invalid message')); }
  });
  child.on('error', fail);
  child.on('close', code => {
    if (profile) void rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }).catch(() => {});
    if (!windows && !failure) fail(new Error(`Desktop helper stopped (${code}). ${diagnostics}`));
  });
  return {
    read() {
      if (!portal && stall.stalled()) fail(new Error('The selected application stopped responding to capture'));
      if (failure) throw failure;
      return { windows, choices, frame: latest };
    },
    choose(id: number) { child.stdin.write(JSON.stringify({ choose: id }) + '\n'); },
    input: (input: SourceInput) => request({ input }),
    // Ends by itself when the helper exits, however that happens.
    keepUnlocked: (on: boolean) => request({ keepUnlocked: on }),
    close() { fail(new Error('Desktop sharing stopped')); child.stdin.end(); child.kill(); lines.close(); },
  };
}
