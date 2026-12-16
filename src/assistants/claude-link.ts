import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createConnection, type Socket } from 'node:net';
import { join } from 'node:path';
import { claudeDirectory } from './claude-transcript.js';
import { eachLine } from './lines.js';

// Where the wrapper around a Claude Code in VS Code says how to reach it.
export const claudeBridgeRecord = (pid: number) => join(claudeDirectory(), 'remote-code', 'open', pid + '.json');
export async function claudeBridgeSocket(pid: number): Promise<string | undefined> {
  try {
    const { socket } = JSON.parse(await readFile(claudeBridgeRecord(pid), 'utf8'));
    return typeof socket === 'string' && socket.startsWith('/') ? socket : undefined;
  } catch { return; }
}

// The way into a Claude Code that VS Code started.
export class ClaudeLink {
  waiting = new Map<string, any>();
  closed = false;
  private pending = new Map<string, { resolve(): void; reject(error: Error): void }>();
  private constructor(readonly path: string, private socket: Socket) {
    socket.on('error', () => {});
    socket.on('close', () => {
      this.closed = true; this.waiting.clear();
      for (const item of this.pending.values()) item.reject(new Error('VS Code closed this conversation. Check it before sending again.'));
      this.pending.clear();
    });
  }
  // Ready once it is known what the conversation is waiting for.
  static async open(path: string) {
    const socket = createConnection(path), link = new ClaudeLink(path, socket);
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => { socket.destroy(); reject(new Error('VS Code did not answer.')); }, 3000);
      socket.once('close', () => { clearTimeout(timer); reject(new Error('This conversation cannot be reached.')); });
      eachLine(socket, line => {
        const message = JSON.parse(line.toString('utf8'));
        if (message.waiting) { link.waiting = new Map(message.waiting); clearTimeout(timer); resolve(); return; }
        const item = link.pending.get(message.id);
        link.pending.delete(message.id);
        if (message.error) item?.reject(new Error(message.error)); else item?.resolve();
      });
    });
    return link;
  }
  private ask(request: object) {
    if (this.closed) return Promise.reject(new Error('VS Code closed this conversation.'));
    const id = randomUUID();
    return new Promise<void>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.socket.write(JSON.stringify({ ...request, id }) + '\n');
    });
  }
  send(text: string, uuid: string) { return this.ask({ type: 'send', text, uuid }); }
  stop() { return this.ask({ type: 'stop' }); }
  decide(request: string, response: object) { return this.ask({ type: 'decide', request, response }); }
  close() { this.socket.destroy(); }
}
