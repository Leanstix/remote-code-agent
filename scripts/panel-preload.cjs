const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('panelPicker', {
  image: () => ipcRenderer.invoke('panel-image'),
  select: (region) => ipcRenderer.send('panel-selected', region),
});
