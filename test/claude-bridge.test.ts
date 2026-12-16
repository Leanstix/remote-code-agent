import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { chmod, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { claudeSource } from '../src/assistants/claude.js';
import { setupClaudeIde } from '../src/assistants/setup-ide.js';

const sessionId = 'aaaaaaaa-0000-4000-8000-000000000001';
const skip = process.platform === 'win32';
const streaming = ['--output-format', 'stream-json', '--input-format', 'stream-json', '--resume', sessionId];

// Behaves like Claude Code does towards VS Code: it keeps a record of itself and a transcript, repeats each message it
// takes, works until it is stopped when told 'Long', and asks before it acts when told 'Act'.
const claude = (root: string, transcript: string) => `#!${process.execPath}
const fs = require('node:fs'), say = value => process.stdout.write(JSON.stringify(value) + '\\n');
if (!process.argv.includes('--input-format')) { console.log(JSON.stringify(process.argv.slice(2))); process.exit(7); }
if (!process.argv.includes('--resume')) process.exit(); // Only asked what it offers.
fs.appendFileSync(${JSON.stringify(join(root, 'starts'))}, process.pid + '\\n');
const note = status => fs.writeFileSync(${JSON.stringify(join(root, 'sessions'))} + '/' + process.pid + '.json', JSON.stringify({ sessionId: ${JSON.stringify(sessionId)}, cwd: ${JSON.stringify(root)}, entrypoint: 'claude-vscode', status }));
const write = value => fs.appendFileSync(${JSON.stringify(transcript)}, JSON.stringify(value) + '\\n');
let busy = false; note('idle');
const answer = text => { const message = { content: [{ type: 'text', text }] }; write({ type: 'assistant', message }); say({ type: 'assistant', message }); };
const done = () => { busy = false; note('idle'); say({ type: 'result' }); };
require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
  fs.appendFileSync(${JSON.stringify(join(root, 'heard'))}, line + '\\n');
  const message = JSON.parse(line), text = message.message?.content;
  if (message.request?.subtype === 'interrupt') { say({ type: 'control_response', response: { subtype: 'success', request_id: message.request_id } }); answer('Stopped'); done(); }
  if (message.type === 'control_response') { answer('Told to ' + message.response.response?.behavior + ' ' + JSON.stringify(message.response.response?.updatedInput?.answers ?? '')); done(); }
  if (!text) return;
  if (busy) { write({ type: 'attachment', attachment: { type: 'queued_command', commandMode: 'prompt', prompt: text, source_uuid: message.uuid } }); return; }
  busy = true; note('busy'); write({ type: 'user', uuid: message.uuid, message: { content: text } }); say({ type: 'user', uuid: message.uuid, isReplay: true, message: { content: text } });
  if (text === 'Act') { say({ type: 'control_request', request_id: 'ask1', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'npm test' } } }); return; }
  if (text === 'Choose') { say({ type: 'control_request', request_id: 'ask2', request: { subtype: 'can_use_tool', tool_name: 'AskUserQuestion', input: { questions: [{ question: 'Which shop?', options: [{ label: 'North' }, { label: 'South' }] }] } } }); return; }
  if (text !== 'Long') { answer('Heard ' + text); done(); }
});
process.stdin.on('end', () => process.exit(0));
`;

async function project(t: TestContext) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'rc-bridge-'))), directory = join(root, 'projects', root.replace(/[^a-zA-Z0-9]/g, '-')), transcript = join(directory, sessionId + '.jsonl');
  await mkdir(directory, { recursive: true }); await mkdir(join(root, 'sessions'));
  await writeFile(transcript, JSON.stringify({ type: 'user', message: { content: 'Fix the cart' } }) + '\n');
  const executable = join(root, 'claude'); await writeFile(executable, claude(root, transcript)); await chmod(executable, 0o755);
  const before = { CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR, REMOTE_CODE_CLAUDE: process.env.REMOTE_CODE_CLAUDE };
  process.env.CLAUDE_CONFIG_DIR = root; process.env.REMOTE_CODE_CLAUDE = executable;
  const closing: (() => unknown)[] = [];
  t.after(async () => {
    for (const close of closing) await close();
    for (const [name, value] of Object.entries(before)) if (value === undefined) delete process.env[name]; else process.env[name] = value;
    await rm(root, { recursive: true, force: true });
  });
  const wrapper = await setupClaudeIde(), lines = async (name: string) => (await readFile(join(root, name), 'utf8').catch(() => '')).split('\n').filter(Boolean);
  return {
    root, executable, wrapper, starts: () => lines('starts'), heard: async () => (await lines('heard')).map(line => JSON.parse(line)),
    records: () => readdir(join(root, 'remote-code/open')).catch(() => []),
    // Starts Claude Code the way VS Code does.
    async editor() {
      const child = spawn(wrapper, [executable, ...streaming], { stdio: ['pipe', 'pipe', 'inherit'] }), seen: any[] = []; let rest = '';
      child.stdout.on('data', chunk => { const parts = (rest + chunk).split('\n'); rest = parts.pop()!; seen.push(...parts.map(part => JSON.parse(part))); });
      const close = async () => { if (child.exitCode === null && child.signalCode === null) { child.stdin.end(); await once(child, 'close'); } };
      closing.push(close);
      await until(async () => (await this.records()).length && (await readdir(join(root, 'sessions'))).length);
      return { child, seen, close, say: (value: object) => child.stdin.write(JSON.stringify(value) + '\n') };
    },
    async phone() {
      const source = await claudeSource(sessionId, root); closing.unshift(() => source.close());
      let frame: any; const look = async () => frame = await source.capture() ?? frame;
      return { source, look, send: (text: string) => source.input({ type: 'input', text, enter: true }),
        shows: (...texts: string[]) => until(async () => { const all = (await look()).messages.map((entry: any) => entry.text); return JSON.stringify(all.slice(-texts.length)) === JSON.stringify(texts); }, () => JSON.stringify(frame?.messages)) };
    },
  };
}
async function until(check: () => unknown, describe = () => '') {
  for (let i = 0; i < 500; i++) { if (await check()) return; await setTimeout(10); }
  throw new Error('Timed out ' + describe());
}

