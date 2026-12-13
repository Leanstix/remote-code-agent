const { app, BrowserWindow, ipcMain } = require('electron');
const { readFile } = require('node:fs/promises');
const { join } = require('node:path');

app.setPath('userData', process.argv.at(-2));
app.whenReady().then(async () => {
  const frame = JSON.parse(await readFile(process.argv.at(-1), 'utf8'));
  ipcMain.handle('panel-image', () => ({ jpeg: frame.jpeg, width: frame.width, height: frame.height }));
  ipcMain.on('panel-selected', (_event, region) => {
    process.stdout.write('REMOTE_CODE_REGION:' + JSON.stringify(region) + '\n');
    app.quit();
  });
  const window = new BrowserWindow({
    width: 1100, height: 820, title: 'Share AI panel', autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, 'panel-preload.cjs'),
      sandbox: true, contextIsolation: true, nodeIntegration: false,
    },
  });
  await window.loadFile(join(__dirname, 'panel-picker.html'));
}).catch(error => { console.error(error.message); app.exit(1); });
app.on('window-all-closed', () => app.quit());
