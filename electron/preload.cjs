const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('adbApi', {
  getAdbInfo: () => ipcRenderer.invoke('adb:info'),
  listDevices: () => ipcRenderer.invoke('adb:devices'),
  listDir: (serial, dirPath, showHidden) =>
    ipcRenderer.invoke('adb:listDir', { serial, dirPath, showHidden }),
  mkdir: (serial, targetPath) => ipcRenderer.invoke('adb:mkdir', { serial, targetPath }),
  rename: (serial, oldPath, newPath) =>
    ipcRenderer.invoke('adb:rename', { serial, oldPath, newPath }),
  remove: (serial, targetPaths) => ipcRenderer.invoke('adb:remove', { serial, targetPaths }),
  copyEntries: (serial, sourcePaths, destDir) =>
    ipcRenderer.invoke('adb:copyEntries', { serial, sourcePaths, destDir }),
  moveEntries: (serial, sourcePaths, destDir) =>
    ipcRenderer.invoke('adb:moveEntries', { serial, sourcePaths, destDir }),
  pushFiles: (serial, localPaths, remoteDir) =>
    ipcRenderer.invoke('adb:pushFiles', { serial, localPaths, remoteDir }),
  pullFilesDialog: (serial, remotePaths) =>
    ipcRenderer.invoke('adb:pullFilesDialog', { serial, remotePaths }),
  chooseAndPushFiles: (serial, remoteDir) =>
    ipcRenderer.invoke('adb:chooseAndPushFiles', { serial, remoteDir }),
  inspectArchive: (serial, remoteArchivePath) =>
    ipcRenderer.invoke('adb:inspectArchive', { serial, remoteArchivePath }),
  extractArchive: (serial, remoteArchivePath, destDir) =>
    ipcRenderer.invoke('adb:extractArchive', { serial, remoteArchivePath, destDir }),
  openOnMac: (serial, remotePath) => ipcRenderer.invoke('adb:openOnMac', { serial, remotePath }),
  quickPreview: (serial, remotePath, meta) =>
    ipcRenderer.invoke('adb:quickPreview', { serial, remotePath, ...(meta || {}) }),
  getThumbnail: (serial, remotePath, meta) =>
    ipcRenderer.invoke('adb:getThumbnail', { serial, remotePath, ...(meta || {}) }),
  startDragOut: (serial, remotePath) =>
    ipcRenderer.send('adb:startDragOut', { serial, remotePath }),
  enableWirelessFromUsb: (serial, port) =>
    ipcRenderer.invoke('adb:enableWirelessFromUsb', { serial, port }),
  connectWireless: (hostPort) => ipcRenderer.invoke('adb:connectWireless', { hostPort }),
  pairWireless: (hostPort, code) => ipcRenderer.invoke('adb:pairWireless', { hostPort, code }),
  disconnectWireless: (hostPort) => ipcRenderer.invoke('adb:disconnectWireless', { hostPort }),
  getPathForFile: (file) => webUtils.getPathForFile(file),
});
