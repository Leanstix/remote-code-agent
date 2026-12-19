import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { aiWorkspaces } from '../src/assistants/workspaces.js';
import type { Provider, Session } from '../src/assistants/workspace.js';
import type { SharedSource } from '../src/source.js';

const send = (source: SharedSource, text: string) => source.input({ type: 'input', text, enter: true });
test('a single share discovers projects, isolates conversations and continues discovering while it runs', async () => {
  const projects = ['work/Kenkeputa', 'work/Xeta', 'personal/Zuimi', 'other/Zuimi'].map(path => resolve(path));
  const opened: { cwd: string; id: string; input: string[]; closed: boolean }[] = [];
  let located: (Session & { cwd: string })[] = projects.slice(0, 3).map((cwd, i) => ({ cwd, provider: 'codex', id: 'codex-' + i, name: 'Codex task ' + i }));
  located.push({ cwd: projects[1], provider: 'claude', id: 'claude-xeta', name: 'Claude task' });
  const share = aiWorkspaces([projects[0], projects[0] + '/'], {
    async discover(provider) { return located.filter(session => session.provider === provider); },
    async open(provider: Provider, id: string, cwd: string) {
      const record = { cwd, id, input: [] as string[], closed: false };
      opened.push(record);
      return { info: { id: 'source-' + opened.length, kind: 'chat', name: id, interactive: true, provider, sessionId: id },
        async capture() { return undefined; }, async input(message) { record.input.push(message.text!); }, async close() { record.closed = true; } };
    },
  });
  try {
    await share.refresh();
    const sources = () => share.collections().flatMap(collection => collection.sources());
    const managers = () => sources().filter(source => source.info.aiWorkspace);
    assert.equal(managers().length, 3);
    const [kenkeputa, xeta, zuimi] = managers();
    const catalog = async (manager: SharedSource) => (await manager.capture())!.sessions;
    assert.deepEqual(await catalog(kenkeputa), [{ provider: 'codex', id: 'codex-0', name: 'Codex task 0', status: undefined, openIn: undefined }]);
    assert.deepEqual((await catalog(xeta) as Session[]).map(session => session.id), ['codex-1', 'claude-xeta']);
    assert.deepEqual((await catalog(zuimi) as Session[]).map(session => session.id), ['codex-2']);
    await assert.rejects(send(kenkeputa, '/open claude claude-xeta'), /not in this shared project/);
    const a = await send(kenkeputa, '/open codex codex-0'), b = await send(xeta, '/open claude claude-xeta');
    const childA = sources().find(source => source.info.id === a!.openedSourceId)!, childB = sources().find(source => source.info.id === b!.openedSourceId)!;
    assert.equal(childA.info.workspaceId, kenkeputa.info.id);
    assert.equal(childB.info.workspaceId, xeta.info.id);
    await send(childA, 'Kenkeputa only'); await send(childB, 'Xeta only');
    assert.deepEqual(opened.map(record => [record.cwd, record.input]), [[projects[0], ['Kenkeputa only']], [projects[1], ['Xeta only']]]);
    await assert.rejects(send(kenkeputa, '/close ' + childB.info.id), /already closed/);
    await send(kenkeputa, '/close ' + childA.info.id); assert.equal(opened[0].closed, true); assert.equal(opened[1].closed, false);
    located = [...located, { cwd: projects[3], provider: 'claude', id: 'claude-zuimi', name: 'Other project' }];
    await share.refresh(true);
    assert.equal(managers().length, 4);
    assert.equal(managers()[2].info.id, zuimi.info.id);
    assert.notEqual(managers()[2].info.name, managers()[3].info.name);
    assert.deepEqual((await catalog(managers()[3]) as Session[]).map(session => session.id), ['claude-zuimi']);
  } finally { await share.close(); }
  assert.ok(opened.every(record => record.closed));
});

test('discovery has no dependency on the foreground VS Code window and shards project groups within relay bounds', async () => {
  let finish = () => {};
  const share = aiWorkspaces([], {
    async discover(provider) {
      if (provider === 'codex') { await new Promise<void>(resolve => { finish = resolve; }); throw new Error('offline'); }
      return Array.from({ length: 17 }, (_, i) => ({ cwd: resolve('project', String(i)), name: 'Task', id: 'claude-' + i, provider }));
    },
    async open() { throw new Error('Unused'); },
  }, () => {}, () => {});
  const discovery = share.refresh();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(share.collections().map(collection => collection.sources().length), [8, 8, 1]);
  finish(); await discovery; await share.close();
});
