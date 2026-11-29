const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('pond', {
  getConfig: () => ipcRenderer.invoke('cfg:get'),
  setMode: (mode) => ipcRenderer.send('cfg:set', { mode }),
  setMusic: (music) => ipcRenderer.send('cfg:set', { music: !!music }),
  onConfig: (cb) => ipcRenderer.on('cfg', (_e, c) => cb(c)),
  onCursor: (cb) => ipcRenderer.on('cursor', (_e, p) => cb(p)),
  onClick: (cb) => ipcRenderer.on('click', (_e, p) => cb(p)),
  audioFallback: () => ipcRenderer.send('audio:fallback')
});
