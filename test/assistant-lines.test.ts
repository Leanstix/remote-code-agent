import assert from 'node:assert/strict';
import { once } from 'node:events';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { eachLine } from '../src/assistants/lines.ts';

async function readLines(chunks: Buffer[]) {
  const stream = new PassThrough();
  const received: Buffer[] = [];
  const ended = once(stream, 'end');
  eachLine(stream, line => received.push(line));
  for (const chunk of chunks) stream.write(chunk);
  stream.end();
  await ended;
  return received;
}

test('ASSISTANT-LINES preserves JSON records across every possible two-chunk split', async () => {
  const records = [
    JSON.stringify({ type: 'message', text: 'Àṣẹ 😀 \u2028 \u2029 \r \n' }) + '\n',
    JSON.stringify({ type: 'result', text: '第二条' }) + '\n',
    JSON.stringify({ type: 'waiting', text: 'Done' }) + '\n',
  ].map(text => Buffer.from(text));
  const bytes = Buffer.concat(records);
  for (let offset = 0; offset <= bytes.length; offset++) {
    const actual = await readLines([bytes.subarray(0, offset), bytes.subarray(offset)]);
    assert.deepEqual(actual, records, 'split at byte ' + offset);
  }
  assert.deepEqual(await readLines([...bytes].map(byte => Buffer.from([byte]))), records);
});

test('ASSISTANT-LINES does not emit partial records before the delimiter', async () => {
  const stream = new PassThrough(), received: string[] = [];
  const ended = once(stream, 'end');
  eachLine(stream, line => received.push(line.toString('utf8')));
  stream.write(Buffer.from('{"id":'));
  assert.deepEqual(received, []);
  stream.write(Buffer.from('1}\n{"id":2'));
  assert.deepEqual(received, ['{"id":1}\n']);
  stream.end(Buffer.from('}'));
  await ended;
  assert.deepEqual(received, ['{"id":1}\n', '{"id":2}\n']);
});

test('ASSISTANT-LINES emits no phantom record at EOF or with an empty stream', async () => {
  assert.deepEqual(await readLines([]), []);
  assert.deepEqual(await readLines([Buffer.alloc(0)]), []);
  assert.deepEqual(await readLines([Buffer.from('one\n')]), [Buffer.from('one\n')]);
});

test('ASSISTANT-LINES preserves blank records and non-LF separators verbatim', async () => {
  const input = Buffer.from('\n\r\n\u2028\u2029\rtext\n\n');
  assert.deepEqual(await readLines([input]), ['\n', '\r\n', '\u2028\u2029\rtext\n', '\n'].map(text => Buffer.from(text)));
});

test('ASSISTANT-LINES reassembles a large fragmented record exactly once', async () => {
  const record = Buffer.from(JSON.stringify({ type: 'response', text: 'A😀é'.repeat(8192) }) + '\n');
  const chunks: Buffer[] = [];
  for (let at = 0; at < record.length; at += 257) chunks.push(record.subarray(at, at + 257));
  assert.deepEqual(await readLines(chunks), [record]);
});
