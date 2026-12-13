import { randomUUID } from 'node:crypto';
import { setTimeout } from 'node:timers/promises';
import { desktopWorker, isWayland } from './desktop/worker.js';
import { shareSource } from './share.js';
import { sourceName } from './source.js';
import { windowControls } from './desktop/controls.js';
import { createInterface } from 'node:readline/promises';
import { isGnome, listGnomeWindows } from './gnome.js';
import type { Choices } from './desktop/worker.js';
import { panelRegion } from './desktop/region.js';
import { selectRegion } from './desktop/select-region.js';

async function waitForDesktop(worker: ReturnType<typeof desktopWorker>, portal = false) {
  for (let attempt = 0; attempt < (portal ? 2400 : 150); attempt++) {
    const result = worker.read();
    if (result.windows || result.frame) return result;
    await setTimeout(100);
  }
  throw new Error('Desktop capture timed out. Check the workstation display and screen-capture permissions.');
}

export async function listWindows(aiPanel = false) {
  if (isWayland()) return aiPanel ? listGnomeWindows() : [{ id: 'portal:window', name: 'Choose an application window in the system picker' }];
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

export async function shareWindow(windowId: string, interactive = false, keepUnlocked = false, select = selectRegion) {
  const focusWindow = /^gnome:(\d+)$/.exec(windowId)?.[1];
  const window = (await listWindows(!!focusWindow)).find(window => window.id === windowId);
  if (!window) throw new Error('Select an exact window ID from remote-code windows');
  const portal = windowId === 'portal:window' || !!focusWindow;
  const controls = interactive && !portal ? await windowControls(windowId) : undefined;
  if (portal) console.log((focusWindow ? `Choose the detached AI chat window “${sourceName(window.name)}” in the system picker, then press Share.`
    : 'Choose a window in the system picker, then press Share.') + (interactive ? ' Turn on "Allow Remote Interaction" there so clicks and typing work.' : ''));
  const worker = desktopWorker('capture', portal ? 'portal:window' : windowId, { interactive, focusWindow });
  const sourceId = randomUUID();
  const frames = new Map<number, { at: number; width: number; height: number; version?: number }>();
  try {
    const { choices, frame: initial } = await waitForDesktop(worker, portal);
    const picked = choices && await identifyWindow(choices, process.stdin.isTTY ? askInTerminal : undefined);
    if (picked) worker.choose(picked.id);
    if (!initial) throw new Error('Wait for the window image before selecting the AI panel.');
    console.log('Select only the AI chat panel in the local preview, then press Share selected panel.');
    const panel = panelRegion(initial, await select(initial));
    // Validate the preview before publishing a source or sending any image to the relay.
    panel.capture(initial);
    if (keepUnlocked) {
      try { await worker.keepUnlocked(true); }
      catch (error) { keepUnlocked = false; console.error((error as Error).message); }
    }
    let sent: ReturnType<typeof worker.read>['frame'];
    let validatedAt = 0;
    await shareSource({
      info: { id: sourceId, name: sourceName(`AI panel · ${portal ? picked?.title || 'VS Code' : window.name}`), kind: 'window', interactive, keepUnlocked },
      async capture() {
        const original = worker.read().frame;
        if (!original) return;
        const frame = panel.capture(original);
        // Repeated captures on a still window keep the displayed frame valid without
        // sending the same JPEG again. Changed geometry always needs a new frame ID.
        const unchanged = sent && (frame.frameId === sent.frameId
          || (frame.width === sent.width && frame.height === sent.height
            && frame.geometryVersion === sent.geometryVersion && frame.jpeg === sent.jpeg));
        const now = Date.now();
        if (controls && (!unchanged || now - validatedAt >= 1000)) {
          await controls.validate();
          validatedAt = now;
        }
        const displayed = unchanged ? sent! : frame;
        sent = displayed;
        frames.set(displayed.frameId, { at: now, width: displayed.width, height: displayed.height, version: displayed.geometryVersion });
        for (const [id, stored] of frames) if (now - stored.at > 5000) frames.delete(id);
        if (!unchanged) return { ...displayed, sourceId };
      },
      async input(message) {
        if (!interactive) throw new Error('This window is shared for viewing');
        if (['pointer', 'scroll', 'drag'].includes(message.type)) {
          const frame = frames.get(message.frameId!);
          const original = worker.read().frame;
          const current = original && panel.capture(original);
          if (!frame || Date.now() - frame.at > 5000 || frame.width !== current?.width || frame.height !== current?.height
            || frame.version !== current?.geometryVersion) {
            throw new Error('The window image changed or expired. Wait for a current image before tapping.');
          }
        }
        const current = worker.read().frame;
        if (!current) throw new Error('Wait for a current AI panel image.');
        const input = panel.input(message, current);
        if (portal) await worker.input(input); else await controls!.input(input);
      },
      keepUnlocked: on => worker.keepUnlocked(on),
      async close() { worker.close(); },
    });
  } finally { worker.close(); }
}
