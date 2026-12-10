import { randomUUID } from 'node:crypto';
import { setTimeout } from 'node:timers/promises';
import { desktopWorker } from './desktop/worker.js';
import { shareSource } from './share.js';
import { windowControls } from './desktop/controls.js';

async function waitForDesktop(worker: ReturnType<typeof desktopWorker>) {
  for (let attempt = 0; attempt < 150; attempt++) {
    const result = worker.read();
    if (result.windows || result.frame) return result;
    await setTimeout(100);
  }
  throw new Error('Desktop capture timed out. Check the workstation display and screen-capture permissions.');
}

export async function listWindows() {
  const worker = desktopWorker('list');
  try { return (await waitForDesktop(worker)).windows!; }
  finally { worker.close(); }
}

export async function shareWindow(windowId: string, interactive = false) {
  const window = (await listWindows()).find(window => window.id === windowId);
  if (!window) throw new Error('Select an exact window ID from remote-code windows');
  const controls = interactive ? await windowControls(windowId) : undefined;
  const worker = desktopWorker('capture', windowId);
  const sourceId = randomUUID();
  const frames = new Map<number, { at: number; width: number; height: number }>();
  try {
    await waitForDesktop(worker);
    await shareSource({
      info: { id: sourceId, name: window.name.slice(0, 160), kind: 'window', interactive },
      async capture() {
        await controls?.validate();
        const frame = worker.read().frame;
        if (frame) {
          if (!frames.has(frame.frameId)) frames.set(frame.frameId, { at: Date.now(), width: frame.width, height: frame.height });
          for (const [id, stored] of frames) if (Date.now() - stored.at > 5000) frames.delete(id);
          return { ...frame, sourceId };
        }
      },
      async input(message) {
        if (!controls) throw new Error('This window is shared for viewing');
        if (['pointer', 'scroll', 'drag'].includes(message.type)) {
          const frame = frames.get(message.frameId!);
          const current = worker.read().frame;
          if (!frame || Date.now() - frame.at > 5000 || frame.width !== current?.width || frame.height !== current?.height) {
            throw new Error('The window image changed or expired. Wait for a current image before tapping.');
          }
        }
        await controls.input(message);
      },
      async close() { worker.close(); },
    });
  } finally { worker.close(); }
}
