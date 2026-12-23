const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('kenarAPI', {
  // File operations
  openFileDialog: () => ipcRenderer.invoke('dialog:openPdf'),
  openPdfByPath: (filePath) => ipcRenderer.invoke('pdf:openPath', filePath),
  savePdf: (payload) => ipcRenderer.invoke('pdf:save', payload),
  savePdfAs: (payload) => ipcRenderer.invoke('pdf:saveAs', payload),
  printPdf: (payload) => ipcRenderer.invoke('pdf:print', payload),
  getInitialFile: () => ipcRenderer.invoke('app:getInitialFile'),
  getPathForFile: (file) => webUtils.getPathForFile(file),

  // Config operations
  getConfig: () => ipcRenderer.invoke('config:get'),
  saveConfig: (config) => ipcRenderer.invoke('config:save', config),
  resetConfig: () => ipcRenderer.invoke('config:reset'),
  openConfigFile: () => ipcRenderer.invoke('config:openExternal'),
  getConfigPath: () => ipcRenderer.invoke('config:getPath'),

  // Vocabulary ("Lügat / Kül") operations
  getVocabulary: () => ipcRenderer.invoke('vocab:list'),
  upsertVocabulary: (entry) => ipcRenderer.invoke('vocab:upsert', entry),
  deleteVocabulary: (id) => ipcRenderer.invoke('vocab:delete', id),

  // Optional AI & API-less Dictionary operations
  defineWord: (payload) => ipcRenderer.invoke('ai:defineWord', payload),
  runAi: (payload) => ipcRenderer.invoke('ai:run', payload),
  listOllamaModels: (baseUrl) => ipcRenderer.invoke('ai:ollamaModels', baseUrl),

  // Offline Word-by-Word OCR for scanned/image PDFs & session typography relayout
  ocrPage: (pageIndex) => ipcRenderer.invoke('pdf:ocrPage', pageIndex),
  relayoutSession: (opts) => ipcRenderer.invoke('pdf:relayoutSession', opts),

  // Window & system
  setWindowTitle: (title) => ipcRenderer.invoke('window:setTitle', title),
  openExternal: (url) => ipcRenderer.invoke('shell:openExternal', url),
  confirmClose: (canClose) => ipcRenderer.send('app:closeResponse', canClose),

  // Main -> Renderer events
  onOpenFileFromOS: (cb) => {
    const handler = (_e, filePath) => cb(filePath);
    ipcRenderer.on('os:openFile', handler);
    return () => ipcRenderer.removeListener('os:openFile', handler);
  },
  onBeforeClose: (cb) => {
    const handler = () => cb();
    ipcRenderer.on('app:beforeClose', handler);
    return () => ipcRenderer.removeListener('app:beforeClose', handler);
  },
});
