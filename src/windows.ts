import { randomUUID } from 'node:crypto';
import { setTimeout } from 'node:timers/promises';
import { desktopWorker, isWayland } from './desktop/worker.js';
import { shareSource } from './share.js';
import { sourceName } from './source.js';
import { windowControls } from './desktop/controls.js';
import { createInterface } from 'node:readline/promises';
import { isGnome } from './gnome.js';
import type { Choices } from './desktop/worker.js';

async function waitForDesktop(worker: ReturnType<typeof desktopWorker>, portal = false) {
  for (let attempt = 0; attempt < (portal ? 2400 : 150); attempt++) {
    const result = worker.read();
    if (result.windows || result.frame) return result;
    await setTimeout(100);
  }
  throw new Error('Desktop capture timed out. Check the workstation display and screen-capture permissions.');
}

export async function listWindows() {
  if (isWayland()) return [{ id: 'portal:window', name: 'Choose an application window in the system picker' }];
  const worker = desktopWorker('list');
  try { return (await waitForDesktop(worker)).windows!; }
  finally { worker.close(); }
}

// The system picker does not say which window was chosen, so ask when several look alike.
export async function identifyWindow({ helped, windows }: Choices, ask?: (question: string) => Promise<string>) {
  if (!helped) {
    console.log(isGnome()
      ? 'Keep this window in front: clicks and typing go to whichever window is on top. Run remote-code setup once to have it brought forward for you.'
      : 'Keep this window in front: clicks and typing go to whichever window is on top.');
    return;
  }
  if (windows.length < 2) return windows[0];
  if (ask) {
    console.log('Several windows have that size. Which one did you choose?');
    windows.forEach((window, index) => console.log(`  ${index + 1}. ${window.title || 'Untitled window'}`));
    for (let attempt = 0; attempt < 3; attempt++) {
      const chosen = windows[Number((await ask('Number: ')).trim()) - 1];
      if (chosen) return chosen;
    }
  }
  console.log('The window was not identified. Keep it in front: clicks and typing go to whichever window is on top.');
}

async function askInTerminal(question: string) {
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  try { return await terminal.question(question); } finally { terminal.close(); }
}

export async function shareWindow(windowId: string, interactive = false, keepUnlocked = false) {
  const window = (await listWindows()).find(window => window.id === windowId);
  if (!window) throw new Error('Select an exact window ID from remote-code windows');
  const portal = windowId === 'portal:window';
  const controls = interactive && !portal ? await windowControls(windowId) : undefined;
  if (portal) console.log('Choose a window in the system picker, then press Share.' + (interactive ? ' Turn on "Allow Remote Interaction" there so clicks and typing work.' : ''));
  const worker = desktopWorker('capture', windowId, { interactive });
  const sourceId = randomUUID();
  const frames = new Map<number, { at: number; width: number; height: number; version?: number }>();
  try {
    const { choices } = await waitForDesktop(worker, portal);
    const picked = choices && await identifyWindow(choices, process.stdin.isTTY ? askInTerminal : undefined);
    if (picked) worker.choose(picked.id);
    if (keepUnlocked) {
      try { await worker.keepUnlocked(true); }
      catch (error) { keepUnlocked = false; console.error((error as Error).message); }
    }
    let sent = -1;
    await shareSource({
      info: { id: sourceId, name: sourceName(portal ? picked?.title || 'Shared window' : window.name), kind: 'window', interactive, keepUnlocked },
      async capture() {
        await controls?.validate();
        const frame = worker.read().frame;
        if (frame) {
          // Desktops send a picture only when something changes, so the latest one stays valid.
          frames.set(frame.frameId, { at: Date.now(), width: frame.width, height: frame.height, version: frame.geometryVersion });
          for (const [id, stored] of frames) if (Date.now() - stored.at > 5000) frames.delete(id);
          if (frame.frameId === sent) return;
          sent = frame.frameId;
          return { ...frame, sourceId };
        }
      },
      async input(message) {
        if (!interactive) throw new Error('This window is shared for viewing');
        if (['pointer', 'scroll', 'drag'].includes(message.type)) {
          const frame = frames.get(message.frameId!);
          const current = worker.read().frame;
          if (!frame || Date.now() - frame.at > 5000 || frame.width !== current?.width || frame.height !== current?.height
            || frame.version !== current?.geometryVersion) {
            throw new Error('The window image changed or expired. Wait for a current image before tapping.');
          }
        }
        if (portal) await worker.input(message); else await controls!.input(message);
      },
      keepUnlocked: on => worker.keepUnlocked(on),
      async close() { worker.close(); },
    });
  } finally { worker.close(); }
}
