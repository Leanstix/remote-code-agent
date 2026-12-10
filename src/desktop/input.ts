import type { SourceInput } from '../source.js';

export type Point = { x: number; y: number };
export type Bounds = Point & { width: number; height: number };
export type DesktopControls = {
  input(message: SourceInput): Promise<void>;
  validate(): Promise<void>;
};

export const namedKeys = ['Enter', 'Escape', 'Up', 'Down', 'Left', 'Right', 'Tab', 'Space',
  'Backspace', 'Delete', 'Insert', 'Home', 'End', 'PageUp', 'PageDown',
  ...Array.from({ length: 12 }, (_, index) => `F${index + 1}`)];

export function shortcut(message: SourceInput, platform = process.platform) {
  const key = message.key === 'C-c' ? 'C' : message.key ?? '';
  if (!namedKeys.includes(key) && !/^[A-Z0-9]$/.test(key)) throw new Error('Unsupported keyboard key');
  const modifiers = message.key === 'C-c' ? ['Control'] : message.modifiers ?? [];
  const resolved = modifiers.map(modifier => modifier === 'Primary' ? (platform === 'darwin' ? 'Meta' : 'Control') : modifier);
  if (resolved.some(modifier => !['Control', 'Alt', 'Shift', 'Meta'].includes(modifier))) throw new Error('Unsupported key modifier');
  return { key, modifiers: [...new Set(resolved)] };
}

export function pixelPoint(x: number, y: number, width: number, height: number) {
  if (![x, y, width, height].every(Number.isFinite) || x < 0 || x > 1 || y < 0 || y > 1 || width < 1 || height < 1) {
    throw new Error('Coordinates are outside the selected window');
  }
  return { x: Math.round(x * (width - 1)), y: Math.round(y * (height - 1)) };
}

export function textInput(message: SourceInput) {
  if (typeof message.text !== 'string' || !message.text || message.text.length > 8000
    || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(message.text)) throw new Error('Text contains unsupported control characters');
  return message.text.replace(/\r\n?/g, '\n');
}

export function dragPoints(message: SourceInput) {
  const points = message.points;
  if (!points || points.length < 2 || points.length > 64) throw new Error('A drag requires 2 to 64 points');
  for (const point of points) pixelPoint(point.x, point.y, 2, 2);
  const durationMs = message.durationMs ?? 500;
  if (!Number.isInteger(durationMs) || durationMs < 100 || durationMs > 3000) throw new Error('Drag duration must be 100 to 3000 milliseconds');
  return { points, delay: durationMs / (points.length - 1) };
}

export function scrollSteps(message: SourceInput) {
  const deltaX = message.deltaX ?? 0;
  const deltaY = message.deltaY ?? 0;
  if (![deltaX, deltaY].every(delta => Number.isInteger(delta) && Math.abs(delta) <= 20) || (!deltaX && !deltaY)) {
    throw new Error('Scroll amounts must be nonzero steps within 20');
  }
  return { deltaX, deltaY };
}
