import { randomUUID } from 'node:crypto';
import { setTimeout } from 'node:timers/promises';
import { desktopWorker } from './desktop/worker.js';
import { shareSource } from './share.js';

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

export async function shareWindow(windowId: string) {
  const window = (await listWindows()).find(window => window.id === windowId);
  if (!window) throw new Error('Select an exact window ID from remote-code windows');
  const worker = desktopWorker('capture', windowId);
  const sourceId = randomUUID();
  try {
    await waitForDesktop(worker);
    await shareSource({
      info: { id: sourceId, name: window.name.slice(0, 160), kind: 'window', interactive: false },
      async capture() {
        const frame = worker.read().frame;
        if (frame) return { ...frame, sourceId };
      },
      async input() { throw new Error('This window is shared for viewing'); },
      async close() { worker.close(); },
    });
  } finally { worker.close(); }
}
