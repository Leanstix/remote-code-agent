import { test } from 'node:test';
import assert from 'node:assert/strict';
import { listCodexSessions } from '../src/assistants/codex.js';
import type { CodexConnection } from '../src/assistants/rpc.js';

test('Codex discovers all project conversations across pages and filters foreign directories', async () => {
  const calls: any[] = [];
  const kenkeputa = resolve('Kenkeputa'), xeta = resolve('Xeta'), zuimi = resolve('Zuimi');
  let closed = 0;
  const connect = async () => ({
    async call(method: string, params: any) {
      assert.equal(method, 'thread/list');
      calls.push(params);
      return params.cursor ? { data: [{ id: 'a', cwd: kenkeputa }, { id: 'c', cwd: zuimi }, { id: 'd', cwd: 'relative' }] }
        : { data: [{ id: 'a', cwd: kenkeputa }, { id: 'b', cwd: xeta }, { id: 'missing' }], nextCursor: 'more' };
    },
    close() { closed++; },
  } as unknown as CodexConnection);
  assert.deepEqual((await listCodexSessions(undefined, connect)).map(session => [session.id, session.cwd]), [['a', kenkeputa], ['b', xeta], ['c', zuimi]]);
  assert.deepEqual((await listCodexSessions(zuimi, connect)).map(session => session.id), ['c']);
  assert.ok(calls.some(params => params.cursor === 'more' && params.cwd === zuimi));
  assert.equal(closed, 2);
});

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { listAllClaudeSessions, listClaudeSessions } from '../src/assistants/claude.js';
import { projectDirectory } from '../src/assistants/claude-transcript.js';

test('Claude uses exact recorded projects, including colliding encoded directory names', async t => {
  const root = await mkdtemp(join(tmpdir(), 'remote-code-projects-')), previous = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = root;
  t.after(async () => { if (previous === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = previous; await rm(root, { recursive: true, force: true }); });
  const paths = [resolve(root, 'work/a-b'), resolve(root, 'work/a/b'), resolve(root, 'work/zuimi')];
  for (const [index, cwd] of paths.entries()) {
    const directory = projectDirectory(cwd);
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, `abc-${index}.jsonl`), JSON.stringify({ type: 'user', cwd, message: { content: cwd } }) + '\n');
  }
  await writeFile(join(projectDirectory(paths[0]), 'bad.jsonl'), JSON.stringify({ type: 'user', message: { content: 'unknown project' } }));
  await writeFile(join(projectDirectory(paths[0]), 'def.jsonl'), JSON.stringify({ type: 'user', cwd: resolve(root, 'other'), message: { content: 'wrong directory' } }));
  const found = await listAllClaudeSessions();
  assert.deepEqual(found.map(session => session.cwd).sort(), paths.sort());
  assert.equal(found.find(session => session.id === 'abc-1')?.cwd, resolve(root, 'work/a/b'));
  assert.ok(!(await listClaudeSessions(resolve(root, 'work/a-b'))).some(session => session.id === 'abc-1'));
});
