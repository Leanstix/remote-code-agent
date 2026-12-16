import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createServer, type Socket } from 'node:net';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { constants, tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { claudeBridgeRecord } from './claude-link.js';
import { eachLine } from './lines.js';

// Waits while the reader is behind. The rest of a chunk still arrives then, and must not wait a second time.
function pass(line: Buffer, from: Readable, to: Writable) {
  if (to.write(line) || from.isPaused()) return;
  from.pause(); to.once('drain', () => from.resume());
}

// Stands between VS Code and the Claude Code it starts. Both keep talking as they always do, and Remote Code can
// add a message, an answer or a stop to the same Claude Code, so there is never a second one on a conversation.
export async function runClaudeBridge(executable: string, args: string[]) {
  const child = spawn(executable, args, { stdio: ['pipe', 'pipe', 'inherit'] });
  const waiting = new Map<string, object>(), answered = new Set<string>(), ours = new Set<string>(), peers = new Set<Socket>();
  const toClaude = (value: object) => child.stdin.write(JSON.stringify(value) + '\n');
  const state = () => JSON.stringify({ waiting: [...waiting] }) + '\n';
  const announce = () => { for (const peer of peers) peer.write(state()); };
  // Only these lines matter here. Everything else passes without being read.
  const control = (line: Buffer) => {
    if (!line.includes('"control_')) return;
    try { return JSON.parse(line.toString('utf8')); } catch { return; }
  };

  child.stdin.on('error', () => {}); process.stdout.on('error', () => child.kill());
  // Whole lines only, so that a message from a phone never lands in the middle of one from VS Code.
  eachLine(process.stdin, line => {
    const message = control(line), id = message?.type === 'control_response' && message.response?.request_id;
    // VS Code still answers a question that was taken away from it. Claude Code has its answer already.
    if (id && answered.delete(id)) return;
    if (id && waiting.delete(id)) announce();
    pass(line, process.stdin, child.stdin);
  });
  process.stdin.on('end', () => child.stdin.end());
  eachLine(child.stdout, line => {
    const message = control(line);
    if (message?.type === 'control_response' && ours.delete(message.response?.request_id)) return;
    if (message?.type === 'control_request' && message.request?.subtype === 'can_use_tool') { waiting.set(message.request_id, message.request); announce(); }
    if (message?.type === 'control_cancel_request' && waiting.delete(message.request_id)) announce();
    pass(line, child.stdout, process.stdout);
  });

  function act(request: any) {
    if (request.type === 'send' && typeof request.text === 'string' && typeof request.uuid === 'string') {
      toClaude({ type: 'user', uuid: request.uuid, session_id: '', message: { role: 'user', content: request.text }, parent_tool_use_id: null });
    } else if (request.type === 'stop') {
      const id = randomUUID(); ours.add(id);
      toClaude({ type: 'control_request', request_id: id, request: { subtype: 'interrupt' } });
    } else if (request.type === 'decide' && request.response && typeof request.request === 'string') {
      if (!waiting.delete(request.request)) throw new Error('That request is no longer pending.');
      answered.add(request.request);
      toClaude({ type: 'control_response', response: { subtype: 'success', request_id: request.request, response: request.response } });
      // VS Code takes its own question away.
      process.stdout.write(JSON.stringify({ type: 'control_cancel_request', request_id: request.request }) + '\n');
      announce();
    } else throw new Error('Unknown request.');
  }
  const server = createServer(peer => {
    peers.add(peer); peer.on('error', () => {}); peer.on('close', () => peers.delete(peer));
    peer.write(state());
    eachLine(peer, line => {
      let id: unknown;
      try { const request = JSON.parse(line.toString('utf8')); id = request.id; act(request); peer.write(JSON.stringify({ id }) + '\n'); }
      catch (error) { peer.write(JSON.stringify({ id, error: (error as Error).message }) + '\n'); }
    });
  });

  const ended = new Promise<number>(resolve => {
    child.once('error', error => { console.error(error.message); resolve(1); });
    child.once('close', (code, signal) => resolve(code ?? 128 + (signal ? constants.signals[signal] : 0)));
  });
  for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) process.on(signal, () => child.kill(signal));
  let directory: string | undefined, record: string | undefined;
  try {
    if (child.pid) {
      directory = await mkdtemp(join(tmpdir(), 'remote-code-claude-'));
      const path = join(directory, 'claude.sock');
      await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(path, resolve); });
      record = claudeBridgeRecord(child.pid);
      await mkdir(join(record, '..'), { recursive: true, mode: 0o700 });
      await writeFile(record, JSON.stringify({ socket: path }), { mode: 0o600 });
    }
  } catch (error) { console.error('Remote Code cannot reach this conversation: ' + (error as Error).message); }
  const code = await ended;
  for (const peer of peers) peer.destroy();
  server.close();
  if (record) await rm(record, { force: true });
  if (directory) await rm(directory, { recursive: true, force: true });
  // What VS Code has not read yet still has to reach it.
  process.stdout.write('', () => process.exit(code));
}
