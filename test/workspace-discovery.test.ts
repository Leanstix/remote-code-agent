import { test } from 'node:test';
import assert from 'node:assert/strict';
import { listCodexSessions } from '../src/assistants/codex.js';
import type { CodexConnection } from '../src/assistants/rpc.js';

test('Codex discovers all project conversations across pages and filters foreign directories', async () => {
  const calls: any[] = [];
  let closed = 0;
  const connect = async () => ({
    async call(method: string, params: any) {
      assert.equal(method, 'thread/list');
      calls.push(params);
      return params.cursor ? { data: [{ id: 'a', cwd: '/Kenkeputa' }, { id: 'c', cwd: '/Zuimi' }, { id: 'd', cwd: 'relative' }] }
        : { data: [{ id: 'a', cwd: '/Kenkeputa' }, { id: 'b', cwd: '/Xeta' }, { id: 'missing' }], nextCursor: 'more' };
    },
    close() { closed++; },
  } as unknown as CodexConnection);
  assert.deepEqual((await listCodexSessions(undefined, connect)).map(session => [session.id, session.cwd]), [['a', '/Kenkeputa'], ['b', '/Xeta'], ['c', '/Zuimi']]);
  assert.deepEqual((await listCodexSessions('/Zuimi', connect)).map(session => session.id), ['c']);
  assert.ok(calls.some(params => params.cursor === 'more' && params.cwd === '/Zuimi'));
  assert.equal(closed, 2);
});
