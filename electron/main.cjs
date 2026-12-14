const { app, BrowserWindow, ipcMain, dialog, shell, nativeImage, protocol } = require('electron');
const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');
const { Readable } = require('stream');
const adb = require('./adb.cjs');

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'adb-media',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true,
      bypassCSP: true,
    },
  },
]);

const IMAGE_EXTS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.bmp',
  '.svg',
  '.avif',
  '.ico',
  '.heic',
  '.heif',
  '.tif',
  '.tiff',
]);

const CONVERT_IMAGE_EXTS = new Set(['.heic', '.heif', '.tif', '.tiff']);

const VIDEO_EXTS = new Set([
  '.mp4',
  '.mov',
  '.m4v',
  '.webm',
  '.mkv',
  '.avi',
  '.3gp',
  '.flv',
  '.ts',
  '.wmv',
]);

const MIME_MAP = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.svg': 'image/svg+xml',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.m4v': 'video/mp4',
  '.webm': 'video/webm',
  '.mkv': 'video/x-matroska',
  '.avi': 'video/x-msvideo',
  '.3gp': 'video/3gpp',
  '.flv': 'video/x-flv',
  '.ts': 'video/mp2t',
  '.wmv': 'video/x-ms-wmv',
};

function getMimeType(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  return MIME_MAP[ext] || 'application/octet-stream';
}

function toMediaUrl(filePath) {
  return `adb-media://local?path=${encodeURIComponent(filePath)}`;
}

function findFfmpegPath() {
  const candidates = ['/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg'];
  for (const p of candidates) {
    try {
      if (fs.existsSync(p)) return p;
    } catch {
      // ignore
    }
  }
  return null;
}

const FFMPEG_BIN = findFfmpegPath();
const inFlightThumbs = new Map();

function execFileAsync(bin, args, timeout = 20000) {
  return new Promise((resolve, reject) => {
    execFile(bin, args, { timeout }, (err, stdout, stderr) => {
      if (err) reject(new Error((stderr || stdout || err.message || 'Command failed').trim()));
      else resolve({ stdout, stderr });
    });
  });
}

async function generateThumbnail(localPath, thumbPath, isVideo) {
  if (fs.existsSync(thumbPath)) {
    try {
      if (fs.statSync(thumbPath).size > 0) return thumbPath;
    } catch {
      // continue
    }
  }

  const ext = path.extname(localPath).toLowerCase();
  if (!isVideo && ext === '.svg') {
    return localPath;
  }

  fs.mkdirSync(path.dirname(thumbPath), { recursive: true });

  // 1. Native QuickLook thumbnail on macOS (fast, handles JPG/PNG/WebP/HEIC/MP4/MOV/etc.)
  try {
    const img = await nativeImage.createThumbnailFromPath(localPath, { width: 360, height: 360 });
    if (img && !img.isEmpty()) {
      fs.writeFileSync(thumbPath, img.toJPEG(82));
      return thumbPath;
    }
  } catch {
    // fallback below
  }

  // 2. Fallback for videos via ffmpeg (handles MKV/WebM/AVI/FLV/3GP)
  if (isVideo && FFMPEG_BIN) {
    for (const ts of ['00:00:01', '00:00:00']) {
      try {
        await execFileAsync(FFMPEG_BIN, [
          '-y',
          '-ss',
          ts,
          '-i',
          localPath,
          '-frames:v',
          '1',
          '-vf',
          'scale=360:360:force_original_aspect_ratio=decrease',
          '-q:v',
          '4',
          thumbPath,
        ]);
        if (fs.existsSync(thumbPath) && fs.statSync(thumbPath).size > 0) {
          return thumbPath;
        }
      } catch {
        // try next timestamp
      }
    }
  }

  // 3. Fallback for images via nativeImage or macOS sips
  if (!isVideo) {
    try {
      const img = nativeImage.createFromPath(localPath);
      if (img && !img.isEmpty()) {
        const size = img.getSize();
        const maxEdge = Math.max(size.width, size.height);
        const resized =
          maxEdge > 360
            ? size.width >= size.height
              ? img.resize({ width: 360 })
              : img.resize({ height: 360 })
            : img;
        fs.writeFileSync(thumbPath, resized.toJPEG(82));
        return thumbPath;
      }
    } catch {
      // try sips
    }

    if (process.platform === 'darwin' && fs.existsSync('/usr/bin/sips')) {
      try {
        await execFileAsync('/usr/bin/sips', [
          '-s',
          'format',
          'jpeg',
          '-Z',
          '360',
          localPath,
          '--out',
          thumbPath,
        ]);
        if (fs.existsSync(thumbPath) && fs.statSync(thumbPath).size > 0) {
          return thumbPath;
        }
      } catch {
        // ignore
      }
    }
  }

  return null;
}

