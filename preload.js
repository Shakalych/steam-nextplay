const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('nextplay', {
  getState: () => ipcRenderer.invoke('app:getState'),
  saveState: (state) => ipcRenderer.invoke('app:saveState', state),
  scanLocal: () => ipcRenderer.invoke('steam:scanLocal'),
  loadProfile: (payload) => ipcRenderer.invoke('steam:loadProfile', payload),
  loadLocalOnly: () => ipcRenderer.invoke('steam:loadLocalOnly'),
  hydrateAssets: (appids) => ipcRenderer.invoke('steam:hydrateAssets', appids),
  getGameDetails: (appid) => ipcRenderer.invoke('steam:getGameDetails', appid),
  launchGame: (appid) => ipcRenderer.invoke('steam:launchGame', appid),
  installGame: (appid) => ipcRenderer.invoke('steam:installGame', appid),
  openExternal: (url) => ipcRenderer.invoke('app:openExternal', url),
});
