import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { claudeSource } from '../src/assistants/claude.js';
import { codexSource } from '../src/assistants/codex.js';
import type { CodexConnection } from '../src/assistants/rpc.js';
import { question, recent } from '../src/assistants/conversation.js';
import { stayOnline } from '../src/share.js';
import { fixture } from './support/agent.js';

test('AI-MESSAGES Codex history, steps, approvals and questions are published in parts', async () => {
  const answers: any[] = [];
  const turns = [{ id: 't', status: 'inProgress', items: [
    { type: 'userMessage', content: [{ type: 'text', text: 'Fix checkout' }] },
    { type: 'commandExecution', command: 'npm test', aggregatedOutput: '14 passed', status: 'completed' },
    { type: 'fileChange', changes: [{ path: 'src/total.ts', diff: '+ fixed' }] }, { type: 'agentMessage', text: 'Fixed.' }] }];
  const rpc = { onMessage: (_message: any) => {}, async call() { return { thread: { name: 'Checkout', turns } }; },
    answer(id: any, result: any) { answers.push({ id, result }); }, close() {} };
  const source = codexSource(rpc as unknown as CodexConnection, 'thread', '/tmp/project');
  const frame = await source.capture();
  assert.deepEqual(frame!.messages, [{ who: 'you', text: 'Fix checkout' }, { who: 'step', text: 'Ran a command', detail: '$ npm test\n14 passed' },
    { who: 'step', text: 'Edited src/total.ts', detail: 'src/total.ts\n+ fixed' }, { who: 'assistant', text: 'Fixed.' }]);
  assert.equal(source.info.status, 'working'); assert.deepEqual(source.info.waiting, []);
  rpc.onMessage({ id: 'a1', method: 'item/commandExecution/requestApproval', params: { threadId: 'thread', command: 'npm run migrate', reason: 'Adds a column' } });
  rpc.onMessage({ id: 'q1', method: 'item/tool/requestUserInput', params: { threadId: 'thread', questions: [{ id: 'order', question: 'Which first?', options: [{ label: 'Newest' }, { label: 'In stock' }] }] } });
  await source.capture();
  assert.deepEqual(source.info.waiting, [{ id: 'a1', kind: 'approval', title: 'Run this command?', detail: 'npm run migrate\nAdds a column' },
    { id: 'q1', kind: 'question', title: 'Which first?', questions: [{ id: 'order', question: 'Which first?', options: ['Newest', 'In stock'] }] }]);
  await source.input({ type: 'input', text: '/answer q1 {"order":["In stock"]}', enter: true });
  await source.capture();
  assert.deepEqual(answers, [{ id: 'q1', result: { answers: { order: { answers: ['In stock'] } } } }]);
  assert.deepEqual(source.info.waiting!.map(item => item.id), ['a1']);
});

test('AI-MESSAGES Claude Code approvals and questions are answered through the same commands', { skip: process.platform === 'win32' }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'remote-code-claude-'));
  const executable = join(directory, 'claude');
  // Speaks the stream format of the real program: asks twice, then reports what it was told.
  await writeFile(executable, `#!${process.execPath}
const say = value => console.log(JSON.stringify(value));
const ask = (id, tool_name, input) => say({ type: 'control_request', request_id: id, request: { subtype: 'can_use_tool', tool_name, input } });
require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
  const message = JSON.parse(line);
  if (message.type === 'user') ask('p1', 'Bash', { command: 'npm run migrate', description: 'Adds a column' });
  if (message.response?.request_id === 'p1') ask('p2', 'AskUserQuestion', { questions: [{ question: 'Which first?', options: [{ label: 'Newest' }, { label: 'In stock' }] }] });
  if (message.response?.request_id === 'p2') {
    say({ type: 'assistant', message: { content: [{ type: 'text', text: 'Chose ' + JSON.stringify(message.response.response.updatedInput.answers) }] } });
    say({ type: 'result' });
  }
});
`);
  await chmod(executable, 0o755);
  const before = { claude: process.env.REMOTE_CODE_CLAUDE, config: process.env.CLAUDE_CONFIG_DIR };
  process.env.REMOTE_CODE_CLAUDE = executable; process.env.CLAUDE_CONFIG_DIR = directory;
  const project = join(directory, 'project'); await mkdir(project);
  const source = await claudeSource('new', project);
  const until = async (check: () => unknown) => { for (let i = 0; i < 300; i++) { const frame = await source.capture(); if (check()) return frame; await setTimeout(10); } throw new Error('Timed out'); };
  try {
    await source.capture(); assert.equal(source.info.name, 'Claude Code · project');
    await source.input({ type: 'input', text: 'Fix checkout\nplease', enter: true });
    await until(() => source.info.waiting!.length);
    assert.equal(source.info.name, 'Claude Code · Fix checkout'); assert.equal(source.info.status, 'working');
    assert.deepEqual(source.info.waiting, [{ id: 'p1', kind: 'approval', title: 'Run this command?', detail: 'npm run migrate\nAdds a column' }]);
    await source.input({ type: 'input', text: '/approve p1', enter: true });
    await until(() => source.info.waiting![0]?.id === 'p2');
    assert.deepEqual(source.info.waiting![0].questions, [{ id: 'Which first?', question: 'Which first?', options: ['Newest', 'In stock'] }]);
    await assert.rejects(source.input({ type: 'input', text: '/answer p2 {}', enter: true }), /Provide an answer/);
    await source.input({ type: 'input', text: '/answer p2 {"Which first?":["In stock"]}', enter: true });
    let frame: any; await until(() => source.info.status === 'ready' && source.info.waiting!.length === 0).then(value => { frame = value; });
    assert.deepEqual(frame.messages.at(-1), { who: 'assistant', text: 'Chose {"Which first?":"In stock"}' });
  } finally {
    await source.close();
    for (const [name, value] of [['REMOTE_CODE_CLAUDE', before.claude], ['CLAUDE_CONFIG_DIR', before.config]] as const) if (value === undefined) delete process.env[name]; else process.env[name] = value;
    await rm(directory, { recursive: true, force: true });
  }
});

test('AI-MESSAGES long conversations keep their newest part and unusual questions stay in the text', () => {
  const entries = Array.from({ length: 500 }, (_, index) => ({ who: 'assistant' as const, text: index + ' ' + 'x'.repeat(500) }));
  const kept = recent(entries);
  assert.ok(kept.length < 130); assert.match(kept.at(-1)!.text, /^499 /);
  assert.equal(recent([{ who: 'step', text: 'Result', detail: 'y'.repeat(50_000) }])[0].detail!.length, 8_000);
  assert.equal(question('q', [{ id: 'a', question: 'Pick', options: Array(9).fill('x') }]), undefined);
});

test('ONLINE keeps the computer connected without sharing anything', async () => {
  const f = await fixture({ start: () => stayOnline() });
  try { assert.deepEqual((await f.ready()).sources, []); } finally { await f.cleanup(); }
});
