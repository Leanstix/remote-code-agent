import assert from 'node:assert/strict';
import { once } from 'node:events';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { answerKeepUnlocked } from '../src/desktop/awake.js';

test('UNLOCKED helpers apply each request, report refusals and ignore everything else', async () => {
  const input = new PassThrough(), answers: object[] = [], applied: boolean[] = [];
  answerKeepUnlocked(on => {
    if (applied.length === 2) throw new Error('Refused '.repeat(60));
    applied.push(on);
  }, input, message => answers.push(message));
  for (const message of [{ requestId: 'a', keepUnlocked: true }, { choose: 3 }, { requestId: 'b', input: { type: 'key', key: 'Enter' } },
    { requestId: 'c', keepUnlocked: 'yes' }, { requestId: 'd', keepUnlocked: false }, { requestId: 'e', keepUnlocked: true }]) input.write(JSON.stringify(message) + '\n');
  input.end(); await once(input, 'close'); await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(applied, [true, false]);
  assert.deepEqual(answers.slice(0, 2), [{ type: 'result', requestId: 'a', ok: true }, { type: 'result', requestId: 'd', ok: true }]);
  assert.equal(answers.length, 3);
  assert.equal((answers[2] as { error: string }).error.length, 200, 'The relay accepts at most 200 characters');
});
