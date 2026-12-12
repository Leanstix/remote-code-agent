import assert from 'node:assert/strict';
import { test } from 'node:test';
import { stallDetector } from '../src/desktop/stall.js';

function fixture() {
  let time = 1_000_000;
  const detector = stallDetector(10_000, 5000, () => time);
  const poll = (seconds: number) => { let result = false; for (let index = 0; index < seconds; index++) { time += 1000; result = detector.stalled(); } return result; };
  return { detector, poll, sleep: (milliseconds: number) => { time += milliseconds; } };
}

test('CAPTURE-STALL starting slowly is not a stall', () => { assert.equal(fixture().poll(60), false); });
test('CAPTURE-STALL ten silent seconds are allowed and the next is a stall', () => {
  const f = fixture(); f.detector.progress();
  assert.equal(f.poll(10), false); assert.equal(f.poll(1), true);
});
test('CAPTURE-STALL new images reset the allowance', () => {
  const f = fixture(); f.detector.progress();
  for (let index = 0; index < 5; index++) { assert.equal(f.poll(9), false); f.detector.progress(); }
});
test('CAPTURE-SLEEP waking after hours gives the helper time to resume', () => {
  const f = fixture(); f.detector.progress(); f.poll(2); f.sleep(3 * 60 * 60 * 1000);
  assert.equal(f.detector.stalled(), false);
  assert.equal(f.poll(5), false); f.detector.progress(); assert.equal(f.poll(5), false);
});
test('CAPTURE-SLEEP a helper that never resumes after waking is still reported', () => {
  const f = fixture(); f.detector.progress(); f.poll(2); f.sleep(60_000); f.detector.stalled();
  assert.equal(f.poll(11), true);
});
