import { readdir, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { CodexConnection } from './rpc.js';

export const codexServerDirectory = () => process.env.REMOTE_CODE_CODEX_REGISTRY
  ?? join(process.env.CODEX_HOME ?? join(homedir(), '.codex'), 'remote-code', 'servers');

export async function connectCodexSession(threadId: string): Promise<CodexConnection> {
  if (threadId !== 'new' && !process.env.REMOTE_CODE_CODEX_URL) {
    const directory = codexServerDirectory();
    for (const name of await readdir(directory).catch(() => [])) {
      if (!name.endsWith('.json')) continue;
      let connection: CodexConnection | undefined;
      try {
        const record = JSON.parse(await readFile(join(directory, name), 'utf8'));
        if (typeof record.socket !== 'string' || !record.socket.startsWith('/')) continue;
        process.kill(record.pid, 0);
        connection = await new CodexConnection('ws+unix://' + record.socket + ':/').open();
        const loaded = await connection.call('thread/loaded/list', {});
        if (loaded.data.includes(threadId)) return connection;
      } catch {}
      connection?.close();
    }
  }
  return new CodexConnection().open();
}
