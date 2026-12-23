import assert from 'node:assert/strict';
import { test } from 'node:test';
import { apply, changes, mark, newest, nextStep, type Step } from '../src/changes.ts';

const roundTrip = (before: string, after: string) => {
  const steps: Step[] = JSON.parse(JSON.stringify(changes(before, after)));
  for (const step of steps) if (typeof step !== 'string') {
    assert.ok(Number.isInteger(step[0]) && step[0] >= 0);
    assert.ok(Number.isInteger(step[1]) && step[1] > 0);
    assert.ok(step[0] + step[1] <= before.length);
  }
  assert.equal(apply(before, steps), after);
};

test('SCREEN-CHANGES round-trips around the 32-character matching boundary', () => {
  for (const size of [0, 1, 31, 32, 33, 63, 64, 65, 4096]) {
    const before = '0123456789abcdef'.repeat(256).slice(0, size);
    for (const at of [0, Math.floor(size / 2), size]) {
      roundTrip(before, before.slice(0, at) + 'Àṣẹ😀\n' + before.slice(at));
      roundTrip(before, before.slice(0, at) + before.slice(at + 17));
    }
    roundTrip(before, '');
    roundTrip('', before);
    roundTrip(before, before);
  }
});

test('SCREEN-CHANGES reconstructs rolling, reordered, and repeated chat text exactly', () => {
  let state = 0x12345678;
  const pick = (bound: number) => { state = (Math.imul(1664525, state) + 1013904223) >>> 0; return state % bound; };
  const chunks = ['repeat '.repeat(16), 'JSON: {"x":1}', '🚀 café\r\n', 'line\u2028text', '', '字'.repeat(65)];
  let before = chunks.join('\n');
  for (let i = 0; i < 500; i++) {
    const at = pick(before.length + 1);
    const cut = pick(96);
    const after = (before.slice(0, at) + chunks[pick(chunks.length)] + before.slice(at + cut)).slice(-8192);
    roundTrip(before, after);
    before = after;
  }
});

test('SCREEN-CHANGES rejects missing or stale base data and caps decoded length', () => {
  assert.throws(() => apply(undefined, ['new']), /Nothing to change/);
  assert.throws(() => apply('short', [[3, 3]]), /another text/);
  assert.equal(apply('abc', [[0, 3], 'de'], 5), 'abcde');
  assert.throws(() => apply('abc', [[0, 3], 'def'], 5), /Too long/);
  assert.throws(() => apply('abcd', [[0, 4], [0, 4]], 7), /Too long/);
});

test('SCREEN-CHANGES sends newest chat content first without mutating the source', () => {
  const messages = [
    { who: 'you', text: 'old'.repeat(50) },
    { who: 'assistant', text: 'middle' },
    { who: 'assistant', text: 'latest', detail: 'done' },
  ];
  const screen = { text: 'x'.repeat(500) + 'LATEST', messages, sessions: ['a', 'b', 'c'] };
  const original = structuredClone(screen);
  const partial = newest(screen, 100);
  assert.equal(partial.text, screen.text.slice(-100));
  assert.deepEqual(partial.messages, messages.slice(1));
  assert.deepEqual(partial.sessions, ['a']);
  assert.deepEqual(screen, original);
  assert.equal(newest(screen, 1_000_000), screen);
  const oversize = newest({ text: 'whole', messages: [{ text: 'x'.repeat(500), detail: 'detail' }] }, 32);
  assert.deepEqual(oversize.messages, [{ text: 'x'.repeat(32), detail: '' }]);
});

test('SCREEN-CHANGES adapts chunk size at latency thresholds and respects its caps', () => {
  assert.equal(nextStep(4000, 999), 16000);
  assert.equal(nextStep(4000, 1000), 4000);
  assert.equal(nextStep(4000, 3000), 4000);
  assert.equal(nextStep(4000, 3001), 2000);
  assert.equal(nextStep(200000, 10), 500000);
  assert.equal(nextStep(1000, 4000), 1000);
});

test('SCREEN-CHANGES marks identical text consistently, including Unicode', () => {
  const before = 'Conversation: Àṣẹ 😀';
  const after = before + '!';
  assert.match(mark(before), /^[0-9a-f]{16}$/);
  assert.equal(mark(before), mark(JSON.parse(JSON.stringify(before))));
  assert.notEqual(mark(before), mark(after));
});
