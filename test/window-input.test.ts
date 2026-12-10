import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pixelPoint, windowGeometry } from '../src/desktop/x11-input.js';

test('scaled taps stay within the selected window, including the last pixel', () => {
  assert.deepEqual(pixelPoint(0, 0, 800, 600), { x: 0, y: 0 });
  assert.deepEqual(pixelPoint(1, 1, 800, 600), { x: 799, y: 599 });
  assert.deepEqual(pixelPoint(0.5, 0.5, 801, 601), { x: 400, y: 300 });
  for (const x of [-0.01, 1.01, NaN, Infinity]) assert.throws(() => pixelPoint(x, 0.5, 800, 600));
});

test('window coordinates use the client origin below the window manager title bar', () => {
  const geometry = windowGeometry(`Parent window id: 0xe00175\nAbsolute upper-left X: 31\nAbsolute upper-left Y: 52\nWidth: 700\nHeight: 450`);
  assert.deepEqual(geometry, { x: 31, y: 52, width: 700, height: 450, parent: 14680437 });
});
