import type { DesktopControls } from './input.js';

export async function windowControls(id: string): Promise<DesktopControls> {
  if (process.platform === 'win32') return (await import('./windows-input.js')).windowsInput(id);
  if (process.platform === 'darwin') return (await import('./macos-input.js')).macosInput(id);
  return (await import('./x11-input.js')).x11Input(id);
}
