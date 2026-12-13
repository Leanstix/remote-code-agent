import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { mkdir, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { setTimeout } from 'node:timers/promises';
import { _electron } from 'playwright';
import jpeg from 'jpeg-js';
import {verifySharedWindowFrames} from './support/native-share.mjs';
import { desktopWorker } from '../dist/desktop/worker.js';
import { windowControls } from '../dist/desktop/controls.js';
import { listWindows } from '../dist/windows.js';

test('native application capture and interaction', { skip: !process.env.REMOTE_CODE_NATIVE_TESTS, timeout: 120_000 }, async t => {
  const require = createRequire(import.meta.url);
  const application = await _electron.launch({ executablePath: require('electron'),
    args: [fileURLToPath(new URL('./fixtures/native-app.cjs', import.meta.url))] });
  let worker, captureId;
  await mkdir('test-results', { recursive: true });
  try {
    const page = await application.firstWindow();
    await page.getByRole('button', { name: 'Answer question' }).waitFor();
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await setTimeout(250);
    const window = await application.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0];
      return { id: window.getMediaSourceId(), bounds: window.getBounds(), content: window.getContentBounds() };
    });
    const point = async selector => {
      const rect = await page.locator(selector).boundingBox();
      const viewport = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
      const content = process.platform === 'linux' ? { x: 0, y: 0 } : {
        x: window.content.x - window.bounds.x, y: window.content.y - window.bounds.y,
      };
      const width = process.platform === 'linux' ? viewport.width : window.bounds.width;
      const height = process.platform === 'linux' ? viewport.height : window.bounds.height;
      return { x: (content.x + rect.x + rect.width / 2) / width, y: (content.y + rect.y + rect.height / 2) / height };
    };
    await t.test('native input library loads', async () => {
      if (process.platform === 'win32') (await import('../dist/desktop/windows-api.js')).windowsApi();
      if (process.platform === 'darwin') (await import('../dist/desktop/macos-api.js')).macosApi();
    });
    await t.test('capture an existing application window', async () => {
      const inventory = await listWindows();
      console.log('Capture inventory', JSON.stringify({ selected: window.id, windows: inventory }));
      const selected = inventory.find(source => source.id.split(':')[1] === window.id.split(':')[1]);
      assert.ok(selected, 'The selected native window must appear in the capture inventory');
      captureId = selected.id;
      worker = desktopWorker('capture', selected.id);
      let frame, contrast = 0;
      for (let attempt = 0; attempt < 100; attempt++) {
        frame = worker.read().frame;
        if (frame) {
          const decoded = jpeg.decode(Buffer.from(frame.jpeg, 'base64'));
          let low = 255, high = 0;
          for (let index = 0; index < decoded.data.length; index += 4) {
            low = Math.min(low, decoded.data[index]); high = Math.max(high, decoded.data[index]);
          }
          contrast = high - low;
          if (contrast > 100) break;
        }
        await setTimeout(100);
      }
      assert.ok(frame, 'A real native application image is required');
      await writeFile(`test-results/${process.platform}-captured.jpg`, Buffer.from(frame.jpeg, 'base64'));
      assert.ok(contrast > 100, 'The captured application must contain visible content');
    });
    await t.test('the system is kept from locking only while asked', async () => {
      const requests = () => process.platform === 'darwin' ? execFileSync('pmset', ['-g', 'assertions'], { encoding: 'utf8' })
        : process.platform === 'win32' ? execFileSync('powercfg', ['/requests'], { encoding: 'utf8' }) : '';
      const held = () => process.platform === 'darwin' ? /pid \d+\([^)]*Electron[^)]*\).*(NoDisplaySleepAssertion|PreventUserIdleDisplaySleep)/i.test(requests())
        : /DISPLAY:\s*\r?\n\[PROCESS\][^\r\n]*node\.exe/i.test(requests());
      const expected = async on => {
        if (process.platform === 'linux') return; // The virtual display has no session service to ask.
        for (let attempt = 0; attempt < 20 && held() !== on; attempt++) await setTimeout(100);
        // Shown on the GitHub run page, where the system's own answer is otherwise hard to find.
        if (held() !== on && process.env.GITHUB_ACTIONS) console.log(`::error::expected ${on}%0A${requests().replace(/\r?\n/g, '%0A')}`);
        assert.equal(held(), on, requests());
      };
      await expected(false);
      await worker.keepUnlocked(true); await expected(true);
      await worker.keepUnlocked(false); await expected(false);
      await worker.keepUnlocked(true); await expected(true);
      worker.close(); await expected(false);
    });
    await t.test('click, Unicode multiline text, shortcuts, scroll, and drag', async () => {
      const controls = await windowControls(window.id);
      await controls.input({ type: 'pointer', ...await point('#answer'), button: 'left' });
      await page.getByRole('button', { name: 'Answered', exact: true }).waitFor();
      await controls.input({ type: 'pointer', ...await point('#text'), button: 'left' });
      const text = 'First line\nSecond line with Unicode café 😀 漢字';
      await controls.input({ type: 'input', text, enter: false });
      try { await page.waitForFunction(text => document.querySelector('#text').value === text, text); }
      catch (error) { console.log('Native text result', JSON.stringify(await page.locator('#text').inputValue())); throw error; }
      // Exercise repeated mappings/pastes in the same display session.
      for (const value of ['é😀漢字', 'Second café 😀']) {
        await controls.input({ type: 'key', key: 'A', modifiers: ['Primary'] });
        await controls.input({ type: 'input', text: value, enter: false });
        await page.waitForFunction(value => document.querySelector('#text').value === value, value);
      }
      await controls.input({ type: 'key', key: 'A', modifiers: ['Primary'] });
      await controls.input({ type: 'input', text: 'Replaced by shortcut', enter: false });
      try { await page.waitForFunction(() => document.querySelector('#text').value === 'Replaced by shortcut'); }
      catch (error) { console.log('Replacement state', JSON.stringify(await page.locator('#text').evaluate(field => ({value:field.value,start:field.selectionStart,end:field.selectionEnd})))); throw error; }
      await controls.input({ type: 'key', key: 'A', modifiers: ['Primary'] });
      const submitted='Submitted first line\nSubmitted café  😀 漢字';
      await controls.input({ type: 'input', text: submitted, enter: true });
      await page.waitForFunction(value => document.querySelector('#submitted').textContent === value, submitted);
      await controls.input({ type: 'scroll', ...await point('#scroll'), deltaY: 3, deltaX: 0 });
      await page.waitForFunction(() => document.querySelector('#scroll').scrollTop > 0);
      await controls.input({ type: 'scroll', ...await point('#scroll'), deltaY: 0, deltaX: 3 });
      await page.waitForFunction(() => document.querySelector('#scroll').scrollLeft > 0);
      await controls.input({ type: 'key', key: 'P', modifiers: ['Primary', 'Shift'] });
      await page.getByText('Shortcut received', { exact: true }).waitFor();
      await controls.input({ type: 'drag', points: [await point('#drag'), await point('#drop')], durationMs: 600 });
      await page.getByText('Dropped', { exact: true }).waitFor();
      await page.screenshot({ path: `test-results/${process.platform}-native.png` });
    });
    await t.test('shared-window relay rejects expired, resized, and unknown image references', async () => {
      worker?.close(); worker = undefined;
      await verifySharedWindowFrames({application,page,window,sourceId:captureId,point});
    });
    console.log('Native application events', JSON.stringify(await page.evaluate(() => window.nativeEvents)));
    await page.screenshot({ path: `test-results/${process.platform}-final.png` });
    await t.test('focusing a maximized Windows window preserves its size', { skip: process.platform !== 'win32' }, async () => {
      await application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].maximize());
      await setTimeout(150);
      const before = await application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getBounds());
      const controls = await windowControls(window.id);
      await controls.input({ type: 'key', key: 'Escape' });
      assert.deepEqual(await application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getBounds()), before);
    });
    await t.test('input stops when the selected window closes', async () => {
      const controls = await windowControls(window.id);
      await application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
      await assert.rejects(async () => {
        for (let attempt = 0; attempt < 50; attempt++) {
          await controls.validate();
          await setTimeout(20);
        }
      });
    });
  } finally {
    worker?.close();
    await application.close();
  }
});
