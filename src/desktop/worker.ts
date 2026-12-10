import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';

export type WindowInfo = { id: string; name: string };
export type WindowFrame = { type: 'frame'; frameId: number; width: number; height: number; jpeg: string };
type DesktopMessage = WindowFrame | { type: 'windows'; windows: WindowInfo[] } | { type: 'error'; error: string };

export function desktopWorker(mode: 'list' | 'capture', windowId?: string) {
  if (process.platform === 'linux') {
    if (process.env.WAYLAND_DISPLAY || process.env.XDG_SESSION_TYPE === 'wayland') {
      throw new Error('This window adapter requires X11 on Linux. Wayland portal support is pending.');
    }
    if (!process.env.DISPLAY) throw new Error('Run window sharing from the workstation graphical session with DISPLAY configured.');
  }
  const require = createRequire(import.meta.url);
  let executable: string;
  try { executable = require('electron'); }
  catch { throw new Error('Install the desktop runtime with npm exec install-electron'); }
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(executable, [fileURLToPath(new URL('../../dist/desktop/main.js', import.meta.url)), mode, windowId ?? ''], {
    stdio: ['pipe', 'pipe', 'pipe'], env, windowsHide: true,
  });
  const lines = createInterface({ input: child.stdout });
  child.stdin.on('error', () => {});
  let diagnostics = '';
  let failure: Error | undefined;
  let latest: WindowFrame | undefined;
  let windows: WindowInfo[] | undefined;
  child.stderr.on('data', chunk => { diagnostics = (diagnostics + chunk).slice(-1000); });
  lines.on('line', line => {
    if (!line.startsWith('REMOTE_CODE:')) return;
    try {
      const message: DesktopMessage = JSON.parse(line.slice('REMOTE_CODE:'.length));
      if (message.type === 'error') failure = new Error(message.error);
      if (message.type === 'frame') latest = message;
      if (message.type === 'windows') windows = message.windows;
    } catch { failure = new Error('The desktop helper sent an invalid message'); }
  });
  child.on('error', error => { failure = error; });
  child.on('close', code => {
    if (!windows && !failure) failure = new Error(`Desktop helper stopped (${code}). ${diagnostics}`);
  });
  return {
    read() { if (failure) throw failure; return { windows, frame: latest }; },
    close() { child.stdin.end(); child.kill(); lines.close(); },
  };
}
