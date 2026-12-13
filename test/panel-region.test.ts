import assert from 'node:assert/strict';
import { test } from 'node:test';
import jpeg from 'jpeg-js';
import { panelRegion } from '../src/desktop/region.js';

const width = 160, height = 80;
const data = Buffer.alloc(width * height * 4, 255);
for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
  const i = (y * width + x) * 4;
  data[i] = x < 100 ? 255 : 0;
  data[i + 1] = x < 100 ? 0 : 255;
  data[i + 2] = 0;
}
const frame = { type: 'frame' as const, frameId: 1, geometryVersion: 1, width, height, jpeg: jpeg.encode({ data, width, height }, 90).data.toString('base64') };

test('only panel pixels reach the encoded image and pointer coordinates return to that panel', () => {
  const panel = panelRegion(frame, { x: 104, y: 8, width: 48, height: 64 });
  const image = panel.capture(frame);
  assert.deepEqual([image.width, image.height], [48, 64]);
  const decoded = jpeg.decode(Buffer.from(image.jpeg, 'base64'));
  for (let i = 0; i < decoded.data.length; i += 4) {
    assert.ok(decoded.data[i] < 20 && decoded.data[i + 1] > 235, 'Editor pixels must be absent');
  }
  const result = panel.input({ type: 'pointer', x: 0, y: 1 }, frame);
  assert.equal(result.x, 104 / 159);
  assert.equal(result.y, 71 / 79);
  const drag = panel.input({ type: 'drag', points: [{ x: 0, y: 0 }, { x: 1, y: 1 }] }, frame);
  assert.deepEqual(drag.points, [{ x: 104 / 159, y: 8 / 79 }, { x: 151 / 159, y: 71 / 79 }]);
  assert.deepEqual(panel.input({ type: 'input', text: 'continue' }, frame), { type: 'input', text: 'continue' });
});

test('window resizing or changed capture geometry stops panel images and input', () => {
  const panel = panelRegion(frame, { x: 104, y: 8, width: 48, height: 64 });
  for (const changed of [{ ...frame, width: 170 }, { ...frame, geometryVersion: 2 }]) {
    assert.throws(() => panel.capture(changed), /changed size/);
    assert.throws(() => panel.input({ type: 'input', text: 'continue' }, changed), /changed size/);
  }
  assert.throws(() => panel.input({ type: 'pointer', x: -0.1, y: 0 }, frame), /leaves/);
  assert.throws(() => panelRegion(frame, { x: 140, y: 0, width: 40, height: 40 }), /inside/);
});