async function ensureDisplayableImage(localPath, serial, cacheKey) {
  const ext = path.extname(localPath).toLowerCase();
  if (!CONVERT_IMAGE_EXTS.has(ext)) return localPath;
  if (process.platform !== 'darwin' || !fs.existsSync('/usr/bin/sips')) return localPath;

  const safeSerial = serial.replace(/[^a-zA-Z0-9._-]/g, '_');
  const convertedPath = path.join(adb.CACHE_ROOT, safeSerial, 'previews', `${cacheKey}.jpg`);
  if (fs.existsSync(convertedPath)) {
    try {
      if (fs.statSync(convertedPath).size > 0) return convertedPath;
    } catch {
      // regenerate
    }
  }
  fs.mkdirSync(path.dirname(convertedPath), { recursive: true });
  try {
    await execFileAsync('/usr/bin/sips', [
      '-s',
      'format',
      'jpeg',
      '-Z',
      '2048',
      localPath,
      '--out',
      convertedPath,
    ]);
    if (fs.existsSync(convertedPath) && fs.statSync(convertedPath).size > 0) {
      return convertedPath;
    }
  } catch {
    // fallback to original
  }
  return localPath;
}

function registerMediaProtocol() {
  protocol.handle('adb-media', (request) => {
    try {
      const url = new URL(request.url);
      const filePath = url.searchParams.get('path');
      if (!filePath) return new Response('Missing path', { status: 400 });

      const resolved = path.resolve(filePath);
      const cacheRoot = path.resolve(adb.CACHE_ROOT);
      if (!resolved.startsWith(cacheRoot + path.sep)) {
        return new Response('Forbidden', { status: 403 });
      }
      if (!fs.existsSync(resolved)) {
        return new Response('Not found', { status: 404 });
      }

      const stat = fs.statSync(resolved);
      const fileSize = stat.size;
      const contentType = getMimeType(resolved);
      const rangeHeader = request.headers.get('range');

      if (rangeHeader) {
        const match = /bytes=(\d*)-(\d*)/.exec(rangeHeader);
        if (match) {
          let start = match[1] ? parseInt(match[1], 10) : 0;
          let end = match[2] ? parseInt(match[2], 10) : fileSize - 1;
          if (Number.isNaN(start) || start < 0) start = 0;
          if (Number.isNaN(end) || end >= fileSize) end = fileSize - 1;
          if (start > end || start >= fileSize) {
            return new Response(null, {
              status: 416,
              headers: { 'Content-Range': `bytes */${fileSize}` },
            });
          }
          const chunkSize = end - start + 1;
          const nodeStream = fs.createReadStream(resolved, { start, end });
          return new Response(Readable.toWeb(nodeStream), {
            status: 206,
            headers: {
              'Content-Type': contentType,
              'Content-Length': String(chunkSize),
              'Content-Range': `bytes ${start}-${end}/${fileSize}`,
              'Accept-Ranges': 'bytes',
              'Cache-Control': 'private, max-age=3600',
            },
          });
        }
      }

      const nodeStream = fs.createReadStream(resolved);
      return new Response(Readable.toWeb(nodeStream), {
        status: 200,
        headers: {
          'Content-Type': contentType,
          'Content-Length': String(fileSize),
          'Accept-Ranges': 'bytes',
          'Cache-Control': 'private, max-age=3600',
        },
      });
    } catch (err) {
      return new Response(String(err?.message || err), { status: 500 });
    }
  });
}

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
  registerMediaProtocol();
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

