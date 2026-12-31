'use strict';
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('wallpaper', {
  onPause: cb => ipcRenderer.on('pause', (_, p) => cb(!!p)),
  onTransform: cb => ipcRenderer.on('transform', (_, json) => cb(String(json || ''))), // ajuste novo (JSON)
  size: (w, h) => ipcRenderer.send('size', { w, h }), // pixels reais que a página recebeu
  ready: () => ipcRenderer.send('ready') // primeiro quadro já pintado: a janela pode aparecer
});
