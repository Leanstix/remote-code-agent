import { cp, mkdir } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execute = promisify(execFile);
export const extensionId = 'remote-code@remotecode.dev';
export const isGnome = (env = process.env) => /(^|:)GNOME(:|$)/i.test(env.XDG_CURRENT_DESKTOP ?? '');

export async function listGnomeWindows(): Promise<{ id: string; name: string }[]> {
  if (!isGnome()) throw new Error('AI chat window sharing on Wayland requires GNOME.');
  try {
    const helper = fileURLToPath(new URL('../scripts/wayland/main.py', import.meta.url));
    const { stdout } = await execute(process.env.REMOTE_CODE_PYTHON ?? '/usr/bin/python3', ['-B', helper, '--list-windows'], { timeout: 5000 });
    return JSON.parse(stdout).map(({ id, title }: { id: number; title: string }) => ({ id: `gnome:${id}`, name: title }));
  } catch {
    throw new Error('Run remote-code setup on the GNOME desktop, then sign out and back in to enable AI chat window sharing.');
  }
}

// Wayland hides windows from each other, so only GNOME itself can bring the shared one to the front.
export async function setupGnome(run: (file: string, args: string[]) => Promise<{ stdout: string }> = execute) {
  if (process.platform !== 'linux' || !isGnome()) throw new Error('Only GNOME on Linux needs this step. Run it on that desktop.');
  const target = join(process.env.XDG_DATA_HOME || join(homedir(), '.local/share'), 'gnome-shell/extensions', extensionId);
  await mkdir(target, { recursive: true });
  await cp(fileURLToPath(new URL('../scripts/gnome', import.meta.url)), target, { recursive: true });
  // A running GNOME does not know a new add-on yet, so add it to the enabled list directly.
  const { stdout } = await run('gsettings', ['get', 'org.gnome.shell', 'enabled-extensions']);
  const enabled = [...stdout.matchAll(/'([^']+)'/g)].map(match => match[1]);
  if (!enabled.includes(extensionId)) {
    await run('gsettings', ['set', 'org.gnome.shell', 'enabled-extensions', `[${[...enabled, extensionId].map(id => `'${id}'`).join(', ')}]`]);
  }
  return target;
}
