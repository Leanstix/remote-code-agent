import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomBytes } from 'node:crypto';
import jpeg from 'jpeg-js';
import { boundedJpeg, maximumJpegLength } from '../src/desktop/jpeg.js';

test('JPEG-QUALITY ordinary windows keep the best quality', () => {
  const used: number[] = [];
  assert.equal(boundedJpeg(quality => { used.push(quality); return Buffer.from('image'); }), Buffer.from('image').toString('base64'));
  assert.deepEqual(used, [70]);
});
test('JPEG-LIMIT quality falls only until the encoded image fits', () => {
  const used: number[] = [];
  const result = boundedJpeg(quality => { used.push(quality); return Buffer.alloc(quality * 3); }, 140);
  assert.deepEqual(used, [70, 50, 35]); assert.equal(result.length, 140);
});
test('JPEG-LIMIT an image that cannot fit fails explicitly', () => {
  assert.throws(() => boundedJpeg(() => Buffer.alloc(1000), 100), /exceeds the supported image size/);
});
test('JPEG-WORST a full-size window of pure noise still produces a deliverable image', { timeout: 60_000 }, () => {
  const [width, height] = [1440, 1000];
  const data = randomBytes(width * height * 4);
  assert.ok(jpeg.encode({ data, width, height }, 70).data.length * 4 / 3 > maximumJpegLength, 'The case must exceed the limit at normal quality');
  const image = boundedJpeg(quality => jpeg.encode({ data, width, height }, quality).data);
  assert.ok(image.length <= maximumJpegLength);
  assert.match(image, /^\/9j\//);
});
