import { setTimeout } from 'node:timers/promises';
import { windowsCapture } from './windows-capture.js';
const [, , , sourceId, parentPid] = process.argv;
const emit = (message: object) => process.stdout.write(`REMOTE_CODE:${JSON.stringify(message)}\n`);
let stopped = false;
process.on('SIGTERM', () => { stopped = true; });
process.stdin.resume();
process.stdin.on('end', () => { stopped = true; });
try {
  const capture = windowsCapture(sourceId);
  let frameId = 0;
  while (!stopped) {
    try { process.kill(Number(parentPid), 0); } catch { break; }
    const image = await capture();
    emit({ type: 'frame', frameId: ++frameId, ...image });
    await setTimeout(750);
  }
} catch (error) {
  emit({ type: 'error', error: (error as Error).message });
  process.exitCode = 1;
}
process.stdin.destroy();
