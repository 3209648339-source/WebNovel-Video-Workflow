'use strict';
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('mobiCompanion', {
  getState: () => ipcRenderer.invoke('companion-get-state'),
  onState: (callback) => {
    if (typeof callback !== 'function') throw new TypeError('需要状态回调');
    const handler = (_event, state) => callback(state);
    ipcRenderer.on('companion-state', handler);
    return () => ipcRenderer.removeListener('companion-state', handler);
  },
  restore: (options) => ipcRenderer.invoke('companion-restore-main', options),
  hide: () => ipcRenderer.invoke('companion-hide-self'),
  setPointerPassthrough: (value) => ipcRenderer.invoke('companion-pointer-passthrough', value),
  moveBy: (dx, dy) => ipcRenderer.invoke('companion-move-by', dx, dy),
  dragToCursor: (x, y, drop) => ipcRenderer.invoke('companion-drag-to-cursor', x, y, drop),
  petSettings: () => ipcRenderer.invoke('companion-pet-settings'),
  showMenu: () => ipcRenderer.invoke('companion-pet-menu'),
  command: (command) => ipcRenderer.invoke('companion-pet-command', command),
  setMode: (mode) => ipcRenderer.invoke('companion-pet-mode', mode),
  getGeometry: () => ipcRenderer.invoke('companion-geometry-get'),
  onGeometry: (callback) => {
    if (typeof callback !== 'function') throw new TypeError('需要几何回调');
    const handler = (_event, geometry) => callback(geometry);
    ipcRenderer.on('companion-geometry', handler);
    return () => ipcRenderer.removeListener('companion-geometry', handler);
  },
  onCommand: (callback) => {
    if (typeof callback !== 'function') throw new TypeError('需要命令回调');
    const handler = (_event, command) => callback(command);
    ipcRenderer.on('companion-pet-command', handler);
    return () => ipcRenderer.removeListener('companion-pet-command', handler);
  },
  log: (line) => ipcRenderer.invoke('companion-pet-log', line)
});
