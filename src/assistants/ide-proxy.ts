import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { mkdir, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import WebSocket from 'ws';
import { codexServerDirectory } from './ide-servers.js';

// VS Code keeps its normal JSONL transport. Both it and Remote Code connect to
// the same Codex process through its native WebSocket-over-Unix transport.
export async function runIdeProxy(executable: string, args: string[]) {
  if (!args.includes('app-server') || args.includes('--help') || args.includes('--version')) {
    const child = spawn(executable, args, { stdio: 'inherit' });
    child.once('error', error => { console.error(error.message); process.exitCode = 1; });
    child.once('close', code => { process.exitCode = code ?? 1; });
    return;
  }
  if (args.includes('--listen') || args.includes('--stdio')) throw new Error('The IDE bridge expects the normal Codex stdio startup arguments.');
  const directory = await mkdtemp(join(tmpdir(), 'remote-code-codex-'));
  const socketPath = join(directory, 'server.sock');
  const registry = codexServerDirectory();
  const record = join(registry, process.pid + '.json');
  let socket: WebSocket | undefined;
  const child = spawn(executable, [...args, '--listen', 'unix://' + socketPath], { stdio: ['ignore', 'ignore', 'pipe'] });
  child.stderr.pipe(process.stderr);
  let failure: Error | undefined;
  let exited = false;
  child.on('error', error => { failure = error; });
  child.on('exit', () => { exited = true; socket?.close(); });
  const stop = () => { child.kill(); socket?.close(); };
  process.once('SIGTERM', stop); process.once('SIGINT', stop);
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
  const queued: string[] = [];
  lines.on('line', line => {
    if (socket?.readyState === WebSocket.OPEN) socket.send(line);
    else if (queued.length < 500) queued.push(line);
    else stop();
  });
  lines.once('close', stop);
  try {
    for (let attempt = 0; attempt < 150; attempt++) {
      if (failure) throw failure;
      if (exited) throw new Error('Codex stopped before opening its shared connection.');
      try {
        socket = await new Promise<WebSocket>((resolve, reject) => {
          const candidate = new WebSocket('ws+unix://' + socketPath + ':/', { handshakeTimeout: 500 });
          candidate.once('open', () => { candidate.removeAllListeners('error'); candidate.on('error', stop); resolve(candidate); });
          candidate.once('error', error => { candidate.terminate(); reject(error); });
        });
        break;
      } catch { await setTimeout(100); }
    }
    if (!socket) throw new Error('Codex did not open its shared connection in time.');
    await mkdir(registry, { recursive: true, mode: 0o700 });
    await writeFile(record, JSON.stringify({ pid: child.pid, socket: socketPath }), { mode: 0o600 });
    socket.on('message', raw => {
      if (!process.stdout.write(String(raw) + '\n')) socket?.pause();
    });
    process.stdout.on('drain', () => socket?.resume());
    for (const line of queued) socket.send(line);
    await new Promise<void>(resolve => {
      if (socket!.readyState === WebSocket.CLOSED) resolve();
      else socket!.once('close', () => resolve());
    });
  } finally {
    stop(); lines.close();
    process.removeListener('SIGTERM', stop); process.removeListener('SIGINT', stop);
    await rm(record, { force: true });
    await rm(directory, { recursive: true, force: true });
  }
}
