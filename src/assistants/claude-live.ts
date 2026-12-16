import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { claudeDirectory } from './claude-transcript.js';

export type LiveClaude = { sessionId: string; status: 'working' | 'ready'; openIn: string };

// The Claude Code processes this agent started. They are its own conversations, not someone else's.
const own = new Set<number>();
export const ownClaude = { add: (pid?: number) => { if (pid) own.add(pid); }, remove: (pid?: number) => { if (pid) own.delete(pid); } };

function exists(pid: number) {
  try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code === 'EPERM'; }
}
// A number is used again after its process ends, so a leftover record could point at anything. Linux says when a process started.
async function same(pid: number, started: unknown) {
  if (process.platform !== 'linux' || typeof started !== 'string') return true;
  const stat = await readFile(`/proc/${pid}/stat`, 'utf8').catch(() => '');
  return !stat || stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19] === started;
}

// Every running Claude Code records which conversation it has open and whether it is busy.
// Versions that do not are simply not seen here.
export async function liveClaude(cwd: string) {
  const directory = join(claudeDirectory(), 'sessions'), live = new Map<string, LiveClaude>();
  for (const name of await readdir(directory).catch(() => [])) {
    const pid = Number(/^(\d+)\.json$/.exec(name)?.[1]);
    // Closed ones leave their records behind, often hundreds, so those are passed over without reading them.
    if (!pid || own.has(pid) || !exists(pid)) continue;
    try {
      const record = JSON.parse(await readFile(join(directory, name), 'utf8'));
      if (record.cwd !== cwd || typeof record.sessionId !== 'string' || !await same(pid, record.procStart)) continue;
      const status = record.status === 'busy' ? 'working' : 'ready';
      if (live.get(record.sessionId)?.status === 'working') continue;
      live.set(record.sessionId, { sessionId: record.sessionId, status, openIn: record.entrypoint === 'claude-vscode' ? 'VS Code' : record.entrypoint === 'cli' ? 'a terminal' : 'another app' });
    } catch {}
  }
  return live;
}
