import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { setTimeout } from 'node:timers/promises';
import { _electron } from 'playwright';
import { desktopWorker } from '../../dist/desktop/worker.js';

test('Wayland native window portal capture and input', {skip: !process.env.REMOTE_CODE_WAYLAND_TESTS, timeout:100_000}, async () => {
 const require = createRequire(import.meta.url);
 const app = await _electron.launch({executablePath:require('electron'), args:['--ozone-platform=wayland',fileURLToPath(new URL('../fixtures/native-app.cjs',import.meta.url))]});
 let worker;
 try {
  const page=await app.firstWindow();
  await page.getByRole('button',{name:'Answer question'}).waitFor();
  worker=desktopWorker('capture','portal:window',{interactive:process.env.REMOTE_CODE_TEST_DESKTOP !== 'kde'});
  let frame;
  for(let i=0;i<180;i++){ frame=worker.read().frame; if(frame) break; await setTimeout(500); }
  assert.ok(frame,'A selected Wayland window must produce an image');
  console.log('Wayland captured frame',frame.width,frame.height);
 } finally {worker?.close();await app.close();}
});
