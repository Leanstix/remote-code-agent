import { setTimeout } from 'node:timers/promises';
import type { SourceInput } from '../source.js';
import { dragPoints, pixelPoint, scrollSteps, shortcut, textInput, type Bounds, type DesktopControls, type Point } from './input.js';

export type NativeDriver = {
  bounds(): Bounds;
  focus(): void | Promise<void>;
  focused(): void;
  move(point: Point, dragging?: boolean): void;
  button(button: 'left' | 'right', down: boolean): void;
  scroll(point: Point, deltaX: number, deltaY: number): void;
  key(key: string, modifiers: string[]): void | Promise<void>;
  text(value: string): void | Promise<void>;
};

export function nativeControls(driver: NativeDriver): DesktopControls {
  return {
    async validate() { driver.bounds(); },
    async input(message: SourceInput) {
      await driver.focus();
      const bounds = driver.bounds();
      const point = (value: Point) => {
        const relative = pixelPoint(value.x, value.y, bounds.width, bounds.height);
        return { x: bounds.x + relative.x, y: bounds.y + relative.y };
      };
      if (message.type === 'pointer') {
        driver.move(point({ x: message.x!, y: message.y! }));
        driver.focused();
        const button = message.button ?? 'left';
        try { driver.button(button, true); }
        finally { driver.button(button, false); }
        return;
      }
      if (message.type === 'scroll') {
        const steps = scrollSteps(message);
        const target = point({ x: message.x!, y: message.y! });
        driver.move(target);
        await setTimeout(20);
        driver.scroll(target, steps.deltaX, steps.deltaY);
        return;
      }
      if (message.type === 'drag') {
        const path = dragPoints(message);
        driver.move(point(path.points[0]));
        await setTimeout(20);
        const button = message.button ?? 'left';
        try {
          driver.button(button, true);
          await setTimeout(20);
          for (const value of path.points.slice(1)) {
            await setTimeout(path.delay);
            driver.focused();
            const current = driver.bounds();
            if (current.width !== bounds.width || current.height !== bounds.height || current.x !== bounds.x || current.y !== bounds.y) {
              throw new Error('The window moved or resized during the drag');
            }
            driver.move(point(value), true);
          }
          await setTimeout(20);
        } finally { driver.button(button, false); }
        return;
      }
      driver.focused();
      if (message.type === 'key') {
        const value = shortcut(message);
        await driver.key(value.key, value.modifiers);
      } else {
        await driver.text(textInput(message));
        if (message.enter) { driver.focused(); await driver.key('Enter', []); }
      }
    },
  };
}
