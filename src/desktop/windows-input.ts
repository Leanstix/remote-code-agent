import { setTimeout } from 'node:timers/promises';
import { windowsApi } from './windows-api.js';
import { nativeControls } from './native-controls.js';
import type { Bounds } from './input.js';

const keyCodes: Record<string, number> = {
  Enter: 13, Escape: 27, Up: 38, Down: 40, Left: 37, Right: 39, Tab: 9, Space: 32,
  Backspace: 8, Delete: 46, Insert: 45, Home: 36, End: 35, PageUp: 33, PageDown: 34,
};
const modifierCodes: Record<string, number> = { Control: 17, Alt: 18, Shift: 16, Meta: 91 };

export async function windowsInput(sourceId: string) {
  const value = sourceId.match(/^window:(\d+):\d+$/)?.[1];
  if (!value) throw new Error('Choose an exact Windows application window');
  const handle = BigInt(value);
  const api = windowsApi();
  const processId = [0];
  api.pid(handle, processId);
  const owner = processId[0];
  if (!owner) throw new Error('The selected Windows application is unavailable');
  function bounds(): Bounds {
    const current = [0];
    api.pid(handle, current);
    if (!api.isWindow(handle) || current[0] !== owner) throw new Error('The selected Windows window closed or was replaced');
    const rect = { left: 0, top: 0, right: 0, bottom: 0 };
    if (api.extendedRect(handle, 9, rect, 16) !== 0 && !api.rectOf(handle, rect)) throw new Error('Cannot read window bounds');
    return { x: rect.left, y: rect.top, width: rect.right - rect.left, height: rect.bottom - rect.top };
  }
  function focused() {
    bounds();
    if (api.foreground() !== handle) throw new Error('Application focus changed. Select the field and retry.');
  }
  return nativeControls({
    bounds, focused,
    async focus() {
      bounds();
      if (api.minimized(handle)) throw new Error('Restore the selected application window before sending input');
      if (api.foreground() === handle) return;
      if (!api.setForeground(handle)) {
        const thread = api.thread();
        const foregroundThread = api.pid(api.foreground(), [0]);
        const attached = api.attach(thread, foregroundThread, true);
        try { api.setForeground(handle); }
        finally { if (attached) api.attach(thread, foregroundThread, false); }
      }
      for (let attempt = 0; attempt < 20; attempt++) {
        if (api.foreground() === handle) return;
        await setTimeout(25);
      }
      focused();
    },
    move(point) {
      focused();
      if (!api.cursor(point.x, point.y)) throw new Error('Cannot position the Windows pointer');
      if (api.root(api.atPoint(point), 2) !== handle) throw new Error('Another window covers this point');
    },
    button(button, down) {
      if (down) focused();
      api.sendMouse(button === 'right' ? (down ? 8 : 16) : (down ? 2 : 4));
    },
    scroll(point, deltaX, deltaY) {
      focused(); api.cursor(point.x, point.y);
      if (api.root(api.atPoint(point), 2) !== handle) throw new Error('Another window covers the scroll position');
      if (deltaY) api.sendMouse(0x0800, -deltaY * 120);
      if (deltaX) api.sendMouse(0x1000, deltaX * 120);
    },
    key(key, modifiers) {
      const code = keyCodes[key] ?? (/^F\d+$/.test(key) ? 111 + Number(key.slice(1)) : key.charCodeAt(0));
      const pressed: number[] = [];
      try {
        for (const modifier of modifiers) { api.sendKeyboard(modifierCodes[modifier], 0, 0); pressed.push(modifierCodes[modifier]); }
        api.sendKeyboard(code, 0, 0);
      } finally {
        api.sendKeyboard(code, 0, 2);
        for (const modifier of pressed.reverse()) api.sendKeyboard(modifier, 0, 2);
      }
    },
    text(text) {
      for (let index = 0; index < text.length; index++) {
        focused();
        if (text[index] === '\n') { this.key('Enter', ['Shift']); continue; }
        api.sendKeyboard(0, text.charCodeAt(index), 4);
        api.sendKeyboard(0, text.charCodeAt(index), 6);
      }
    },
  });
}