handle('adb:getThumbnail', async ({ serial, remotePath, size, modified }) => {
  const ext = path.posix.extname(remotePath).toLowerCase();
  const isImage = IMAGE_EXTS.has(ext);
  const isVideo = VIDEO_EXTS.has(ext);
  if (!isImage && !isVideo) {
    return { mediaUrl: null, skipped: 'unsupported' };
  }

  const safeSerial = serial.replace(/[^a-zA-Z0-9._-]/g, '_');
  const cacheKey = adb.getCacheKey(remotePath, { size, modified });
  const thumbPath = path.join(adb.CACHE_ROOT, safeSerial, 'thumbs', `${cacheKey}.jpg`);

  if (fs.existsSync(thumbPath)) {
    try {
      if (fs.statSync(thumbPath).size > 0) {
        return { mediaUrl: toMediaUrl(thumbPath), cached: true };
      }
    } catch {
      // regenerate
    }
  }

  const cachedFile = adb.getCachedFilePath(serial, remotePath, { size, modified });
  const alreadyPulled = fs.existsSync(cachedFile);
  const maxAutoSize = isVideo ? 100 * 1024 * 1024 : 40 * 1024 * 1024;
  if (!alreadyPulled && typeof size === 'number' && size > maxAutoSize) {
    return { mediaUrl: null, skipped: 'too_large' };
  }

  const flightKey = `${safeSerial}:${cacheKey}`;
  if (inFlightThumbs.has(flightKey)) {
    return inFlightThumbs.get(flightKey);
  }

  const job = (async () => {
    const localPath = await adb.pullToTemp(serial, remotePath, { size, modified });
    const generated = await generateThumbnail(localPath, thumbPath, isVideo);
    if (!generated) {
      return { mediaUrl: null, skipped: 'failed' };
    }
    return { mediaUrl: toMediaUrl(generated), cached: false };
  })();

  inFlightThumbs.set(flightKey, job);
  try {
    return await job;
  } finally {
    inFlightThumbs.delete(flightKey);
  }
});

handle('adb:quickPreview', async ({ serial, remotePath, size, modified }) => {
  const localPath = await adb.pullToTemp(serial, remotePath, { size, modified });
  const stat = fs.statSync(localPath);
  const ext = path.extname(localPath).toLowerCase();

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

  if (IMAGE_EXTS.has(ext)) {
    const cacheKey = adb.getCacheKey(remotePath, { size, modified });
    const displayPath = await ensureDisplayableImage(localPath, serial, cacheKey);
    return {
      kind: 'image',
      localPath,
      size: stat.size,
      mediaUrl: toMediaUrl(displayPath),
    };
  }

  if (VIDEO_EXTS.has(ext)) {
    const safeSerial = serial.replace(/[^a-zA-Z0-9._-]/g, '_');
    const cacheKey = adb.getCacheKey(remotePath, { size, modified });
    const thumbPath = path.join(adb.CACHE_ROOT, safeSerial, 'thumbs', `${cacheKey}.jpg`);
    let posterUrl;
    try {
      const generated = await generateThumbnail(localPath, thumbPath, true);
      if (generated) posterUrl = toMediaUrl(generated);
    } catch {
      // optional poster
    }
    return {
      kind: 'video',
      localPath,
      size: stat.size,
      mediaUrl: toMediaUrl(localPath),
      posterUrl,
      mimeType: getMimeType(localPath),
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
