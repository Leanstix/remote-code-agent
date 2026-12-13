import jpeg from 'jpeg-js';
import { boundedJpeg } from './jpeg.js';
import type { WindowFrame } from './worker.js';
import type { SourceInput } from '../source.js';

export type Region = { x: number; y: number; width: number; height: number };

export function panelRegion(frame: WindowFrame, region: Region) {
  const { x, y, width, height } = region;
  if (![x, y, width, height].every(Number.isInteger) || x < 0 || y < 0 || width < 32 || height < 32
    || x + width > frame.width || y + height > frame.height) throw new Error('Select a panel inside the window.');
  const original = { width: frame.width, height: frame.height, version: frame.geometryVersion };
  let previous: WindowFrame | undefined;
  let cropped: WindowFrame;
  function validate(current: WindowFrame) {
    if (current.width !== original.width || current.height !== original.height || current.geometryVersion !== original.version) {
      throw new Error('The shared window changed size. Share again and select the AI panel.');
    }
  }
  return {
    capture(current: WindowFrame) {
      validate(current);
      if (previous?.jpeg === current.jpeg) return { ...cropped, frameId: current.frameId };
      const decoded = jpeg.decode(Buffer.from(current.jpeg, 'base64'), { maxMemoryUsageInMB: 64 });
      if (decoded.width !== original.width || decoded.height !== original.height) throw new Error('The window image dimensions changed.');
      const data = Buffer.alloc(width * height * 4);
      for (let row = 0; row < height; row++) {
        const offset = ((y + row) * decoded.width + x) * 4;
        data.set(decoded.data.subarray(offset, offset + width * 4), row * width * 4);
      }
      cropped = { ...current, width, height, jpeg: boundedJpeg(quality => jpeg.encode({ data, width, height }, quality).data) };
      previous = current;
      return cropped;
    },
    input(message: SourceInput, current: WindowFrame): SourceInput {
      validate(current);
      const point = ({ x: px, y: py }: { x: number; y: number }) => {
        if (![px, py].every(value => Number.isFinite(value) && value >= 0 && value <= 1)) throw new Error('Input leaves the AI panel.');
        return { x: (x + px * (width - 1)) / Math.max(1, original.width - 1),
          y: (y + py * (height - 1)) / Math.max(1, original.height - 1) };
      };
      if (message.type === 'drag') return { ...message, points: message.points!.map(point) };
      if (message.type === 'pointer' || message.type === 'scroll') return { ...message, ...point({ x: message.x!, y: message.y! }) };
      return message;
    },
  };
}
