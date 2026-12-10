const { app, BrowserWindow } = require('electron');
app.whenReady().then(async () => {
  const window = new BrowserWindow({ width: 1000, height: 760, autoHideMenuBar: true,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } });
  await window.loadFile(require('node:path').join(__dirname, 'native-app.html'));
});
app.on('window-all-closed', () => app.quit());
