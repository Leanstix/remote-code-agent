import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sourceName } from '../src/source.js';

for (const [label, value, expected] of [
  ['ordinary titles', 'main: npm test', 'main: npm test'],
  ['exactly 160 characters', 'x'.repeat(160), 'x'.repeat(160)],
  ['longer assistant task titles', 'y'.repeat(400), 'y'.repeat(160)],
  ['surrounding whitespace', '  editor \n', 'editor'],
  ['blank titles', '   ', 'Shared source'],
  ['empty titles', '', 'Shared source'],
] as const) {
  test(`SOURCE-NAME keeps ${label} within the relay limit`, () => { assert.equal(sourceName(value), expected); });
}
