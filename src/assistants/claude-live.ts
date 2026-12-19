import { readdir, readFile } from 'node:fs/promises';
import { isAbsolute, join, normalize } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { claudeBridgeSocket } from './claude-link.js';
import { claudeDirectory } from './claude-transcript.js';

// With a socket, VS Code started it through our wrapper and it takes replies from here.
export type LiveClaude = { sessionId: string; status: 'working' | 'ready'; openIn: string; socket?: string };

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

// Read while Claude Code is writing it, a record is cut short. Taking that for a closed conversation would start a second Claude Code.
async function readRecord(path: string) {
  try { return JSON.parse(await readFile(path, 'utf8')); }
  catch { await setTimeout(20); return JSON.parse(await readFile(path, 'utf8')); }
}

// Every running Claude Code records which conversation it has open and whether it is busy.
// Versions that do not are simply not seen here.
export async function claudeProcesses(cwd?: string) {
  const directory = join(claudeDirectory(), 'sessions'), live = new Map<string, LiveClaude & { cwd: string }>();
  for (const name of await readdir(directory).catch(() => [])) {
    const pid = Number(/^(\d+)\.json$/.exec(name)?.[1]);
    // Closed ones leave their records behind, often hundreds, so those are passed over without reading them.
    if (!pid || own.has(pid) || !exists(pid)) continue;
    try {
      const record = await readRecord(join(directory, name));
      if (typeof record.cwd !== 'string' || !isAbsolute(record.cwd) || (cwd && normalize(record.cwd) !== normalize(cwd)) || typeof record.sessionId !== 'string' || !await same(pid, record.procStart)) continue;
      const project = normalize(record.cwd), key = JSON.stringify([project, record.sessionId]);
      const status = record.status === 'busy' ? 'working' : 'ready';
      if (live.get(key)?.status === 'working') continue;
      const socket = await claudeBridgeSocket(pid);
      live.set(key, { cwd: project, sessionId: record.sessionId, status, openIn: record.entrypoint === 'claude-vscode' ? 'VS Code' : record.entrypoint === 'cli' ? 'a terminal' : 'another app', ...(socket ? { socket } : {}) });
    } catch {}
  }
  return live;
}

export async function liveClaude(cwd: string) {
  return new Map([...await claudeProcesses(cwd)].map(([, { cwd: _, ...session }]) => [session.sessionId, session]));
}
