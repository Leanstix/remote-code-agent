import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { appendFile, chmod, mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { claudeSource, listClaudeSessions } from '../src/assistants/claude.js';
import { liveClaude } from '../src/assistants/claude-live.js';

const id = (last: number) => `aaaaaaaa-0000-4000-8000-00000000000${last}`;
const line = (value: object) => JSON.stringify(value) + '\n';
const you = (text: string) => line({ type: 'user', message: { content: text } });
const reply = (text: string) => line({ type: 'assistant', message: { content: [{ type: 'text', text }] } });

// A project whose transcripts and running Claude Code are stand-ins, with a command that notes each start and echoes.
async function project(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'remote-code-live-')), cwd = root, directory = join(root, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-')), starts = join(root, 'starts');
  await mkdir(directory, { recursive: true }); await mkdir(join(root, 'sessions')); await writeFile(starts, '');
  const executable = join(root, 'claude');
  await writeFile(executable, `#!${process.execPath}
if (process.argv.includes('--resume') || process.argv.includes('--session-id')) require('node:fs').appendFileSync(${JSON.stringify(starts)}, process.pid + '\\n');
const say = value => console.log(JSON.stringify(value));
require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
  const message = JSON.parse(line), text = message.message?.content;
  if (message.request?.subtype === 'interrupt') say({ type: 'result' });
  if (text) { say({ type: 'assistant', message: { content: [{ type: 'text', text: 'Heard ' + text }] } }); if (text !== 'Long') say({ type: 'result' }); }
});
`);
  await chmod(executable, 0o755);
  const before = { config: process.env.CLAUDE_CONFIG_DIR, claude: process.env.REMOTE_CODE_CLAUDE };
  process.env.CLAUDE_CONFIG_DIR = root; process.env.REMOTE_CODE_CLAUDE = executable;
  const children: ReturnType<typeof spawn>[] = [];
  t.after(async () => {
    for (const child of children) child.kill();
    for (const [name, value] of [['CLAUDE_CONFIG_DIR', before.config], ['REMOTE_CODE_CLAUDE', before.claude]] as const) if (value === undefined) delete process.env[name]; else process.env[name] = value;
    await rm(root, { recursive: true, force: true });
  });
  return {
    cwd, path: (last: number) => join(directory, id(last) + '.jsonl'),
    starts: async () => (await readFile(starts, 'utf8')).trim().split('\n').filter(Boolean),
    // What a running Claude Code writes about itself, for a process that really runs.
    async running(record: object) {
      const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' }); children.push(child);
      await new Promise(resolve => child.once('spawn', resolve));
      const stat = process.platform === 'linux' ? await readFile(`/proc/${child.pid}/stat`, 'utf8') : '';
      const value: Record<string, unknown> = { pid: child.pid, cwd, kind: 'interactive', entrypoint: 'claude-vscode', ...(stat ? { procStart: stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19] } : {}), ...record };
      const path = join(root, 'sessions', child.pid + '.json'), write = (more = {}) => writeFile(path, JSON.stringify(Object.assign(value, more)));
      await write();
      return { write, async stop() { child.kill(); await new Promise(resolve => child.once('close', resolve)); } };
    },
  };
}
const skip = process.platform === 'win32';

test('CLAUDE-LIVE only running processes of this project count', async t => {
  const f = await project(t);
  const shown = async () => [...(await liveClaude(f.cwd)).values()];
  const first = await f.running({ sessionId: id(1), status: 'busy' });
  await f.running({ sessionId: id(2), status: 'idle', entrypoint: 'cli' });
  await f.running({ sessionId: id(3), status: 'busy', cwd: '/another/project' });
  if (process.platform === 'linux') await f.running({ sessionId: id(4), status: 'busy', procStart: '1' });
  await writeFile(join(f.cwd, 'sessions', '999999999.json'), '{broken');
  assert.deepEqual((await shown()).sort((a, b) => a.sessionId.localeCompare(b.sessionId)), [
    { sessionId: id(1), status: 'working', openIn: 'VS Code' }, { sessionId: id(2), status: 'ready', openIn: 'a terminal' }]);
  await first.stop();
  assert.deepEqual((await shown()).map(item => item.sessionId), [id(2)], 'a record left behind by a closed window is ignored');
});

