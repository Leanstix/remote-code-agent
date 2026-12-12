import koffi from 'koffi';
import jpeg from 'jpeg-js';
import { windowsApi } from './windows-api.js';
import { boundedJpeg } from './jpeg.js';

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
      const visible = { ...rectangle };
      let left = 0, top = 0, cropWidth = width, cropHeight = height;
      if (api.extendedRect(handle, 9, visible, 16) === 0) {
        left = Math.max(0, visible.left - rectangle.left);
        top = Math.max(0, visible.top - rectangle.top);
        cropWidth = Math.min(width - left, visible.right - visible.left);
        cropHeight = Math.min(height - top, visible.bottom - visible.top);
      }
      const scale = Math.min(1, 1440 / cropWidth, 1000 / cropHeight);
      const outputWidth = Math.max(1, Math.round(cropWidth * scale));
      const outputHeight = Math.max(1, Math.round(cropHeight * scale));
      const rgba = Buffer.alloc(outputWidth * outputHeight * 4);
      for (let y = 0; y < outputHeight; y++) {
        for (let x = 0; x < outputWidth; x++) {
          const from = ((top + Math.min(cropHeight - 1, Math.floor(y / scale))) * width
            + left + Math.min(cropWidth - 1, Math.floor(x / scale))) * 4;
          const to = (y * outputWidth + x) * 4;
          rgba[to] = pixels[from + 2]; rgba[to + 1] = pixels[from + 1];
          rgba[to + 2] = pixels[from]; rgba[to + 3] = 255;
        }
      }
      return { width: outputWidth, height: outputHeight,
        jpeg: boundedJpeg(quality => jpeg.encode({ data: rgba, width: outputWidth, height: outputHeight }, quality).data) };
    } finally {
      select(memory, previous); deleteObject(bitmap); deleteDC(memory); releaseDC(handle, dc);
    }
  };
}
