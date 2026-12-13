import { cp, mkdir } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execute = promisify(execFile);
export const extensionId = 'remote-code@remotecode.dev';
export const isGnome = (env = process.env) => /(^|:)GNOME(:|$)/i.test(env.XDG_CURRENT_DESKTOP ?? '');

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
