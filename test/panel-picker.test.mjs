import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { fileURLToPath } from 'node:url';
import jpeg from 'jpeg-js';

test('local panel preview requires selection and returns source image coordinates', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1000, height: 760 } });
    const image = jpeg.encode({ width: 800, height: 600, data: Buffer.alloc(800 * 600 * 4, 255) }, 20).data.toString('base64');
    await page.addInitScript(frame => {
      window.panelPicker = { image: async () => frame, select: region => { window.chosen = region; } };
    }, { jpeg: image, width: 800, height: 600 });
    await page.goto('file://' + fileURLToPath(new URL('../scripts/panel-picker.html', import.meta.url)));
    const share = page.getByRole('button', { name: 'Share selected panel' });
    assert.equal(await share.isDisabled(), true);
    const bounds = await page.locator('#image').boundingBox();
    await page.mouse.move(bounds.x + bounds.width * .7, bounds.y + bounds.height * .05);
    await page.mouse.down();
    await page.mouse.move(bounds.x + bounds.width, bounds.y + bounds.height * .95);
    await page.mouse.up();
    await share.click();
    const chosen = await page.evaluate(() => window.chosen);
    assert.ok(Math.abs(chosen.x - 560) <= 1);
    assert.ok(Math.abs(chosen.y - 30) <= 1);
    assert.ok(Math.abs(chosen.width - 240) <= 1);
    assert.ok(Math.abs(chosen.height - 540) <= 1);
  } finally {
    await browser.close();
  }
});
