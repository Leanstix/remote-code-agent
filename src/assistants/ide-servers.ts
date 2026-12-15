import { readdir, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { CodexConnection } from './rpc.js';

export const codexServerDirectory = () => process.env.REMOTE_CODE_CODEX_REGISTRY
  ?? join(process.env.CODEX_HOME ?? join(homedir(), '.codex'), 'remote-code', 'servers');

// The first Codex running for a VS Code window that suits.
async function ideServer(suits: (connection: CodexConnection) => Promise<boolean>) {
  if (process.env.REMOTE_CODE_CODEX_URL) return;
  const directory = codexServerDirectory();
  for (const name of await readdir(directory).catch(() => [])) {
    if (!name.endsWith('.json')) continue;
    let connection: CodexConnection | undefined;
    try {
      const record = JSON.parse(await readFile(join(directory, name), 'utf8'));
      if (typeof record.socket !== 'string' || !record.socket.startsWith('/')) continue;
      process.kill(record.pid, 0);
      connection = await new CodexConnection('ws+unix://' + record.socket + ':/').open();
      if (await suits(connection)) return connection;
    } catch {}
    connection?.close();
  }
}

// Every Codex on a computer reads the same saved conversations, so one in VS Code can stand in for the background service.
export async function connectCodex(): Promise<CodexConnection> {
  try { return await new CodexConnection().open(); }
  catch (error) {
    const connection = await ideServer(async () => true);
    if (connection) return connection;
    if (process.env.REMOTE_CODE_CODEX_URL || !['ENOENT', 'ECONNREFUSED'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
    throw new Error('Codex is not running. Open Codex in VS Code, or run: codex app-server daemon start');
  }
}

export async function connectCodexSession(threadId: string): Promise<CodexConnection> {
  const owner = threadId === 'new' ? undefined : await ideServer(async connection => (await connection.call('thread/loaded/list', {})).data.includes(threadId));
  return owner ?? connectCodex();
}
