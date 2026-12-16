import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { fromMulaw, longest, quietest, rate, silent } from '../src/dictation/audio.js';
import { localDictation, longestDictation, type Dictation } from '../src/dictation/dictation.js';
import { shareSources } from '../src/share.js';
import type { SharedSource } from '../src/source.js';
import { fixture } from './support/agent.js';

const tone = (seconds: number, level: number) => Float32Array.from({ length: seconds * rate }, (_, i) => Math.sin(i / 5) * level);
const until = async (check: () => unknown) => { for (let i = 0; i < 400; i++) { if (await check()) return; await setTimeout(10); } throw new Error('Timed out'); };

test('DICTATION sound arrives as loud as it was recorded', () => {
  const [silence, loudest, lowest, small] = fromMulaw(Uint8Array.of(0xff, 0x80, 0x00, 0xf0));
  assert.equal(silence, 0); assert.ok(loudest > 0.97 && loudest < 1); assert.equal(lowest, -loudest); assert.ok(small > 0 && small < 0.005);
});

test('DICTATION silence is recognised, and long recordings are parted in a pause', () => {
  assert.equal(silent(new Float32Array(rate)), true); assert.equal(silent(tone(1, 0.001)), true); assert.equal(silent(tone(1, 0.05)), false);
  const speech = tone(40, 0.2); speech.fill(0, 21 * rate, 21.5 * rate);
  const end = quietest(speech); assert.ok(end >= 21 * rate && end <= 21.5 * rate, String(end / rate));
  assert.ok(quietest(tone(40, 0.2)) <= longest, 'speech without any pause is parted as well');
});

