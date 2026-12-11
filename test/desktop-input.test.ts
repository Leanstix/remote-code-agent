import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dragPoints, shortcut, scrollSteps, textInput } from '../src/desktop/input.js';

test('primary shortcuts map to the platform and legacy interrupt remains Control+C', () => {
  assert.deepEqual(shortcut({ type: 'key', key: 'A', modifiers: ['Primary'] }, 'darwin'), { key: 'A', modifiers: ['Meta'] });
  assert.deepEqual(shortcut({ type: 'key', key: 'A', modifiers: ['Primary', 'Control'] }, 'win32'), { key: 'A', modifiers: ['Control'] });
  assert.deepEqual(shortcut({ type: 'key', key: 'C-c' }, 'darwin'), { key: 'C', modifiers: ['Control'] });
});
test('multiline text preserves line breaks and tabs and normalizes Windows line endings', () => {
  assert.equal(textInput({ type: 'input', text: 'first\r\n\tsecond\nthird' }), 'first\n\tsecond\nthird');
  assert.throws(() => textInput({ type: 'input', text: 'bad\x00text' }));
});
test('drag paths and scrolling reject unbounded movement', () => {
  assert.equal(dragPoints({ type: 'drag', points: [{ x: 0, y: 0 }, { x: 1, y: 1 }] }).delay, 500);
  assert.throws(() => dragPoints({ type: 'drag', points: [{ x: -1, y: 0 }, { x: 0, y: 0 }] }));
  assert.throws(() => dragPoints({ type: 'drag', points: [{ x: 0, y: 0 }, { x: 1, y: 1 }], durationMs: 10_000 }));
  assert.deepEqual(scrollSteps({ type: 'scroll', deltaY: 3 }), { deltaX: 0, deltaY: 3 });
  assert.throws(() => scrollSteps({ type: 'scroll', deltaY: 21 }));
});