test('CLAUDE-BRIDGE a reply reaches the Claude Code in VS Code, shows in both, and starts no second one', { skip }, async t => {
  const f = await project(t), editor = await f.editor(), phone = await f.phone();
  await phone.look();
  assert.equal(phone.source.info.openIn, undefined, 'the apps only offer a message box without this'); assert.equal(phone.source.info.status, 'ready');
  await phone.send('And the header');
  await phone.shows('Fix the cart', 'And the header', 'Heard And the header');
  await until(() => editor.seen.some(event => event.type === 'user' && event.isReplay && event.message.content === 'And the header'), () => 'for VS Code to show the reply');
  editor.say({ type: 'user', uuid: 'from-editor', message: { role: 'user', content: 'Now the footer' } });
  await phone.shows('Now the footer', 'Heard Now the footer');
  assert.equal((await f.starts()).length, 1);
  await assert.rejects(phone.send('/set model small'), /Change that in VS Code/);
});

test('CLAUDE-BRIDGE messages sent while it works are shown, and it can be stopped', { skip }, async t => {
  const f = await project(t), editor = await f.editor(), phone = await f.phone();
  await phone.send('Long'); await until(async () => { await phone.look(); return phone.source.info.status === 'working'; });
  await phone.send('Use blue'); await phone.shows('Long', 'Use blue');
  await phone.send('/stop'); await phone.shows('Use blue', 'Stopped');
  await until(async () => { await phone.look(); return phone.source.info.status === 'ready'; }); assert.equal(editor.seen.some(event => event.type === 'control_response'), false, 'VS Code never asked for that');
});

test('CLAUDE-BRIDGE an answer from a phone takes the question away in VS Code, whose late answer is dropped', { skip }, async t => {
  const f = await project(t), editor = await f.editor(), phone = await f.phone(), asked = () => phone.source.info.waiting?.length;
  editor.say({ type: 'user', uuid: 'a', message: { role: 'user', content: 'Act' } });
  await until(async () => { await phone.look(); return asked(); });
  await phone.send('/approve ask1'); await phone.shows('Act', 'Told to allow ""');
  assert.equal(asked() ?? 0, 0); await assert.rejects(phone.send('/approve ask1'), /no longer pending/);
  assert.ok(editor.seen.some(event => event.type === 'control_cancel_request' && event.request_id === 'ask1'));
  editor.say({ type: 'control_response', response: { subtype: 'error', request_id: 'ask1', error: 'aborted' } });
  editor.say({ type: 'user', uuid: 'b', message: { role: 'user', content: 'Next' } });
  await phone.shows('Next', 'Heard Next');
  assert.equal((await f.heard()).filter(message => message.type === 'control_response').length, 1);
  await phone.send('Choose'); await until(async () => { await phone.look(); return asked(); });
  await phone.send('/answer ask2 {"Which shop?":["South"]}'); await phone.shows('Told to allow {"Which shop?":"South"}');
});

