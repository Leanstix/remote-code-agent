import koffi from 'koffi';

export function windowsApi() {
  const user = koffi.load('user32.dll');
  const kernel = koffi.load('kernel32.dll');
  const dwm = koffi.load('dwmapi.dll');
  const point = koffi.struct({ x: 'int32_t', y: 'int32_t' });
  const rect = koffi.struct({ left: 'int32_t', top: 'int32_t', right: 'int32_t', bottom: 'int32_t' });
  const mouse = koffi.struct({ dx: 'int32_t', dy: 'int32_t', mouseData: 'uint32_t', flags: 'uint32_t', time: 'uint32_t', extra: 'uintptr_t' });
  const keyboard = koffi.struct({ vk: 'uint16_t', scan: 'uint16_t', flags: 'uint32_t', time: 'uint32_t', extra: 'uintptr_t' });
  const input = koffi.struct({ type: 'uint32_t', data: koffi.union({ mouse, keyboard }) });
  const fn = (signature: string) => user.func(signature);
  const send = user.func('SendInput', 'uint32_t', ['uint32_t', koffi.pointer(input), 'int']);
  try { fn('bool __stdcall SetProcessDpiAwarenessContext(void *)')(-4n); } catch { /* Older Windows uses the current DPI context. */ }
  return {
    point, rect,
    isWindow: fn('bool __stdcall IsWindow(void *)'),
    minimized: fn('bool __stdcall IsIconic(void *)'),
    pid: fn('uint32_t __stdcall GetWindowThreadProcessId(void *, _Out_ uint32_t *)'),
    foreground: fn('void * __stdcall GetForegroundWindow()'),
    setForeground: fn('bool __stdcall SetForegroundWindow(void *)'),
    show: fn('bool __stdcall ShowWindow(void *, int)'),
    attach: fn('bool __stdcall AttachThreadInput(uint32_t, uint32_t, bool)'),
    thread: kernel.func('uint32_t __stdcall GetCurrentThreadId()'),
    rectOf: user.func('GetWindowRect', 'bool', ['void *', koffi.out(koffi.pointer(rect))]),
    extendedRect: dwm.func('DwmGetWindowAttribute', 'int32_t', ['void *', 'uint32_t', koffi.out(koffi.pointer(rect)), 'uint32_t']),
    cursor: fn('bool __stdcall SetCursorPos(int, int)'),
    atPoint: user.func('WindowFromPoint', 'void *', [point]),
    root: fn('void * __stdcall GetAncestor(void *, uint32_t)'),
    sendKeyboard(vk: number, scan: number, flags: number) {
      const value = { type: 1, data: { keyboard: { vk, scan, flags, time: 0, extra: 0 } } };
      if (send(1, [value], koffi.sizeof(input)) !== 1) throw new Error('Windows rejected keyboard input. Check application privilege levels.');
    },
    sendMouse(flags: number, data = 0) {
      const value = { type: 0, data: { mouse: { dx: 0, dy: 0, mouseData: data >>> 0, flags, time: 0, extra: 0 } } };
      if (send(1, [value], koffi.sizeof(input)) !== 1) throw new Error('Windows rejected mouse input');
    },
  };
}
