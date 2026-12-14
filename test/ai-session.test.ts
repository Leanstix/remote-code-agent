import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { WebSocketServer } from 'ws';
import { CodexConnection } from '../src/assistants/rpc.js';
import { claudeSource } from '../src/assistants/claude.js';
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

test('AI-STEER a message sent while Codex works joins that turn, or starts the next one if it just ended', async () => {
  const calls: any[] = []; let refuse = false, turns: any[] = [{ id: 'now', status: 'inProgress', items: [] }];
  const rpc = { onMessage: () => {}, close() {}, async call(method: string, params: any) {
    if (method.startsWith('turn/')) calls.push([method, params.expectedTurnId, params.input[0].text]);
    if (method === 'turn/steer' && refuse) throw new Error('expected turn mismatch');
    return { thread: { turns } };
  } } as unknown as CodexConnection;
  const source = codexSource(rpc, 'chosen-session', '/tmp/project'), send = (text: string) => source.input({ type: 'input', text, enter: true });
  await source.capture(); await send('Also check the cart');
  refuse = true; await assert.rejects(send('And the header'), /cannot take a message during this step/);
  turns = []; await source.capture(); turns = [{ id: 'now', status: 'inProgress', items: [] }]; await source.capture(); turns = [];
  await send('And the footer');
  assert.deepEqual(calls, [['turn/steer', 'now', 'Also check the cart'], ['turn/steer', 'now', 'And the header'], ['turn/steer', 'now', 'And the footer'], ['turn/start', undefined, 'And the footer']]);
});

test('AI-STEER Claude Code takes messages while it works, in the same turn or one after it', { skip: process.platform === 'win32' }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'remote-code-steer-')), executable = join(directory, 'claude');
  await writeFile(executable, `#!${process.execPath}
const say = value => console.log(JSON.stringify(value)), write = text => say({ type: 'assistant', message: { content: [{ type: 'text', text }] } });
require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
  const text = JSON.parse(line).message?.content;
  if (text === 'Start') { say({ type: 'system', subtype: 'init' }); say({ type: 'stream_event', event: { delta: { type: 'text_delta', text: 'Half a' } } }); }
  if (text === 'During') { write('Heard During'); say({ type: 'result' }); setTimeout(() => say({ type: 'system', subtype: 'init' }), 150); }
  if (text === 'Finish') { write('Heard Finish'); say({ type: 'result' }); }
});
`);
  await chmod(executable, 0o755);
  const before = { claude: process.env.REMOTE_CODE_CLAUDE, config: process.env.CLAUDE_CONFIG_DIR };
  process.env.REMOTE_CODE_CLAUDE = executable; process.env.CLAUDE_CONFIG_DIR = directory;
  const source = await claudeSource('new', directory), send = (text: string) => source.input({ type: 'input', text, enter: true });
  let frame: any; const until = async (check: () => unknown) => { for (let i = 0; i < 300; i++) { frame = await source.capture() ?? frame; if (check()) return; await setTimeout(10); } throw new Error('Timed out'); };
  const said = () => frame.messages.map((entry: any) => entry.text);
  try {
    await send('Start'); await until(() => said().includes('Half a')); assert.equal(source.info.status, 'working');
    await send('During'); await until(() => source.info.status === 'ready'); assert.deepEqual(said(), ['Start', 'During', 'Heard During']);
    await until(() => source.info.status === 'working');
    await send('Finish'); await until(() => source.info.status === 'ready'); assert.deepEqual(said().slice(-2), ['Finish', 'Heard Finish']);
  } finally {
    await source.close();
    for (const [name, value] of [['REMOTE_CODE_CLAUDE', before.claude], ['CLAUDE_CONFIG_DIR', before.config]] as const) if (value === undefined) delete process.env[name]; else process.env[name] = value;
    await rm(directory, { recursive: true, force: true });
  }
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
