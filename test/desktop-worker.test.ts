import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout } from 'node:timers/promises';
import { desktopWorker } from '../src/desktop/worker.js';
import { fakeHelper } from './support/helper.js';

const options = { skip: process.platform === 'win32' && 'POSIX helper program', timeout: 20_000 };
type Worker = ReturnType<typeof desktopWorker>;
async function using(body: string, run: (worker: Worker) => Promise<void>) {
  const helper = await fakeHelper(body);
  const worker = desktopWorker('capture', 'portal:window', { interactive: true });
  try { await run(worker); } finally { worker.close(); await helper.close(); }
}
async function until(read: () => unknown) {
  for (let attempt = 0; attempt < 300; attempt++) { if (read()) return; await setTimeout(10); }
  throw new Error('Helper output did not arrive');
}
const failure = async (worker: Worker, expected: RegExp) => {
  await assert.rejects(until(() => { worker.read(); return false; }), expected);
  await assert.rejects(worker.input({ type: 'key', key: 'Enter' }), expected, 'A failed helper must refuse later input');
};

test('HELPER-FRAME the newest image is returned and unrelated output is ignored', options, () => using(
  `process.stdout.write('library warning\\n{"type":"error"}\\n'); frame(1); frame(2);`, async worker => {
    await until(() => worker.read().frame?.frameId === 2);
    assert.equal(worker.read().frame?.width, 800);
  }));

test('HELPER-CHOICES possible windows are reported and the chosen one is passed back', options, () => using(
  `emit({ type: 'choices', helped: true, windows: [{ id: 5, title: 'Editor' }] });
   onInput(message => { if (message.choose) frame(message.choose); });`, async worker => {
    await until(() => worker.read().choices);
    assert.equal(worker.read().choices!.helped, true);
    assert.deepEqual(worker.read().choices!.windows, [{ id: 5, title: 'Editor' }]);
    worker.choose(5);
    await until(() => worker.read().frame?.frameId === 5);
  }));

test('HELPER-ERROR a helper error reaches the user unchanged', options, () => using(
  `frame(1); emit({ type: 'error', error: 'The system sharing session closed' });`, worker => failure(worker, /system sharing session closed/)));

test('HELPER-PROTOCOL corrupted helper output stops capture', options, () => using(
  `process.stdout.write('REMOTE_CODE:{broken\\n');`, worker => failure(worker, /invalid message/)));

test('HELPER-EXIT an unexpected exit includes its diagnostics', options, () => using(
  `process.stderr.write('missing portal backend'); process.exitCode = 3; process.stdin.destroy();`, worker => failure(worker, /stopped \(3\).*missing portal backend/)));

test('HELPER-INPUT results are matched to requests even when they finish out of order', options, () => using(
  `const held = []; onInput(message => { held.push(message); if (held.length === 2) {
     emit({ type: 'result', requestId: 'unrelated', ok: true });
     emit({ type: 'result', requestId: held[1].requestId, ok: false, error: 'Refused ' + held[1].input.key });
     emit({ type: 'result', requestId: held[0].requestId, ok: true }); } });`, async worker => {
    const first = worker.input({ type: 'key', key: 'Enter' });
    await assert.rejects(worker.input({ type: 'key', key: 'Escape' }), /Refused Escape/);
    await first;
  }));

test('HELPER-INPUT text is passed exactly, including newlines and Unicode', options, () => using(
  `onInput(message => emit({ type: 'result', requestId: message.requestId, ok: false, error: JSON.stringify(message.input.text) }));`, async worker => {
    const text = 'one\ntwo\t"quoted" café 日本 😀';
    await assert.rejects(worker.input({ type: 'input', text }), error => (error as Error).message === JSON.stringify(text));
  }));

test('HELPER-INPUT pending delivery is rejected when the helper dies', options, () => using(
  `onInput(() => process.exit(9));`, async worker => { await assert.rejects(worker.input({ type: 'key', key: 'Enter' }), /stopped \(9\)/); }));

test('HELPER-TIMEOUT unanswered input is reported as unknown and a late answer is ignored', options, async t => {
  await using(`onInput(message => globalThis.setTimeout(() => emit({ type: 'result', requestId: message.requestId, ok: true }), 100)); frame(1);`, async worker => {
    await until(() => worker.read().frame);
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const input = assert.rejects(worker.input({ type: 'key', key: 'Enter' }), /delivery is unknown/);
    t.mock.timers.tick(25_000);
    await input;
    t.mock.timers.reset();
    await setTimeout(250);
    assert.equal(worker.read().frame?.frameId, 1);
  });
});

test('HELPER-CLOSE closing rejects pending input', options, () => using(`onInput(() => {}); frame(1);`, async worker => {
  await until(() => worker.read().frame);
  const pending = assert.rejects(worker.input({ type: 'key', key: 'Enter' }), /sharing stopped/);
  worker.close();
  await pending;
}));

test('HELPER-WAYLAND direct window IDs are refused in favor of the system picker', { skip: process.platform !== 'linux' && 'Linux only' }, async () => {
  const helper = await fakeHelper('');
  try { assert.throws(() => desktopWorker('capture', 'window:1:0'), /portal:window/); } finally { await helper.close(); }
});
