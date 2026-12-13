import { app, BrowserWindow, ipcMain } from 'electron';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
app.setPath('userData', process.argv[2]);
const frame = JSON.parse(await readFile(process.argv[3], 'utf8'));
await app.whenReady();
const window = new BrowserWindow({ width: 1100, height: 820, title: 'Share AI panel',
  autoHideMenuBar: true, webPreferences: { preload: fileURLToPath(new URL('../../scripts/panel-preload.cjs', import.meta.url)), sandbox: true, contextIsolation: true, nodeIntegration: false } });
ipcMain.handle('panel-image', () => ({ jpeg: frame.jpeg, width: frame.width, height: frame.height }));
ipcMain.on('panel-selected', (_event, region) => {
  process.stdout.write('REMOTE_CODE_REGION:' + JSON.stringify(region) + '\n');
  app.quit();
});
await window.loadFile(fileURLToPath(new URL('../../scripts/panel-picker.html', import.meta.url)));
app.on('window-all-closed', () => app.quit());
