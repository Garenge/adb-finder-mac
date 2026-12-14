const { app, BrowserWindow, ipcMain, dialog, shell, nativeImage } = require('electron');
const fs = require('fs');
const path = require('path');
const adb = require('./adb.cjs');

let mainWindow = null;

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1180,
    height: 760,
    minWidth: 860,
    minHeight: 560,
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 16, y: 16 },
    vibrancy: 'sidebar',
    backgroundColor: '#16171a',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  const devUrl = process.env.VITE_DEV_SERVER_URL;
  if (devUrl) {
    mainWindow.loadURL(devUrl);
  } else {
    mainWindow.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
  }
}

app.whenReady().then(() => {
  if (process.platform === 'darwin' && !app.isPackaged && app.dock) {
    const devIconPath = path.join(__dirname, '..', 'build', 'icon.png');
    if (fs.existsSync(devIconPath)) {
      app.dock.setIcon(devIconPath);
    }
  }
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

// Helper to wrap IPC handlers with consistent error messages
function handle(channel, fn) {
  ipcMain.handle(channel, async (event, payload) => {
    try {
      const data = await fn(payload, event);
      return { ok: true, data };
    } catch (err) {
      return { ok: false, error: err?.message || String(err) };
    }
  });
}

handle('adb:info', () => adb.getAdbInfo());
handle('adb:devices', () => adb.listDevices());
handle('adb:listDir', ({ serial, dirPath, showHidden }) =>
  adb.listDir(serial, dirPath, showHidden)
);
handle('adb:mkdir', ({ serial, targetPath }) => adb.mkdir(serial, targetPath));
handle('adb:rename', ({ serial, oldPath, newPath }) => adb.rename(serial, oldPath, newPath));
handle('adb:remove', ({ serial, targetPaths }) => adb.remove(serial, targetPaths));
handle('adb:copyEntries', ({ serial, sourcePaths, destDir }) =>
  adb.copyEntries(serial, sourcePaths, destDir)
);
handle('adb:moveEntries', ({ serial, sourcePaths, destDir }) =>
  adb.moveEntries(serial, sourcePaths, destDir)
);
handle('adb:pushFiles', ({ serial, localPaths, remoteDir }) =>
  adb.pushFiles(serial, localPaths, remoteDir)
);

handle('adb:chooseAndPushFiles', async ({ serial, remoteDir }) => {
  const res = await dialog.showOpenDialog(mainWindow, {
    title: '选择要上传到安卓的文件或文件夹',
    properties: ['openFile', 'openDirectory', 'multiSelections'],
  });
  if (res.canceled || res.filePaths.length === 0) {
    return { canceled: true };
  }
  const out = await adb.pushFiles(serial, res.filePaths, remoteDir);
  return { canceled: false, ...out };
});

handle('adb:pullFilesDialog', async ({ serial, remotePaths }) => {
  const res = await dialog.showOpenDialog(mainWindow, {
    title: '选择保存到 Mac 的目标文件夹',
    properties: ['openDirectory', 'createDirectory'],
  });
  if (res.canceled || res.filePaths.length === 0) {
    return { canceled: true };
  }
  const out = await adb.pullFiles(serial, remotePaths, res.filePaths[0]);
  return { canceled: false, localDir: res.filePaths[0], ...out };
});

handle('adb:inspectArchive', ({ serial, remoteArchivePath }) =>
  adb.inspectArchive(serial, remoteArchivePath)
);

handle('adb:extractArchive', ({ serial, remoteArchivePath, destDir }) =>
  adb.extractArchive(serial, remoteArchivePath, destDir)
);

handle('adb:openOnMac', async ({ serial, remotePath }) => {
  const localPath = await adb.pullToTemp(serial, remotePath);
  const openErr = await shell.openPath(localPath);
  if (openErr) throw new Error(openErr);
  return { localPath };
});

handle('adb:quickPreview', async ({ serial, remotePath }) => {
  const localPath = await adb.pullToTemp(serial, remotePath);
  const stat = fs.statSync(localPath);
  const ext = path.extname(localPath).toLowerCase();

  const imageExts = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.svg']);
  const textExts = new Set([
    '.txt',
    '.md',
    '.json',
    '.xml',
    '.yml',
    '.yaml',
    '.log',
    '.csv',
    '.ini',
    '.conf',
    '.properties',
    '.sh',
    '.js',
    '.ts',
    '.py',
    '.java',
    '.kt',
    '.c',
    '.h',
    '.cpp',
    '.html',
    '.css',
  ]);

  if (imageExts.has(ext) && stat.size <= 15 * 1024 * 1024) {
    const mimeMap = {
      '.png': 'image/png',
      '.jpg': 'image/jpeg',
      '.jpeg': 'image/jpeg',
      '.gif': 'image/gif',
      '.webp': 'image/webp',
      '.bmp': 'image/bmp',
      '.svg': 'image/svg+xml',
    };
    const b64 = fs.readFileSync(localPath).toString('base64');
    return {
      kind: 'image',
      localPath,
      size: stat.size,
      dataUrl: `data:${mimeMap[ext] || 'image/png'};base64,${b64}`,
    };
  }

  if (textExts.has(ext) || stat.size <= 256 * 1024) {
    const buf = fs.readFileSync(localPath);
    // Check if mostly printable / non-binary
    const sample = buf.subarray(0, Math.min(buf.length, 4096));
    let nullBytes = 0;
    for (let i = 0; i < sample.length; i++) {
      if (sample[i] === 0) nullBytes++;
    }
    if (nullBytes === 0) {
      const maxRead = 200 * 1024;
      const truncated = buf.length > maxRead;
      return {
        kind: 'text',
        localPath,
        size: stat.size,
        content: buf.subarray(0, maxRead).toString('utf8'),
        truncated,
      };
    }
  }

  return {
    kind: 'binary',
    localPath,
    size: stat.size,
  };
});

// Native drag-out from Electron to Finder
ipcMain.on('adb:startDragOut', async (event, { serial, remotePath }) => {
  try {
    const localPath = await adb.pullToTemp(serial, remotePath);
    let icon = nativeImage.createEmpty();
    try {
      icon = await app.getFileIcon(localPath, { size: 'normal' });
    } catch {
      // fallback empty icon
    }
    event.sender.startDrag({
      file: localPath,
      icon,
    });
  } catch (err) {
    console.error('startDragOut failed:', err);
  }
});

handle('adb:enableWirelessFromUsb', ({ serial, port }) =>
  adb.enableWirelessFromUsb(serial, port)
);
handle('adb:connectWireless', ({ hostPort }) => adb.connectWireless(hostPort));
handle('adb:pairWireless', ({ hostPort, code }) => adb.pairWireless(hostPort, code));
handle('adb:disconnectWireless', ({ hostPort }) => adb.disconnectWireless(hostPort));
