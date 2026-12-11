import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';

export type Config = { server: string; token: string; device: { id: string; name: string } };
export const configPath = () => process.env.REMOTE_CODE_CONFIG ?? join(homedir(), '.remote-code', 'device.json');

export function serverUrl(value: string) {
  const url = new URL(value);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.username || url.password || url.search || url.hash || url.pathname !== '/') throw new Error('Use a server origin');
  if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) {
    throw new Error('Use HTTPS for remote servers. HTTP is supported on localhost for development.');
  }
  return url.origin;
}

export async function saveConfig(config: Config) {
  const path = configPath();
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = `${path}.${randomUUID()}.tmp`;
  await writeFile(temporary, JSON.stringify(config), { mode: 0o600, flag: 'wx' });
  await rename(temporary, path);
}

export async function loadConfig(): Promise<Config> {
  try {
    const value = JSON.parse(await readFile(configPath(), 'utf8'));
    const bounded = (item: unknown, max: number) => typeof item === 'string' && !!item.trim() && item.length <= max;
    if (!value || typeof value.server !== 'string' || !bounded(value.token, 256)
      || !/^[A-Za-z0-9_-]+$/.test(value.token) || !bounded(value.device?.id, 100) || !bounded(value.device?.name, 80)) {
      throw new Error('Invalid saved credentials');
    }
    serverUrl(value.server);
    return value;
  }
  catch { throw new Error('Pair this workstation first with remote-code pair --server <origin>'); }
}