// A model made of two small files on a local server, and an engine that answers with what it was given.
async function setup(t: TestContext, options: { corrupt?: boolean; hold?: boolean; broken?: number; gone?: boolean } = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'rc-dictation-')), contents = { 'a.txt': Buffer.alloc(50_000, 1), 'b.onnx': Buffer.alloc(150_000, 2) };
  const asked: string[] = []; let release = () => {};
  const server = createServer(async (request, response) => {
    const name = request.url!.slice(1) as keyof typeof contents, from = Number(/bytes=(\d+)-/.exec(request.headers.range ?? '')?.[1] ?? 0);
    asked.push(name + '@' + from);
    if (options.gone) { response.writeHead(404).end(); return; }
    if (options.broken && asked.length <= options.broken) { if (asked.length % 2) request.socket.destroy(); else { response.writeHead(from ? 206 : 200, { 'content-length': contents[name].length - from }); response.write(contents[name].subarray(from, from + 10_000), () => void setTimeout(50).then(() => request.socket.destroy())); } return; }
    const body = options.corrupt ? Buffer.alloc(contents[name].length) : contents[name];
    response.writeHead(from ? 206 : 200); response.write(body.subarray(from, from + 1000));
    if (options.hold) await new Promise<void>(resolve => { release = resolve; });
    response.end(body.subarray(from + 1000));
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const worker = join(directory, 'worker.cjs');
  await writeFile(worker, `const parts = {}; process.on('message', p => { (parts[p.id] ??= []).push(p.audio.length);
    if (p.language === 'xx') process.exit(1); if (p.last) process.send({ id: p.id, text: p.language + ' ' + parts[p.id].join('+') }); });`);
  const files = Object.entries(contents).map(([name, body]) => ({ name, size: body.length, sha256: createHash('sha256').update(body).digest('hex') }));
  const open: Dictation[] = [], model = join(directory, 'model');
  const create = (more = {}) => { const made = localDictation({ files, from: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`, directory: model, available: true, worker, pause: 1, ...more }); open.push(made); return made; };
  t.after(async () => { release(); for (const item of open) item.close(); server.closeAllConnections(); server.close(); await setTimeout(50); await rm(directory, { recursive: true, force: true }); });
  return { create, asked, model, contents, release: () => release(), server };
}
const part = (id: string, length: number, last = false, language = 'en') => ({ id, audio: new Uint8Array(length), last, language });

test('DICTATION is set up once, shows how far it is, and is there the next time', async t => {
  const f = await setup(t, { hold: true }), dictation = f.create();
  assert.equal(dictation.progress(), 0);
  await assert.rejects(dictation.hear(part('early', 10, true)), /not set up/);
  await dictation.prepare(); await dictation.prepare();
  assert.ok(dictation.progress()! < 100);
  await until(() => { f.release(); return dictation.progress() === 100; });
  assert.deepEqual(f.asked, ['a.txt@0', 'b.onnx@0'], 'a second request joins the first');
  assert.deepEqual((await readdir(f.model)).sort(), ['a.txt', 'b.onnx']);
  const next = f.create(); await until(() => next.progress() === 100); await next.prepare(); assert.equal(f.asked.length, 2);
});

test('DICTATION a download goes on by itself when the connection breaks, and gives up when nothing comes', async t => {
  const f = await setup(t, { broken: 4 }), dictation = f.create(); await dictation.prepare(); await until(() => dictation.progress() === 100);
  assert.deepEqual(f.asked, ['a.txt@0', 'a.txt@0', 'a.txt@10000', 'a.txt@10000', 'a.txt@20000', 'b.onnx@0']); assert.ok((await readFile(join(f.model, 'a.txt'))).equals(f.contents['a.txt']));
  const gone = await setup(t, { gone: true }); await assert.rejects(gone.create().prepare(), /could not download/); assert.equal(gone.asked.length, 1, 'a refusal is final');
  const offline = f.create({ directory: join(f.model, 'other'), from: 'http://127.0.0.1:1/' }); await assert.rejects(offline.prepare(), /could not download/);
});

test('DICTATION an interrupted download goes on where it stopped', async t => {
  const f = await setup(t), first = f.create(); await first.prepare(); await until(() => first.progress() === 100);
  await rm(join(f.model, 'b.onnx')); await writeFile(join(f.model, 'b.onnx.part'), f.contents['b.onnx'].subarray(0, 70_000)); f.asked.length = 0;
  const dictation = f.create(); await until(() => dictation.progress()! > 50); assert.ok(dictation.progress()! < 100);
  await dictation.prepare(); await until(() => dictation.progress() === 100);
  assert.deepEqual(f.asked, ['b.onnx@70000']); assert.ok((await readFile(join(f.model, 'b.onnx'))).equals(f.contents['b.onnx']));
});

test('DICTATION a changed or unreachable model is never used', async t => {
  const f = await setup(t, { corrupt: true }), dictation = f.create();
  await dictation.prepare().catch(() => {}); await until(async () => !(await readdir(f.model)).length);
  assert.equal(dictation.progress(), 0);
  await assert.rejects(f.create({ from: 'http://127.0.0.1:1/' }).prepare(), /could not download/);
  const without = f.create({ available: false }); assert.equal(without.progress(), undefined); await assert.rejects(without.prepare(), /does not run on this computer/);
});

test('DICTATION parts become one text, and a recording that lost its beginning is refused', async t => {
  const f = await setup(t), dictation = f.create(); await dictation.prepare(); await until(() => dictation.progress() === 100);
  assert.equal(await dictation.hear(part('one', 5)), undefined); await dictation.hear(part('two', 7, false, 'fr'));
  assert.equal(await dictation.hear(part('one', 6, true)), 'en 5+6'); assert.equal(await dictation.hear(part('two', 8, true, 'fr')), 'fr 7+8');
  await dictation.hear(part('three', 5));
  await assert.rejects(dictation.hear(part('four', 5, true, 'xx')), /stopped turning speech into text/);
  await assert.rejects(dictation.hear(part('three', 5, true)), /lost the beginning/);
  assert.equal(await dictation.hear(part('five', 3, true)), 'en 3', 'it starts again by itself');
  await dictation.hear(part('long', longestDictation)); await assert.rejects(dictation.hear(part('long', 1, true)), /at most 5 minutes/);
});

test('DICTATION parts that are sent again count once, and the text can be asked for again', async t => {
  const f = await setup(t), dictation = f.create(); await dictation.prepare(); await until(() => dictation.progress() === 100);
  const send = (number: number, length: number, last = false) => dictation.hear({ ...part('one', length, last), part: number });
  await send(0, 5); await send(0, 5); await send(1, 6); await send(0, 5); assert.equal(await send(2, 7, true), 'en 5+6+7'); assert.equal(await send(2, 7, true), 'en 5+6+7');
  await assert.rejects(dictation.hear({ ...part('two', 5), part: 1 }), /lost the beginning/);
});

test('DICTATION is offered for conversations only, and answered while the assistant is busy', async () => {
  const heard: any[] = []; let percent = 0, finish = () => {};
  const dictation: Dictation = { progress: () => percent, async prepare() { percent = 40; }, async hear(item) { heard.push(item); return item.last ? 'Fix the cart' : undefined; }, close() { heard.push('closed'); } };
  const source = (id: string, more: object): SharedSource => ({ info: { id, name: id, kind: 'chat', interactive: true, ...more }, async capture() { return undefined; },
    input: () => new Promise<void>(resolve => { finish = resolve; }), async close() {} });
  const all = [source('chat', {}), source('workspace', { aiWorkspace: true }), source('pane', { kind: 'terminal' }), source('watched', { interactive: false })];
  const f = await fixture({ start: () => shareSources({ sources: () => all, async close() {} }, {}, dictation) });
  try {
    const peer = await f.ready(); assert.deepEqual(peer.sources.map((item: any) => item.dictation), [0, undefined, undefined, undefined]);
    f.send(peer, { type: 'prepareDictation', requestId: 'p', sourceId: 'chat' });
    assert.equal((await f.next(peer, 'sources')).sources[0].dictation, 40); assert.deepEqual(await f.next(peer, 'result'), { type: 'result', requestId: 'p', ok: true });
    f.send(peer, { type: 'input', requestId: 'busy', sourceId: 'chat', text: 'Slow', enter: true });
    const audio = Buffer.from([1, 2, 3]).toString('base64');
    f.send(peer, { type: 'dictate', requestId: '1', sourceId: 'chat', dictationId: 'd', audio, last: false, language: 'en' }); assert.equal((await f.next(peer, 'result')).ok, true);
    f.send(peer, { type: 'dictate', requestId: '2', sourceId: 'chat', dictationId: 'd', audio, last: true, language: 'en' });
    assert.deepEqual(await f.next(peer, 'result'), { type: 'result', requestId: '2', ok: true, text: 'Fix the cart' });
    assert.deepEqual(heard.map(item => [item.id, [...item.audio], item.last]), [['d', [1, 2, 3], false], ['d', [1, 2, 3], true]]);
    for (const id of ['pane', 'watched', 'gone']) { f.send(peer, { type: 'dictate', requestId: id, sourceId: id, dictationId: 'e', audio, last: true }); assert.match((await f.next(peer, 'result', m => m.requestId === id)).error, /does not take dictation/); }
    finish(); assert.equal((await f.next(peer, 'result', m => m.requestId === 'busy')).ok, true);
  } finally { await f.cleanup(); }
  assert.equal(heard.at(-1), 'closed');
});
