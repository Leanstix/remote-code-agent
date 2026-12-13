import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { WebSocketServer } from 'ws';
import { CodexConnection } from '../src/assistants/rpc.js';
import { codexSource } from '../src/assistants/codex.js';
import { shareSource } from '../src/share.js';
import { fixture } from './support/agent.js';

test('AI follow-ups reach the selected conversation, stream back as text, and leave approvals explicit', async () => {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await once(server, 'listening');
  const calls: any[] = [];
  const turns: any[] = [{ id: 'old', status: 'completed', items: [{ type: 'userMessage', content: [{ type: 'text', text: 'Original VS Code prompt' }] }, { type: 'agentMessage', text: 'Original response' }] }];
  let approve: any;
  server.on('connection', socket => socket.on('message', raw => {
    const message = JSON.parse(String(raw)); calls.push(message);
    if (!message.method) { approve = message; return; }
    if (message.id === undefined) return;
    let result: any = {};
    if (message.method === 'thread/read') result = { thread: { name: 'My conversation', turns } };
    if (message.method === 'turn/start') {
      assert.equal(message.params.threadId, 'chosen-session');
      const text = message.params.input[0].text;
      turns.push({ id: 'new-turn', status: 'completed', items: [{ type: 'userMessage', content: [{ type: 'text', text }] }, { type: 'agentMessage', text: 'Live response to ' + text }] });
      socket.send(JSON.stringify({ id: 'approval-1', method: 'item/commandExecution/requestApproval', params: { threadId: 'chosen-session', command: 'git status' } }));
    }
    socket.send(JSON.stringify({ id: message.id, result }));
  }));
  const rpc = await new CodexConnection('ws://127.0.0.1:' + (server.address() as any).port).open();
  const source = codexSource(rpc, 'chosen-session', '/tmp/project');
  const f = await fixture({ start: () => shareSource(source) });
  try {
    const peer = await f.ready();
    assert.equal(peer.sources[0].kind, 'chat');
    const history = await f.next(peer, 'screen');
    assert.match(history.text, /Original VS Code prompt[\s\S]*Original response/);
    f.send(peer, { type: 'input', requestId: 'follow', sourceId: source.info.id, text: 'Continue the task', enter: true });
    assert.equal((await f.next(peer, 'result')).ok, true);
    const response = await f.next(peer, 'screen', m => m.text.includes('Live response'));
    assert.match(response.text, /Approval approval-1/);
    assert.equal(approve, undefined);
    f.send(peer, { type: 'input', requestId: 'approve', sourceId: source.info.id, text: '/approve approval-1', enter: true });
    assert.equal((await f.next(peer, 'result')).ok, true);
    assert.deepEqual(approve, { id: 'approval-1', result: { decision: 'accept' } });
    assert.equal(calls.filter(call => call.method === 'turn/start').length, 1);
    assert.deepEqual(calls.find(call => call.method === 'thread/resume').params, { threadId: 'chosen-session' });
  } finally {
    await f.cleanup(); rpc.close();
    for (const client of server.clients) client.terminate();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

test('failed AI sends can be corrected without duplicating the previous draft', async () => {
  const submissions: string[] = [];
  let fail = true;
  const rpc = {
    onMessage: () => {},
    async call(method: string, params: any) {
      if (method === 'turn/start') { submissions.push(params.input[0].text); if (fail) throw new Error('Quota reached'); }
      return { thread: { turns: [] } };
    },
    close() {},
  } as unknown as CodexConnection;
  const source = codexSource(rpc, 'chosen-session', '/tmp/project');
  await assert.rejects(source.input({ type: 'input', text: 'First prompt', enter: true }), /Quota/);
  fail = false;
  await source.input({ type: 'input', text: 'Corrected prompt', enter: true });
  assert.deepEqual(submissions, ['First prompt', 'Corrected prompt']);
});

test('an active-writer collision routes the follow-up through the owning IDE connection', async () => {
  const sent: string[] = [];
  let replaced = false;
  const original = {
    onMessage: () => {},
    async call(method: string) {
      if (method === 'thread/resume') throw new Error('thread chosen-session already has an active writer');
      return {};
    },
    close() { replaced = true; },
  } as unknown as CodexConnection;
  const owner = {
    onMessage: () => {},
    async call(method: string, params: any) {
      if (method === 'turn/start') sent.push(params.input[0].text);
      return { thread: { turns: [] } };
    },
    close() {},
  } as unknown as CodexConnection;
  const source = codexSource(original, 'chosen-session', '/tmp/project', async id => {
    assert.equal(id, 'chosen-session'); return owner;
  });
  await source.input({ type: 'input', text: 'Follow up in the existing conversation', enter: true });
  assert.equal(replaced, true);
  assert.deepEqual(sent, ['Follow up in the existing conversation']);
});
