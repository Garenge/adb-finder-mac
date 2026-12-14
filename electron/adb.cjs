const { execFile } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const CACHE_ROOT = path.join(os.tmpdir(), 'adb-finder-cache');
const inFlightPulls = new Map();

function findAdbPath() {
  const candidates = [
    process.env.ADB_PATH,
    '/opt/homebrew/bin/adb',
    '/usr/local/bin/adb',
    process.env.ANDROID_HOME && path.join(process.env.ANDROID_HOME, 'platform-tools', 'adb'),
    process.env.ANDROID_SDK_ROOT && path.join(process.env.ANDROID_SDK_ROOT, 'platform-tools', 'adb'),
    path.join(os.homedir(), 'Library', 'Android', 'sdk', 'platform-tools', 'adb'),
  ].filter(Boolean);

  for (const p of candidates) {
    try {
      if (fs.existsSync(p)) return p;
    } catch {
      // ignore
    }
  }
  return 'adb';
}

const ADB_BIN = findAdbPath();

function shQuote(str) {
  return `'${String(str).replace(/'/g, `'\\''`)}'`;
}

function runAdb(args, timeoutMs = 120000) {
  return new Promise((resolve, reject) => {
    execFile(
      ADB_BIN,
      args,
      {
        maxBuffer: 50 * 1024 * 1024,
        timeout: timeoutMs,
        env: {
          ...process.env,
          PATH: `/opt/homebrew/bin:/usr/local/bin:${process.env.PATH || ''}`,
        },
      },
      (err, stdout, stderr) => {
        if (err) {
          const msg = (stderr || stdout || err.message || 'ADB command failed').trim();
          reject(new Error(msg));
          return;
        }
        resolve({ stdout: stdout || '', stderr: stderr || '' });
      }
    );
  });
}

async function getAdbInfo() {
  try {
    const { stdout } = await runAdb(['version'], 10000);
    return {
      available: true,
      path: ADB_BIN,
      version: stdout.split('\n')[0]?.trim() || 'adb',
    };
  } catch (err) {
    return {
      available: false,
      path: ADB_BIN,
      error: err.message,
    };
  }
}

async function getDeviceExtra(serial) {
  try {
    const cmd = [
      'echo "MARKET:$(getprop ro.product.marketname)"',
      'echo "MODEL:$(getprop ro.product.model)"',
      'echo "BRAND:$(getprop ro.product.brand)"',
      'echo "ANDROID:$(getprop ro.build.version.release)"',
      'echo "IP:$(ip -f inet addr show wlan0 2>/dev/null | grep -oE "inet [0-9.]+" | head -n1 | awk \'{print $2}\')"',
      'echo "DF:$(df -k /sdcard 2>/dev/null | tail -n1)"',
    ].join('; ');
    const { stdout } = await runAdb(['-s', serial, 'shell', cmd], 8000);
    const info = {};
    for (const line of stdout.split('\n')) {
      const idx = line.indexOf(':');
      if (idx === -1) continue;
      const key = line.slice(0, idx).trim();
      const val = line.slice(idx + 1).trim();
      info[key] = val;
    }

    let storage = null;
    if (info.DF) {
      const parts = info.DF.trim().split(/\s+/);
      if (parts.length >= 5) {
        const totalKb = parseInt(parts[1], 10);
        const usedKb = parseInt(parts[2], 10);
        const availKb = parseInt(parts[3], 10);
        if (!Number.isNaN(totalKb) && totalKb > 0) {
          storage = {
            totalBytes: totalKb * 1024,
            usedBytes: usedKb * 1024,
            availBytes: availKb * 1024,
            percent: Math.round((usedKb / totalKb) * 100),
          };
        }
      }
    }

    return {
      displayName: info.MARKET || info.MODEL || serial,
      brand: info.BRAND || '',
      androidVersion: info.ANDROID || '',
      wifiIp: info.IP || '',
      storage,
    };
  } catch {
    return {
      displayName: serial,
      brand: '',
      androidVersion: '',
      wifiIp: '',
      storage: null,
    };
  }
}

async function listDevices() {
  const { stdout } = await runAdb(['devices', '-l'], 10000);
  const lines = stdout
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('List of devices') && !l.startsWith('*'));

  const devices = [];
  for (const line of lines) {
    const parts = line.split(/\s+/);
    if (parts.length < 2) continue;
    const serial = parts[0];
    const state = parts[1];
    const meta = {};
    for (const token of parts.slice(2)) {
      const [k, v] = token.split(':');
      if (k && v) meta[k] = v;
    }
    const isWireless = serial.includes(':') || serial.includes('_adb-tls-connect');
    const base = {
      serial,
      state,
      model: meta.model || serial,
      device: meta.device || '',
      isWireless,
      displayName: meta.model || serial,
      brand: '',
      androidVersion: '',
      wifiIp: '',
      storage: null,
    };
    if (state === 'device') {
      const extra = await getDeviceExtra(serial);
      Object.assign(base, extra);
    }
    devices.push(base);
  }
  return devices;
}

function normalizeRemotePath(p) {
  if (!p || !p.trim()) return '/sdcard';
  let out = p.trim().replace(/\/+/g, '/');
  if (!out.startsWith('/')) out = '/' + out;
  if (out.length > 1 && out.endsWith('/')) out = out.slice(0, -1);
  return out;
}

function joinRemotePath(dir, name) {
  const base = normalizeRemotePath(dir);
  if (base === '/') return '/' + name;
  return `${base}/${name}`;
}

function isArchiveName(name) {
  const lower = name.toLowerCase();
  return (
    lower.endsWith('.zip') ||
    lower.endsWith('.tar.gz') ||
    lower.endsWith('.tgz') ||
    lower.endsWith('.tar') ||
    lower.endsWith('.tar.bz2') ||
    lower.endsWith('.tar.xz')
  );
}

async function listDir(serial, rawPath, showHidden = false) {
  const dirPath = normalizeRemotePath(rawPath);
  const queryPath = dirPath === '/' ? '/' : `${dirPath}/`;
  const { stdout } = await runAdb(
    ['-s', serial, 'shell', `ls -la ${shQuote(queryPath)}`],
    15000
  );

  const entries = [];
  const lineRegex =
    /^([dlcbps-])([rwxstST-]{9})[@+.]?\s+\d+\s+\S+\s+\S+\s+(\d+)\s+(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2})\s+(.+)$/;

  for (const rawLine of stdout.split('\n')) {
    const line = rawLine.replace(/\r$/, '');
    if (!line || line.startsWith('total ')) continue;
    const match = line.match(lineRegex);
    if (!match) continue;

    const [, typeChar, perms, sizeStr, modified, rawName] = match;
    let name = rawName;
    let linkTarget = null;
    if (typeChar === 'l' && rawName.includes(' -> ')) {
      const arrowIdx = rawName.indexOf(' -> ');
      name = rawName.slice(0, arrowIdx);
      linkTarget = rawName.slice(arrowIdx + 4);
    }

    if (name === '.' || name === '..') continue;
    if (!showHidden && name.startsWith('.')) continue;

    const isDir = typeChar === 'd';
    const isSymlink = typeChar === 'l';
    const ext = isDir ? '' : path.extname(name).toLowerCase().replace(/^\./, '');

    entries.push({
      name,
      path: joinRemotePath(dirPath, name),
      isDir,
      isSymlink,
      linkTarget,
      size: parseInt(sizeStr, 10) || 0,
      modified,
      permissions: typeChar + perms,
      ext,
      isArchive: !isDir && isArchiveName(name),
    });
  }

  // Sort: directories first, then alphabetical
  entries.sort((a, b) => {
    if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
    return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
  });

  return {
    path: dirPath,
    entries,
  };
}

async function mkdir(serial, targetPath) {
  const clean = normalizeRemotePath(targetPath);
  await runAdb(['-s', serial, 'shell', `mkdir -p ${shQuote(clean)}`], 15000);
  return { ok: true, path: clean };
}

async function rename(serial, oldPath, newPath) {
  const from = normalizeRemotePath(oldPath);
  const to = normalizeRemotePath(newPath);
  await runAdb(['-s', serial, 'shell', `mv ${shQuote(from)} ${shQuote(to)}`], 15000);
  return { ok: true, path: to };
}

async function remove(serial, targetPaths) {
  const list = Array.isArray(targetPaths) ? targetPaths : [targetPaths];
  if (list.length === 0) return { ok: true };
  const quoted = list.map((p) => shQuote(normalizeRemotePath(p))).join(' ');
  await runAdb(['-s', serial, 'shell', `rm -rf ${quoted}`], 60000);
  return { ok: true };
}

async function copyEntries(serial, sourcePaths, destDir) {
  const list = Array.isArray(sourcePaths) ? sourcePaths : [sourcePaths];
  if (list.length === 0) return { ok: true };
  const targetDir = normalizeRemotePath(destDir);
  await runAdb(['-s', serial, 'shell', `mkdir -p ${shQuote(targetDir)}`], 15000);

  for (const srcRaw of list) {
    const src = normalizeRemotePath(srcRaw);
    const parent = path.posix.dirname(src);
    const base = path.posix.basename(src);
    if (parent === targetDir) {
      // Same directory copy: generate a unique "_copy" name on device
      const ext = path.posix.extname(base);
      const stem = ext ? base.slice(0, -ext.length) : base;
      const script = [
        `dst=${shQuote(joinRemotePath(targetDir, `${stem}_copy${ext}`))}`,
        'i=2',
        'while [ -e "$dst" ]; do',
        `  dst=${shQuote(targetDir)}/${shQuote(`${stem}_copy`)}_${'$i'}${shQuote(ext)}`,
        '  i=$((i+1))',
        'done',
        `cp -r ${shQuote(src)} "$dst"`,
      ].join('; ');
      await runAdb(['-s', serial, 'shell', script], 120000);
    } else {
      await runAdb(
        ['-s', serial, 'shell', `cp -r ${shQuote(src)} ${shQuote(`${targetDir}/`)}`],
        120000
      );
    }
  }
  return { ok: true, destDir: targetDir };
}

async function moveEntries(serial, sourcePaths, destDir) {
  const list = Array.isArray(sourcePaths) ? sourcePaths : [sourcePaths];
  if (list.length === 0) return { ok: true };
  const targetDir = normalizeRemotePath(destDir);
  await runAdb(['-s', serial, 'shell', `mkdir -p ${shQuote(targetDir)}`], 15000);

  const toMove = list
    .map((p) => normalizeRemotePath(p))
    .filter((src) => path.posix.dirname(src) !== targetDir);

  if (toMove.length === 0) return { ok: true, destDir: targetDir };
  const quoted = toMove.map((p) => shQuote(p)).join(' ');
  await runAdb(
    ['-s', serial, 'shell', `mv ${quoted} ${shQuote(`${targetDir}/`)}`],
    120000
  );
  return { ok: true, destDir: targetDir };
}

async function pushFiles(serial, localPaths, remoteDir) {
  const destDir = normalizeRemotePath(remoteDir);
  const results = [];
  for (const localPath of localPaths) {
    const base = path.basename(localPath);
    const target = joinRemotePath(destDir, base);
    await runAdb(['-s', serial, 'push', localPath, `${destDir}/`], 600000);
    results.push({ localPath, remotePath: target });
  }
  return { ok: true, results };
}

async function pullFiles(serial, remotePaths, localDir) {
  const list = Array.isArray(remotePaths) ? remotePaths : [remotePaths];
  fs.mkdirSync(localDir, { recursive: true });
  const results = [];
  for (const remotePath of list) {
    const clean = normalizeRemotePath(remotePath);
    const base = path.posix.basename(clean);
    const localTarget = path.join(localDir, base);
    await runAdb(['-s', serial, 'pull', clean, localTarget], 600000);
    results.push({ remotePath: clean, localPath: localTarget });
  }
  return { ok: true, results };
}

async function inspectArchive(serial, remoteArchivePath) {
  const clean = normalizeRemotePath(remoteArchivePath);
  const lower = clean.toLowerCase();
  let cmd;
  if (lower.endsWith('.zip')) {
    cmd = `unzip -l ${shQuote(clean)}`;
  } else if (lower.endsWith('.tar.gz') || lower.endsWith('.tgz')) {
    cmd = `tar -tzf ${shQuote(clean)}`;
  } else if (lower.endsWith('.tar')) {
    cmd = `tar -tf ${shQuote(clean)}`;
  } else if (lower.endsWith('.tar.bz2')) {
    cmd = `tar -tjf ${shQuote(clean)}`;
  } else if (lower.endsWith('.tar.xz')) {
    cmd = `tar -tJf ${shQuote(clean)}`;
  } else {
    throw new Error('暂不支持查看此压缩格式');
  }
  const { stdout } = await runAdb(['-s', serial, 'shell', cmd], 30000);
  return { ok: true, output: stdout };
}

async function extractArchive(serial, remoteArchivePath, destDir) {
  const clean = normalizeRemotePath(remoteArchivePath);
  const targetDir = normalizeRemotePath(destDir);
  const lower = clean.toLowerCase();
  let cmd;
  if (lower.endsWith('.zip')) {
    cmd = `mkdir -p ${shQuote(targetDir)} && unzip -o ${shQuote(clean)} -d ${shQuote(targetDir)}`;
  } else if (lower.endsWith('.tar.gz') || lower.endsWith('.tgz')) {
    cmd = `mkdir -p ${shQuote(targetDir)} && tar -xzf ${shQuote(clean)} -C ${shQuote(targetDir)}`;
  } else if (lower.endsWith('.tar')) {
    cmd = `mkdir -p ${shQuote(targetDir)} && tar -xf ${shQuote(clean)} -C ${shQuote(targetDir)}`;
  } else if (lower.endsWith('.tar.bz2')) {
    cmd = `mkdir -p ${shQuote(targetDir)} && tar -xjf ${shQuote(clean)} -C ${shQuote(targetDir)}`;
  } else if (lower.endsWith('.tar.xz')) {
    cmd = `mkdir -p ${shQuote(targetDir)} && tar -xJf ${shQuote(clean)} -C ${shQuote(targetDir)}`;
  } else {
    throw new Error('设备端暂不支持直接解压此格式（支持 zip / tar / tar.gz / tgz / tar.bz2 / tar.xz）');
  }

  const { stdout, stderr } = await runAdb(['-s', serial, 'shell', cmd], 180000);
  return { ok: true, destDir: targetDir, output: (stdout || stderr || '').trim() };
}

function getCacheKey(remotePath, meta = {}) {
  const clean = normalizeRemotePath(remotePath);
  const raw = `${clean}|${meta.size ?? ''}|${meta.modified ?? ''}`;
  return crypto.createHash('sha1').update(raw).digest('hex').slice(0, 16);
}

function getCachedFilePath(serial, remotePath, meta = {}) {
  const clean = normalizeRemotePath(remotePath);
  const safeSerial = serial.replace(/[^a-zA-Z0-9._-]/g, '_');
  const key = getCacheKey(clean, meta);
  const base = path.posix.basename(clean) || 'file';
  return path.join(CACHE_ROOT, safeSerial, 'files', key, base);
}

async function pullToTemp(serial, remotePath, meta = {}) {
  const clean = normalizeRemotePath(remotePath);
  const localPath = getCachedFilePath(serial, clean, meta);
  const hasMeta = meta && (meta.size !== undefined || meta.modified !== undefined);

  if (hasMeta && !meta.force && fs.existsSync(localPath)) {
    try {
      const stat = fs.statSync(localPath);
      if (meta.size === undefined || stat.size === meta.size) {
        return localPath;
      }
    } catch {
      // fall through to re-pull
    }
  }

  if (inFlightPulls.has(localPath)) {
    return inFlightPulls.get(localPath);
  }

  const job = (async () => {
    fs.mkdirSync(path.dirname(localPath), { recursive: true });
    await runAdb(['-s', serial, 'pull', clean, localPath], 300000);
    return localPath;
  })();

  inFlightPulls.set(localPath, job);
  try {
    return await job;
  } finally {
    inFlightPulls.delete(localPath);
  }
}

async function enableWirelessFromUsb(serial, port = 5555) {
  const extra = await getDeviceExtra(serial);
  if (!extra.wifiIp) {
    throw new Error('未获取到设备 Wi-Fi IP，请确认安卓设备已连接 Wi-Fi');
  }
  await runAdb(['-s', serial, 'tcpip', String(port)], 15000);
  await new Promise((r) => setTimeout(r, 1800));
  const address = `${extra.wifiIp}:${port}`;
  const { stdout } = await runAdb(['connect', address], 15000);
  return { ok: true, address, output: stdout.trim() };
}

async function connectWireless(hostPort) {
  const addr = hostPort.trim();
  if (!addr) throw new Error('请输入 IP:端口，例如 192.168.1.100:5555');
  const { stdout } = await runAdb(['connect', addr], 15000);
  if (stdout.toLowerCase().includes('failed') || stdout.toLowerCase().includes('unable')) {
    throw new Error(stdout.trim());
  }
  return { ok: true, output: stdout.trim() };
}

async function pairWireless(hostPort, code) {
  const addr = hostPort.trim();
  const pin = String(code || '').trim();
  if (!addr || !pin) throw new Error('请输入配对地址（IP:端口）和 6 位配对码');
  const { stdout } = await runAdb(['pair', addr, pin], 15000);
  if (stdout.toLowerCase().includes('failed')) {
    throw new Error(stdout.trim());
  }
  return { ok: true, output: stdout.trim() };
}

async function disconnectWireless(hostPort) {
  const { stdout } = await runAdb(['disconnect', hostPort], 10000);
  return { ok: true, output: stdout.trim() };
}

module.exports = {
  CACHE_ROOT,
  getCacheKey,
  getCachedFilePath,
  getAdbInfo,
  listDevices,
  listDir,
  mkdir,
  rename,
  remove,
  copyEntries,
  moveEntries,
  pushFiles,
  pullFiles,
  inspectArchive,
  extractArchive,
  pullToTemp,
  enableWirelessFromUsb,
  connectWireless,
  pairWireless,
  disconnectWireless,
};
