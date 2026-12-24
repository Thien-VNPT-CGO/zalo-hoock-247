'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('staffClient', {
  getState: () => ipcRenderer.invoke('staff:get-state'),
  saveServerUrl: (url) => ipcRenderer.invoke('staff:save-server', String(url ?? '')),
  retry: () => ipcRenderer.invoke('staff:retry'),
  goBack: () => ipcRenderer.invoke('staff:go-back'),
  checkUpdate: () => ipcRenderer.invoke('staff:check-update'),
});
