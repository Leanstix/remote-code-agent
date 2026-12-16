import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { WebSocketServer } from 'ws';
import { connectCodexSession } from '../src/assistants/ide-servers.js';
import { listCodexSessions } from '../src/assistants/codex.js';

async function home(t: TestContext) {
  // The temporary folder of macOS is so long that a socket in here would go over the limit for its path.
  const root = await mkdtemp('/tmp/rc-codex-'), before = { CODEX_HOME: process.env.CODEX_HOME, REMOTE_CODE_CODEX_URL: process.env.REMOTE_CODE_CODEX_URL };
  process.env.CODEX_HOME = root; delete process.env.REMOTE_CODE_CODEX_URL;
  const closing: (() => void)[] = [];
  t.after(async () => {
    for (const close of closing) close();
    for (const [name, value] of Object.entries(before)) if (value === undefined) delete process.env[name]; else process.env[name] = value;
    await rm(root, { recursive: true, force: true });
  });
  return {
    root,
    async codex(path: string, threads: object[], loaded: string[] = []) {
      await mkdir(dirname(path), { recursive: true });
      const http = createServer(), server = new WebSocketServer({ server: http }), calls: any[] = [];
      server.on('connection', socket => socket.on('message', raw => {
        const { id, method, params } = JSON.parse(String(raw)); calls.push([method, params]);
        if (id !== undefined) socket.send(JSON.stringify({ id, result: method === 'thread/list' ? { data: threads } : method === 'thread/loaded/list' ? { data: loaded } : {} }));
      }));
      http.listen(path); await once(http, 'listening');
      closing.push(() => { for (const client of server.clients) client.terminate(); http.close(); });
      return calls;
    },
    // What the wrapper around the Codex in VS Code leaves behind for us.
    async record(name: string, value: object) { const directory = join(root, 'remote-code/servers'); await mkdir(directory, { recursive: true }); await writeFile(join(directory, name + '.json'), JSON.stringify(value)); },
  };
}
const skip = process.platform === 'win32';

test('CODEX-SERVERS conversations are listed and opened through VS Code while the background service is off', { skip }, async t => {
  const f = await home(t), socket = join(f.root, 'ide.sock');
  const calls = await f.codex(socket, [{ id: 'old', name: 'Old task', cwd: '/shop', updatedAt: 100, status: { type: 'notLoaded' } }, { id: 'new', preview: 'New task', cwd: '/shop', updatedAt: 200 }, { id: 'now', name: 'Running task', cwd: '/shop', updatedAt: 50, status: { type: 'active', activeFlags: [] } }]);
  await f.record('1', { pid: process.pid, socket: join(f.root, 'gone.sock') }); await f.record('2', { pid: process.pid, socket });
  assert.deepEqual((await listCodexSessions('/shop')).map(({ name, updated, status }) => [name, updated, status]), [['Running task', 50_000, 'working'], ['New task', 200_000, undefined], ['Old task', 100_000, undefined]]);
  assert.equal(calls.find(([method]) => method === 'thread/list')[1].cwd, '/shop');
  for (const thread of ['old', 'new']) { const rpc = await connectCodexSession(thread); assert.deepEqual(await rpc.call('anything', {}), {}); rpc.close(); }
});

test('CODEX-SERVERS the background service is preferred, except for a conversation VS Code has loaded', { skip }, async t => {
  const f = await home(t), ide = join(f.root, 'ide.sock');
  const service = await f.codex(join(f.root, 'app-server-control/app-server-control.sock'), [{ id: 'a', name: 'From the service', cwd: '/shop' }]);
  const editor = await f.codex(ide, [], ['loaded']); await f.record('1', { pid: process.pid, socket: ide });
  assert.equal((await listCodexSessions('/shop'))[0].name, 'From the service'); assert.equal(editor.length, 0);
  const rpc = await connectCodexSession('loaded'); await rpc.call('anything', {}); rpc.close();
  assert.ok(editor.some(([method]) => method === 'anything')); assert.ok(!service.some(([method]) => method === 'anything'));
});

test('CODEX-SERVERS with no Codex running, it says how to start one', { skip }, async t => {
  await home(t);
  await assert.rejects(listCodexSessions('/shop'), /Codex is not running\. Open Codex in VS Code, or run: codex app-server daemon start/);
});
