import WebSocket from 'ws';
import { homedir } from 'node:os';
import { join } from 'node:path';

type Message = { id?: number | string; method?: string; params?: any; result?: any; error?: { message: string } };
export class CodexConnection {
  private socket: WebSocket;
  private counter = 0;
  private pending = new Map<number, { resolve(value: any): void; reject(error: Error): void; timer: ReturnType<typeof setTimeout> }>();
  onMessage: (message: Message) => void = () => {};
  private failure?: Error;
  constructor(url = process.env.REMOTE_CODE_CODEX_URL ?? 'ws+unix://' + join(process.env.CODEX_HOME ?? join(homedir(), '.codex'), 'app-server-control/app-server-control.sock') + ':/') {
    this.socket = new WebSocket(url, { maxPayload: 32 * 1024 * 1024, handshakeTimeout: 5000 });
    this.socket.on('error', error => this.fail(error));
    this.socket.on('close', () => this.fail(new Error('Codex disconnected. Check the local Codex app-server before sharing again.')));
    this.socket.on('message', raw => {
      try {
        const message: Message = JSON.parse(String(raw));
        const waiting = typeof message.id === 'number' && !message.method ? this.pending.get(message.id) : undefined;
        if (waiting) {
          clearTimeout(waiting.timer); this.pending.delete(message.id as number);
          if (message.error) waiting.reject(new Error(message.error.message)); else waiting.resolve(message.result);
        } else this.onMessage(message);
      } catch { this.fail(new Error('Codex sent an invalid response.')); }
    });
  }
  private fail(error: Error) {
    this.failure = error;
    for (const item of this.pending.values()) { clearTimeout(item.timer); item.reject(error); }
    this.pending.clear();
  }
  async open() {
    if (this.socket.readyState !== WebSocket.OPEN) await new Promise<void>((resolve, reject) => {
      if (this.failure) { reject(this.failure); return; }
      const opened = () => { cleanup(); resolve(); };
      const failed = (error: Error) => { cleanup(); reject(error); };
      const cleanup = () => { this.socket.off('open', opened); this.socket.off('error', failed); };
      this.socket.once('open', opened); this.socket.once('error', failed);
    });
    await this.call('initialize', { clientInfo: { name: 'remote_code', title: 'Remote Code', version: '0.3.0' }, capabilities: { experimentalApi: true } });
    this.socket.send(JSON.stringify({ method: 'initialized' }));
    return this;
  }
  call(method: string, params: object): Promise<any> {
    if (this.failure) return Promise.reject(this.failure);
    const id = ++this.counter;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error('Codex response timed out. Check the conversation before resending.')); }, 20_000);
      this.pending.set(id, { resolve, reject, timer });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }
  answer(id: number | string, result: object) {
    if (this.failure) throw this.failure;
    this.socket.send(JSON.stringify({ id, result }));
  }
  close() { this.fail(new Error('AI sharing stopped.')); this.socket.close(); }
}
