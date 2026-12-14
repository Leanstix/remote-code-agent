import { test } from 'node:test';
import assert from 'node:assert/strict';
import { steadySize } from '../src/desktop/steady.js';

function captures(...sizes: string[]) {
  let taken = 0;
  const next = steadySize(async () => sizes[Math.min(taken++, sizes.length - 1)], size => size);
  return { next, taken: () => taken };
}

test('a single picture of another size is replaced, also when it is the first one', async () => {
  const later = captures('975', '975', '979', '975', '975');
  assert.equal(await later.next(), '975'); assert.equal(await later.next(), '975'); assert.equal(later.taken(), 4);
  assert.equal(await later.next(), '975'); assert.equal(later.taken(), 5, 'A steady window is captured once each time');
  assert.equal(await captures('979', '975').next(), '975');
});

test('a resized window is reported at once, and one that keeps changing is not waited for', async () => {
  const resized = captures('975', '975', '855', '855');
  assert.equal(await resized.next(), '975'); assert.equal(await resized.next(), '855'); assert.equal(resized.taken(), 4);
  const dragged = captures('975', '975', '1', '2', '3', '4', '5');
  await dragged.next(); assert.equal(await dragged.next(), '4');
});

test('a capture that fails is not hidden', async () => {
  let taken = 0;
  await assert.rejects(steadySize(async () => { if (taken++) throw new Error('closed'); return 'a'; }, size => size)(), /closed/);
});
