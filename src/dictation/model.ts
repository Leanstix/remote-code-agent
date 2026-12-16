import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, rename, rm, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { setTimeout } from 'node:timers/promises';
import { configPath } from '../config.js';

export type ModelFile = { name: string; size: number; sha256: string };
export const modelDirectory = () => process.env.REMOTE_CODE_WHISPER ?? join(dirname(configPath()), 'whisper-base');
const complete = async (path: string, size: number) => (await stat(path).catch(() => undefined))?.size === size;
const sizeOf = async (path: string) => (await stat(path).catch(() => undefined))?.size ?? 0;

// How much of the model is here, from 0 to 100. Only a complete one counts as 100.
export async function modelProgress(files: ModelFile[], directory = modelDirectory()) {
  let here = 0, whole = true;
  for (const { name, size } of files) {
    if (await complete(join(directory, name), size)) here += size;
    else { whole = false; here += Math.min(size, await sizeOf(join(directory, name + '.part'))); }
  }
  return whole ? 100 : Math.min(99, Math.floor(here / files.reduce((sum, file) => sum + file.size, 0) * 100));
}

// Goes on where an interrupted download stopped, and keeps a file only when it is exactly the expected one.
export async function downloadModel(files: ModelFile[], origin: string, started: () => void, signal: AbortSignal, directory = modelDirectory(), pause = 1000) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  for (const { name, size, sha256 } of files) {
    const path = join(directory, name), part = path + '.part';
    if (await complete(path, size)) continue;
    // Connections break and time out on ordinary networks. Only one that brings nothing several times in a row is given up.
    for (let have = await sizeOf(part), failed = 0; have < size;) {
      let refused = false;
      try {
        const response = await fetch(origin + name, { signal, ...(have ? { headers: { range: `bytes=${have}-` } } : {}) });
        refused = !response.ok && response.status < 500;
        if (!response.ok || !response.body) throw new Error(`The download was refused (${response.status}).`);
        started();
        await pipeline(response.body, createWriteStream(part, { flags: response.status === 206 ? 'a' : 'w', mode: 0o600 }), { signal });
        break;
      } catch (error) {
        const now = await sizeOf(part);
        failed = now > have ? 1 : failed + 1; have = now;
        if (refused || signal.aborted || failed > 5) throw error;
        await setTimeout(pause * failed, undefined, { signal });
      }
    }
    const hash = createHash('sha256');
    await pipeline(createReadStream(part), hash);
    if (hash.digest('hex') !== sha256) { await rm(part, { force: true }); throw new Error('The download was damaged. Try again.'); }
    await rename(part, path);
  }
}