test('CLAUDE-BRIDGE a question answered in VS Code goes away on the phone', { skip }, async t => {
  const f = await project(t), editor = await f.editor();
  editor.say({ type: 'user', uuid: 'a', message: { role: 'user', content: 'Act' } });
  await until(() => editor.seen.some(event => event.type === 'control_request'));
  const phone = await f.phone(); await phone.look();
  assert.equal(phone.source.info.waiting?.length, 1, 'it was already waiting when the phone came');
  editor.say({ type: 'control_response', response: { subtype: 'success', request_id: 'ask1', response: { behavior: 'deny' } } });
  await phone.shows('Told to deny ""'); assert.equal(phone.source.info.waiting?.length ?? 0, 0);
});

test('CLAUDE-BRIDGE closing the conversation in VS Code lets Remote Code go on by itself', { skip }, async t => {
  const f = await project(t), editor = await f.editor(), phone = await f.phone();
  await phone.send('One'); await phone.shows('One', 'Heard One');
  await editor.close(); assert.deepEqual(await f.records(), []);
  await phone.send('Two'); await phone.shows('Two', 'Heard Two');
  assert.equal((await f.starts()).length, 2);
});

test('CLAUDE-BRIDGE what passes through is unchanged, and how it ends is passed on', { skip }, async t => {
  const f = await project(t), echo = join(f.root, 'echo');
  await writeFile(echo, `#!${process.execPath}\nprocess.stdin.pipe(process.stdout); process.stdin.on('end', () => { process.exitCode = 3; });\n`); await chmod(echo, 0o755);
  const child = spawn(f.wrapper, [echo, ...streaming], { stdio: ['pipe', 'pipe', 'inherit'] }), parts: Buffer[] = [];
  child.stdout.on('data', part => parts.push(part));
  const text = Array.from({ length: 400 }, (_, i) => JSON.stringify({ i, text: 'é \r 🛒'.repeat(i % 7 === 0 ? 4000 : 3) })).join('\n') + '\n', bytes = Buffer.from(text);
  for (let i = 0; i < bytes.length; i += 70_001) child.stdin.write(bytes.subarray(i, i + 70_001));
  child.stdin.end(); const [code] = await once(child, 'close');
  assert.ok(Buffer.concat(parts).equals(bytes)); assert.equal(code, 3);
  const stopped = spawn(f.wrapper, [echo, ...streaming], { stdio: ['pipe', 'pipe', 'inherit'] });
  await until(async () => (await f.records()).length); stopped.kill(); assert.notEqual((await once(stopped, 'close'))[0], 0); assert.deepEqual(await f.records(), []);
});

test('CLAUDE-BRIDGE short commands, and a wrapper whose agent is gone, go straight to Claude Code', { skip }, async t => {
  const f = await project(t);
  const run = async (wrapper: string, ...args: string[]) => { const child = spawn(wrapper, [f.executable, ...args], { stdio: ['pipe', 'pipe', 'inherit'] }); let out = ''; child.stdout.on('data', part => out += part); child.stdin.end(); const [code] = await once(child, 'close'); return [code, out]; };
  assert.deepEqual(await run(f.wrapper, 'auth', 'status', '--json'), [7, '["auth","status","--json"]\n']);
  const moved = join(f.root, 'moved'), script = await readFile(f.wrapper, 'utf8');
  for (const [index, part] of ['claude-shared.cjs', 'claude-bridge.js'].entries()) {
    await writeFile(moved, script.replaceAll(part, 'gone')); await chmod(moved, 0o755);
    assert.deepEqual(await run(moved, ...streaming), [0, '']); assert.equal((await f.starts()).length, index + 1);
  }
});