test('CLAUDE-LIVE what is open on the computer comes first, then the newest', async t => {
  const f = await project(t);
  for (const [last, hour] of [[1, 1], [2, 4], [3, 2], [4, 3]]) { await writeFile(f.path(last), you('Task ' + last)); await utimes(f.path(last), hour * 3600, hour * 3600); }
  await f.running({ sessionId: id(3), status: 'idle' }); const working = await f.running({ sessionId: id(1), status: 'busy' });
  const listed = async () => (await listClaudeSessions(f.cwd)).map(session => [session.name, session.status, session.openIn]);
  assert.deepEqual(await listed(), [['Task 1', 'working', 'VS Code'], ['Task 3', 'ready', 'VS Code'], ['Task 2', undefined, undefined], ['Task 4', undefined, undefined]]);
  await working.stop();
  assert.deepEqual((await listed()).map(([name]) => name), ['Task 3', 'Task 2', 'Task 4', 'Task 1']);
});

test('CLAUDE-LIVE an opened conversation follows VS Code and takes replies only after it is closed there', { skip }, async t => {
  const f = await project(t);
  await writeFile(f.path(1), you('Fix the cart') + reply('On it'));
  const editor = await f.running({ sessionId: id(1), status: 'busy' });
  const source = await claudeSource(id(1), f.cwd), send = (text: string) => source.input({ type: 'input', text, enter: true });
  t.after(() => source.close());
  const first: any = await source.capture();
  assert.deepEqual(first.messages.map((entry: any) => entry.text), ['Fix the cart', 'On it']);
  assert.equal(source.info.status, 'working'); assert.equal(source.info.openIn, 'VS Code'); assert.equal(source.info.settings, undefined);
  assert.equal(await source.capture(), undefined, 'nothing is sent while nothing changes');
  await appendFile(f.path(1), reply('The cart is fixed'));
  assert.equal((await source.capture() as any).messages.at(-1).text, 'The cart is fixed');
  await editor.write({ status: 'idle' }); await source.capture();
  assert.equal(source.info.status, 'ready'); assert.equal(source.info.openIn, 'VS Code');
  await assert.rejects(send('And the header'), /open in VS Code\. Close it there to reply from here/);
  await assert.rejects(send('/set model small'), /open in VS Code/); await assert.rejects(send('/stop'), /Stop it there/);
  assert.deepEqual(await f.starts(), [], 'no second Claude Code was started');
  await editor.stop();
  await send('And the header');
  let frame: any; for (let i = 0; i < 300 && frame?.messages.at(-1).text !== 'Heard And the header'; i++) { frame = await source.capture() ?? frame; await setTimeout(10); }
  assert.deepEqual(frame.messages.map((entry: any) => entry.text).slice(-2), ['And the header', 'Heard And the header']);
  assert.equal(source.info.openIn, undefined); assert.equal((await f.starts()).length, 1);
});

test('CLAUDE-LIVE opening it in VS Code afterwards hands the conversation over once the reply is finished', { skip }, async t => {
  const f = await project(t);
  await writeFile(f.path(1), you('Fix the cart'));
  const source = await claudeSource(id(1), f.cwd), send = (text: string) => source.input({ type: 'input', text, enter: true });
  t.after(() => source.close());
  const until = async (check: () => unknown) => { for (let i = 0; i < 300; i++) { await source.capture(); if (await check()) return; await setTimeout(10); } throw new Error('Timed out'); };
  const alive = (pid: string) => { try { process.kill(Number(pid), 0); return true; } catch { return false; } };
  await send('Long'); await until(async () => (await f.starts()).length);
  const [pid] = await f.starts();
  // Our own process keeps such a record too, and must not lock us out.
  await writeFile(join(f.cwd, 'sessions', pid + '.json'), JSON.stringify({ sessionId: id(1), cwd: f.cwd, status: 'busy', entrypoint: 'sdk-cli' }));
  await source.capture(); assert.equal(source.info.openIn, undefined);
  await f.running({ sessionId: id(1), status: 'idle' });
  await source.capture(); assert.ok(alive(pid), 'work in progress is not cut off');
  await assert.rejects(send('Finish'), /open in VS Code/);
  await send('/stop'); await until(() => !alive(pid));
  assert.equal(source.info.openIn, 'VS Code'); assert.equal((await f.starts()).length, 1);
});
