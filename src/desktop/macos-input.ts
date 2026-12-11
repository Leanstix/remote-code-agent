import { setTimeout } from 'node:timers/promises';
import { macosApi } from './macos-api.js';
import { nativeControls } from './native-controls.js';
import type { Bounds, Point } from './input.js';

const codes: Record<string, number> = {
  A: 0, B: 11, C: 8, D: 2, E: 14, F: 3, G: 5, H: 4, I: 34, J: 38, K: 40, L: 37,
  M: 46, N: 45, O: 31, P: 35, Q: 12, R: 15, S: 1, T: 17, U: 32, V: 9, W: 13, X: 7, Y: 16, Z: 6,
  '0': 29, '1': 18, '2': 19, '3': 20, '4': 21, '5': 23, '6': 22, '7': 26, '8': 28, '9': 25,
  Enter: 36, Escape: 53, Up: 126, Down: 125, Left: 123, Right: 124, Tab: 48, Space: 49,
  Backspace: 51, Delete: 117, Insert: 114, Home: 115, End: 119, PageUp: 116, PageDown: 121,
  F1: 122, F2: 120, F3: 99, F4: 118, F5: 96, F6: 97, F7: 98, F8: 100, F9: 101, F10: 109, F11: 103, F12: 111,
};
const flags: Record<string, number> = { Shift: 1 << 17, Control: 1 << 18, Alt: 1 << 19, Meta: 1 << 20 };

export async function macosInput(sourceId: string) {
  const id = Number(sourceId.match(/^window:(\d+):\d+$/)?.[1]);
  if (!Number.isSafeInteger(id)) throw new Error('Choose an exact macOS application window');
  const api = macosApi();
  if (!api.trusted()) throw new Error('Allow Accessibility for the terminal running Remote Code in macOS System Settings.');
  function metadata() {
    const list = api.windows(8, id) as bigint;
    try {
      if (!list || api.count(list) !== 1) throw new Error('The selected macOS application window closed');
      const info = api.item(list, 0) as bigint;
      const rectangle = api.get(info, 'kCGWindowBounds');
      const number = (key: string) => api.number(api.get(rectangle, key));
      return { owner: api.number(api.get(info, 'kCGWindowOwnerPID')),
        bounds: { x: number('X'), y: number('Y'), width: number('Width'), height: number('Height') } };
    } finally { if (list) api.release(list); }
  }
  const owner = metadata().owner;
  function bounds(): Bounds {
    const current = metadata();
    if (current.owner !== owner) throw new Error('The selected macOS window was replaced');
    return current.bounds;
  }
  function focused() {
    bounds();
    const application = api.application(owner) as bigint;
    let window: bigint | undefined;
    let frontmost: bigint | undefined;
    try {
      frontmost = api.attribute(application, 'AXFrontmost');
      if (frontmost !== api.trueValue) throw new Error('Application focus changed');
      window = api.attribute(application, 'AXFocusedWindow');
      const value = [0];
      if (api.windowId(window, value) !== 0 || value[0] !== id) throw new Error('The selected application window lost focus');
    } finally {
      if (window) api.release(window);
      if (frontmost) api.release(frontmost);
      api.release(application);
    }
  }
  let heldButton: 'left' | 'right' = 'left';
  let position: Point = { x: 0, y: 0 };
  function post(event: bigint) {
    if (!event) throw new Error('macOS could not create an input event');
    try { api.post(0, event); } finally { api.release(event); }
  }
  return nativeControls({
    bounds, focused,
    async focus() {
      bounds();
      const application = api.application(owner) as bigint;
      let list: bigint | undefined;
      try {
        list = api.attribute(application, 'AXWindows');
        let matched = false;
        for (let index = 0; index < api.count(list); index++) {
          const window = api.item(list, index) as bigint;
          const value = [0];
          if (api.windowId(window, value) === 0 && value[0] === id) {
            api.set(application, 'AXFrontmost', api.trueValue);
            api.raise(window); api.set(application, 'AXFocusedWindow', window); matched = true; break;
          }
        }
        if (!matched) throw new Error('macOS Accessibility cannot identify the selected window');
      } finally { if (list) api.release(list); api.release(application); }
      for (let attempt = 0; attempt < 20; attempt++) {
        try { focused(); return; } catch { await setTimeout(25); }
      }
      focused();
    },
    move(point, dragging) {
      focused(); position = point;
      const event = api.mouse(null, dragging ? (heldButton === 'right' ? 7 : 6) : 5, point, 0) as bigint;
      api.flags(event, 0); post(event);
    },
    button(button, down) {
      if (down) { focused(); heldButton = button; }
      const event = api.mouse(null, button === 'right' ? (down ? 3 : 4) : (down ? 1 : 2), position, button === 'right' ? 1 : 0) as bigint;
      api.flags(event, 0); api.integer(event, 1, 1); post(event);
    },
    scroll(point, deltaX, deltaY) {
      focused(); position = point;
      const move = api.mouse(null, 5, point, 0) as bigint;
      api.flags(move, 0); post(move);
      const event = api.scroll(null, 1, 2, -deltaY, 'int', -deltaX) as bigint;
      api.flags(event, 0); api.location(event, point); post(event);
    },
    async key(key, modifiers) {
      const mask = modifiers.reduce((value, name) => value | flags[name], 0);
      for (const down of [true, false]) {
        const event = api.keyboard(null, codes[key], down) as bigint;
        api.flags(event, down ? mask : 0); post(event);
      }
      // Cocoa key equivalents can update selection after the event is queued.
      await setTimeout(50);
    },
    async text(text) {
      for (const character of text) {
        focused();
        if (character === '\n') { await this.key('Enter', ['Shift']); continue; }
        const bytes = Buffer.from(character, 'utf16le');
        const event = api.keyboard(null, 0, true) as bigint;
        api.flags(event, 0); api.unicode(event, bytes.length / 2, bytes); post(event);
        const released = api.keyboard(null, 0, false) as bigint;
        api.flags(released, 0); api.unicode(released, bytes.length / 2, bytes); post(released);
        await setTimeout(2);
      }
    },
  });
}
