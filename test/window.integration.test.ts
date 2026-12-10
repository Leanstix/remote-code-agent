import assert from 'node:assert/strict';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { once } from 'node:events';
import { setTimeout } from 'node:timers/promises';
import { test } from 'node:test';
import { listWindows } from '../src/windows.js';
import { desktopWorker } from '../src/desktop/worker.js';
import { x11Input, pixelPoint } from '../src/desktop/x11-input.js';

const display = process.env.REMOTE_CODE_TEST_DISPLAY;
test('capture an existing application and click its answer button at the current pointer position', {
  skip: !display && 'Set REMOTE_CODE_TEST_DISPLAY to an isolated X11 display with a window manager', timeout: 30_000,
}, async () => {
  const previous = process.env.DISPLAY;
  process.env.DISPLAY = display;
  const title = `Remote Code test ${process.pid}`;
  const fixture = spawn('xmessage', ['-display', display!, '-title', title, '-geometry', '500x320+40+40',
    '-buttons', 'Choose:2', 'Which option?'], { stdio: 'ignore' });
  let worker: ReturnType<typeof desktopWorker> | undefined;
  try {
    let window;
    for (let attempt = 0; attempt < 20; attempt++) {
      window = (await listWindows()).find(value => value.name === title);
      if (window) break;
      await setTimeout(100);
    }
    assert.ok(window, 'The application opened before the sharing adapter discovered it');
    worker = desktopWorker('capture', window.id);
    let frame;
    for (let attempt = 0; attempt < 100; attempt++) {
      frame = worker.read().frame;
      if (frame) break;
      await setTimeout(100);
    }
    assert.ok(frame);
    assert.ok(frame.width > 0 && frame.height > 0);
    assert.equal(Buffer.from(frame.jpeg, 'base64').subarray(0, 2).toString('hex'), 'ffd8');
    const controls = await x11Input(window.id);
    const point = pixelPoint(0.06, 0.94, 500, 320);
    await promisify(execFile)('xdotool', ['mousemove', '--window', window.id.split(':')[1], String(point.x), String(point.y)]);
    const exited = once(fixture, 'exit');
    await controls.input({ type: 'pointer', x: 0.06, y: 0.94, button: 'left' });
    assert.equal((await exited)[0], 2, 'The selected application received its answer button click');
    await assert.rejects(controls.validate(), /failed|replaced/);
  } finally {
    worker?.close(); fixture.kill();
    if (previous === undefined) delete process.env.DISPLAY;
    else process.env.DISPLAY = previous;
  }
});
