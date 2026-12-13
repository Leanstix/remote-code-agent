import { setTimeout } from 'node:timers/promises';
import koffi from 'koffi';
import { answerKeepUnlocked } from './awake.js';
import { windowsCapture } from './windows-capture.js';
const [, , , sourceId, parentPid] = process.argv;
const emit = (message: object) => process.stdout.write(`REMOTE_CODE:${JSON.stringify(message)}\n`);
let stopped = false;
process.on('SIGTERM', () => { stopped = true; });
process.stdin.resume();
process.stdin.on('end', () => { stopped = true; });
try {
  const capture = windowsCapture(sourceId);
  const execution = koffi.load('kernel32.dll').func('uint32_t __stdcall SetThreadExecutionState(uint32_t)');
  // Continuous, with the system and display required. Windows drops it when this process ends.
  answerKeepUnlocked(on => {
    if (!execution(on ? 0x80000003 : 0x80000000)) throw new Error('Windows did not allow the computer to be kept unlocked');
  }, process.stdin, emit);
  let frameId = 0;
  while (!stopped) {
    try { process.kill(Number(parentPid), 0); } catch { break; }
    const image = await capture();
    emit({ type: 'frame', frameId: ++frameId, ...image });
    await setTimeout(200);
  }
} catch (error) {
  emit({ type: 'error', error: (error as Error).message });
  process.exitCode = 1;
}
process.stdin.destroy();
