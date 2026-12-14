import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import type { CodexConnection } from '../src/assistants/rpc.js';
import { claudeSource } from '../src/assistants/claude.js';
import { codexSource } from '../src/assistants/codex.js';
import type { SharedSource } from '../src/source.js';

// A stand-in for Claude Code that answers the same control requests and notes how it was started.
const claude = `#!${process.execPath}
const fs = require('node:fs'), args = process.argv.slice(2), flag = name => args.includes(name) ? args[args.indexOf(name) + 1] : undefined;
const note = value => fs.appendFileSync(__dirname + '/log', JSON.stringify(value) + '\\n'), say = value => console.log(JSON.stringify(value));
const levels = ['low', 'high'], models = [{ value: 'default', resolvedModel: 'big-2', displayName: 'Default' }, { value: 'big', resolvedModel: 'big-2', displayName: 'Big 2', description: 'For hard work', supportedEffortLevels: levels, supportsAutoMode: true },
  { value: 'small', resolvedModel: 'small-1', displayName: 'Small 1' }];
let mode = flag('--permission-mode') ?? 'default', model = flag('--model') ?? 'big', effort = flag('--effort') ?? 'high';
const probe = args.includes('--no-session-persistence'); note({ start: probe ? 'look' : 'work', mode, model, effort });
require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
  const { type, request, request_id, message } = JSON.parse(line);
  if (type === 'user') { if (message.content === 'Plan done') { mode = 'default'; say({ type: 'system', subtype: 'status', permissionMode: mode }); } say({ type: 'result' }); return; }
  const answer = (response, error) => say({ type: 'control_response', response: error ? { subtype: 'error', request_id, error } : { subtype: 'success', request_id, response } });
  if (!probe) note(request);
  if (request.subtype === 'initialize') answer({ models, current_permission_mode: mode });
  if (request.subtype === 'get_settings') { const found = models.find(item => item.value === model); answer({ applied: { model: found.resolvedModel + '[1m]', effort: found.supportedEffortLevels ? effort : null } }); }
  if (request.subtype === 'set_permission_mode') { mode = request.mode; say({ type: 'system', subtype: 'status', permissionMode: mode }); answer({ mode }); }
  if (request.subtype === 'set_model') { if (fs.existsSync(__dirname + '/refuse')) return answer(null, 'Model not available'); model = request.model; answer({}); }
  if (request.subtype === 'apply_flag_settings') { effort = request.settings.effortLevel; answer(); }
});
`;
async function setup(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'remote-code-settings-')), executable = join(directory, 'claude');
  await writeFile(executable, claude); await chmod(executable, 0o755);
  const names = { REMOTE_CODE_CLAUDE: executable, CLAUDE_CONFIG_DIR: directory, REMOTE_CODE_CONFIG: join(directory, 'device.json') };
  const before = Object.keys(names).map(name => [name, process.env[name]] as const);
  Object.assign(process.env, names);
  const sources: SharedSource[] = [];
  t.after(async () => {
    for (const source of sources) await source.close();
    for (const [name, value] of before) if (value === undefined) delete process.env[name]; else process.env[name] = value;
    await rm(directory, { recursive: true, force: true });
  });
  const send = (source: SharedSource, text: string) => source.input({ type: 'input', text, enter: true });
  const values = (source: SharedSource) => Object.fromEntries((source.info.settings ?? []).map(item => [item.id, item.value]));
  const until = async (source: SharedSource, check: () => unknown) => { for (let i = 0; i < 500; i++) { await source.capture(); if (check()) return; await setTimeout(10); } throw new Error('Timed out ' + JSON.stringify(values(source))); };
  return { directory, send, values, until, open: async (cwd = directory) => { const source = await claudeSource('new', cwd); sources.push(source); await until(source, () => source.info.settings); return source; },
    log: async () => (await readFile(join(directory, 'log'), 'utf8')).trim().split('\n').map(line => JSON.parse(line)),
    saved: async () => JSON.parse(await readFile(join(directory, 'assistants.json'), 'utf8')) };
}
const skip = process.platform === 'win32';

test('SETTINGS Claude Code shows what it uses, and a choice is kept for the project but nowhere else', { skip }, async t => {
  const f = await setup(t), source = await f.open();
  assert.deepEqual(f.values(source), { permissions: 'default', model: 'big', effort: 'high' });
  assert.deepEqual(source.info.settings!.find(item => item.id === 'model')!.options, [{ value: 'big', label: 'Big 2', about: 'For hard work' }, { value: 'small', label: 'Small 1' }]);
  await f.send(source, '/set permissions auto'); await f.send(source, '/set effort low'); await source.capture();
  assert.deepEqual(f.values(source), { permissions: 'auto', model: 'big', effort: 'low' });
  assert.deepEqual(await f.saved(), { [f.directory]: { claude: { permissions: 'auto', effort: 'low' } } });
  if (process.platform !== 'win32') assert.equal((await stat(join(f.directory, 'assistants.json'))).mode & 0o777, 0o600);
  await f.send(source, 'Hello'); await f.until(source, () => source.info.status === 'ready');
  assert.deepEqual((await f.log()).at(-1), { start: 'work', mode: 'auto', model: 'big', effort: 'low' });
  assert.deepEqual(f.values(await f.open()), { permissions: 'auto', model: 'big', effort: 'low' });
  assert.deepEqual(f.values(await f.open(tmpdir())), { permissions: 'default', model: 'big', effort: 'high' });
});

