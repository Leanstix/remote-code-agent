import koffi from 'koffi';
import { nativeImage } from 'electron';
import { windowsApi } from './windows-api.js';

export function windowsCapture(sourceId: string) {
  const id = sourceId.match(/^window:(\d+):\d+$/)?.[1];
  if (!id) throw new Error('Choose an exact Windows application window');
  const handle = BigInt(id);
  const api = windowsApi();
  const user = koffi.load('user32.dll');
  const gdi = koffi.load('gdi32.dll');
  const windowDC = user.func('void * __stdcall GetWindowDC(void *)');
  const releaseDC = user.func('int __stdcall ReleaseDC(void *, void *)');
  const print = user.func('bool __stdcall PrintWindow(void *, void *, uint32_t)');
  const createDC = gdi.func('void * __stdcall CreateCompatibleDC(void *)');
  const createBitmap = gdi.func('void * __stdcall CreateCompatibleBitmap(void *, int, int)');
  const select = gdi.func('void * __stdcall SelectObject(void *, void *)');
  const deleteDC = gdi.func('bool __stdcall DeleteDC(void *)');
  const deleteObject = gdi.func('bool __stdcall DeleteObject(void *)');
  const bits = gdi.func('int __stdcall GetDIBits(void *, void *, uint32_t, uint32_t, _Out_ uint8_t *, void *, uint32_t)');
  const pid = [0]; api.pid(handle, pid);
  const owner = pid[0];
  return async () => {
    const current = [0]; api.pid(handle, current);
    if (!owner || !api.isWindow(handle) || current[0] !== owner) throw new Error('The selected Windows window closed or was replaced');
    const rectangle = { left: 0, top: 0, right: 0, bottom: 0 };
    if (!api.rectOf(handle, rectangle)) throw new Error('Windows could not read the selected window bounds');
    const width = rectangle.right - rectangle.left;
    const height = rectangle.bottom - rectangle.top;
    if (width < 1 || height < 1 || width * height > 67_108_864) throw new Error('The window cannot be captured at its current size');
    const dc = windowDC(handle);
    const memory = createDC(dc);
    const bitmap = createBitmap(dc, width, height);
    if (!dc || !memory || !bitmap) {
      if (bitmap) deleteObject(bitmap);
      if (memory) deleteDC(memory);
      if (dc) releaseDC(handle, dc);
      throw new Error('Windows could not allocate a window capture surface');
    }
    const previous = select(memory, bitmap);
    try {
      await new Promise<void>((resolve, reject) => {
        print.async(handle, memory, 2, (error: Error | null, success: boolean) => {
          if (error) reject(error); else if (!success) reject(new Error('Windows refused capture of this application')); else resolve();
        });
      });
      select(memory, previous);
      const info = Buffer.alloc(40);
      info.writeUInt32LE(40, 0); info.writeInt32LE(width, 4); info.writeInt32LE(-height, 8);
      info.writeUInt16LE(1, 12); info.writeUInt16LE(32, 14);
      const pixels = Buffer.alloc(width * height * 4);
      if (bits(dc, bitmap, 0, height, pixels, info, 0) !== height) throw new Error('Windows could not read the application image');
      for (let index = 3; index < pixels.length; index += 4) pixels[index] = 255;
      let image = nativeImage.createFromBitmap(pixels, { width, height });
      const visible = { ...rectangle };
      if (api.extendedRect(handle, 9, visible, 16) === 0) {
        const x = Math.max(0, visible.left - rectangle.left);
        const y = Math.max(0, visible.top - rectangle.top);
        image = image.crop({ x, y, width: Math.min(width - x, visible.right - visible.left),
          height: Math.min(height - y, visible.bottom - visible.top) });
      }
      const size = image.getSize();
      const scale = Math.min(1, 1440 / size.width, 1000 / size.height);
      return scale < 1 ? image.resize({ width: Math.round(size.width * scale), height: Math.round(size.height * scale) }) : image;
    } finally {
      select(memory, previous); deleteObject(bitmap); deleteDC(memory); releaseDC(handle, dc);
    }
  };
}