test('SETTINGS changes reach a running Claude Code, and a refusal changes nothing', { skip }, async t => {
  const f = await setup(t), source = await f.open();
  await f.send(source, 'Hello'); await f.until(source, () => source.info.status === 'ready');
  await f.send(source, '/set permissions auto'); await f.send(source, '/set effort low'); await source.capture();
  assert.deepEqual(f.values(source), { permissions: 'auto', model: 'big', effort: 'low' });
  await writeFile(join(f.directory, 'refuse'), '');
  await assert.rejects(f.send(source, '/set model big'), /not available/); await source.capture();
  assert.deepEqual(f.values(source), { permissions: 'auto', model: 'big', effort: 'low' }); assert.equal((await f.saved())[f.directory].claude.model, undefined);
  await rm(join(f.directory, 'refuse'));
  // This model cannot work in Auto and has no reasoning levels.
  await f.send(source, '/set model small'); await source.capture();
  assert.deepEqual(f.values(source), { permissions: 'default', model: 'small' });
  assert.deepEqual(source.info.settings![0].options.map(option => option.value), ['default', 'acceptEdits', 'plan']);
  assert.deepEqual((await f.saved())[f.directory].claude, { permissions: 'default', effort: 'low', model: 'small' });
  assert.equal((await f.log()).filter(line => line.start === 'work').length, 1);
});

test('SETTINGS unrestricted modes are never accepted, from the apps or from the saved file', { skip }, async t => {
  const f = await setup(t);
  await writeFile(join(f.directory, 'assistants.json'), JSON.stringify({ [f.directory]: { claude: { permissions: 'bypassPermissions', model: '--dangerously-skip-permissions' } } }));
  const source = await f.open();
  assert.deepEqual(f.values(source), { permissions: 'default', model: 'big', effort: 'high' });
  for (const command of ['/set permissions bypassPermissions', '/set permissions dontAsk', '/set model nonsense', '/set effort ultra']) await assert.rejects(f.send(source, command), /does not offer that/);
  await writeFile(join(f.directory, 'assistants.json'), 'broken');
  await assert.rejects(f.send(source, '/set permissions auto'), /this conversation only/);
  assert.equal(await readFile(join(f.directory, 'assistants.json'), 'utf8'), 'broken');
});

test('SETTINGS a plan lasts for its conversation and what follows it is shown', { skip }, async t => {
  const f = await setup(t), source = await f.open();
  await f.send(source, '/set permissions auto'); await f.send(source, '/set permissions plan'); await source.capture();
  assert.equal(f.values(source).permissions, 'plan'); assert.equal((await f.saved())[f.directory].claude.permissions, 'auto');
  await f.send(source, 'Plan done'); await f.until(source, () => f.values(source).permissions === 'default');
  await f.send(source, '/set effort low');
  assert.deepEqual((await f.saved())[f.directory].claude, { permissions: 'auto', effort: 'low' });
});

test('SETTINGS Codex takes choices with the next turn and keeps them for the project', async t => {
  const f = await setup(t), started: any[] = [];
  const models = [{ model: 'sol', displayName: 'Sol', description: 'Everyday', defaultReasoningEffort: 'low', supportedReasoningEfforts: [{ reasoningEffort: 'low', description: 'Fast' }, { reasoningEffort: 'ultra', description: 'Deepest' }] },
    { model: 'luna', displayName: 'Luna', defaultReasoningEffort: 'medium', supportedReasoningEfforts: [{ reasoningEffort: 'medium', description: 'Balanced' }] }];
  const connect = () => ({ onMessage: () => {}, close() {}, async call(method: string, params: any) {
    if (method === 'model/list') return { data: models };
    if (method === 'turn/start') started.push(params);
    if (method === 'thread/resume') return { thread: {}, model: 'sol', reasoningEffort: 'ultra', approvalPolicy: 'never', approvalsReviewer: 'user', sandbox: { type: 'dangerFullAccess' } };
    return { thread: { turns: [], model: 'sol', reasoningEffort: 'ultra' } };
  } }) as unknown as CodexConnection;
  const source = codexSource(connect(), 'one', f.directory);
  await f.until(source, () => f.values(source).model);
  // Full access set on the computer is neither named nor offered here.
  assert.deepEqual(f.values(source), { permissions: undefined, model: 'sol', effort: 'ultra' });
  assert.doesNotMatch(JSON.stringify(source.info.settings![0]), /full/i);
  await f.send(source, 'As it is'); assert.deepEqual(Object.keys(started[0]), ['threadId', 'input']);
  await f.send(source, '/set permissions auto'); await f.send(source, '/set model luna'); await source.capture();
  assert.deepEqual(f.values(source), { permissions: 'auto', model: 'luna', effort: 'medium' });
  await assert.rejects(f.send(source, '/set effort ultra'), /does not offer that/);
  await f.send(source, 'Go'); await f.send(source, 'Go on'); await source.capture();
  const { input, ...sent } = started[1];
  assert.deepEqual(sent, { threadId: 'one', model: 'luna', effort: 'medium', approvalPolicy: 'on-request', approvalsReviewer: 'auto_review',
    sandboxPolicy: { type: 'workspaceWrite', writableRoots: [], networkAccess: false, excludeTmpdirEnvVar: false, excludeSlashTmp: false } });
  assert.deepEqual(Object.keys(started[2]), ['threadId', 'input']); assert.deepEqual(f.values(source), { permissions: 'auto', model: 'luna', effort: 'medium' });
  const next = codexSource(connect(), 'two', f.directory); await f.send(next, 'Another'); assert.equal(started[3].approvalsReviewer, 'auto_review');
});
