export interface StorageInfo {
  totalBytes: number;
  usedBytes: number;
  availBytes: number;
  percent: number;
}

export interface AdbDevice {
  serial: string;
  state: string;
  model: string;
  device: string;
  isWireless: boolean;
  displayName: string;
  brand: string;
  androidVersion: string;
  wifiIp: string;
  storage: StorageInfo | null;
}

export interface FileEntry {
  name: string;
  path: string;
  isDir: boolean;
  isSymlink: boolean;
  linkTarget: string | null;
  size: number;
  modified: string;
  permissions: string;
  ext: string;
  isArchive: boolean;
}

export interface ApiResult<T> {
  ok: boolean;
  data?: T;
  error?: string;
}

export interface QuickPreviewData {
  kind: 'image' | 'video' | 'text' | 'binary';
  localPath: string;
  size: number;
  mediaUrl?: string;
  posterUrl?: string;
  mimeType?: string;
  dataUrl?: string;
  content?: string;
  truncated?: boolean;
}

export interface ThumbnailData {
  mediaUrl: string | null;
  cached?: boolean;
  skipped?: 'unsupported' | 'too_large' | 'failed';
}

export interface FileMeta {
  size?: number;
  modified?: string;
}

export interface AdbApi {
  getAdbInfo: () => Promise<ApiResult<{ available: boolean; path: string; version?: string; error?: string }>>;
  listDevices: () => Promise<ApiResult<AdbDevice[]>>;
  listDir: (serial: string, dirPath: string, showHidden: boolean) => Promise<ApiResult<{ path: string; entries: FileEntry[] }>>;
  mkdir: (serial: string, targetPath: string) => Promise<ApiResult<{ ok: boolean; path: string }>>;
  rename: (serial: string, oldPath: string, newPath: string) => Promise<ApiResult<{ ok: boolean; path: string }>>;
  remove: (serial: string, targetPaths: string[]) => Promise<ApiResult<{ ok: boolean }>>;
  copyEntries: (serial: string, sourcePaths: string[], destDir: string) => Promise<ApiResult<{ ok: boolean; destDir: string }>>;
  moveEntries: (serial: string, sourcePaths: string[], destDir: string) => Promise<ApiResult<{ ok: boolean; destDir: string }>>;
  pushFiles: (serial: string, localPaths: string[], remoteDir: string) => Promise<ApiResult<{ ok: boolean }>>;
  pullFilesDialog: (serial: string, remotePaths: string[]) => Promise<ApiResult<{ canceled: boolean; localDir?: string }>>;
  chooseAndPushFiles: (serial: string, remoteDir: string) => Promise<ApiResult<{ canceled: boolean }>>;
  inspectArchive: (serial: string, remoteArchivePath: string) => Promise<ApiResult<{ ok: boolean; output: string }>>;
  extractArchive: (serial: string, remoteArchivePath: string, destDir: string) => Promise<ApiResult<{ ok: boolean; destDir: string; output: string }>>;
  openOnMac: (serial: string, remotePath: string) => Promise<ApiResult<{ localPath: string }>>;
  quickPreview: (serial: string, remotePath: string, meta?: FileMeta) => Promise<ApiResult<QuickPreviewData>>;
  getThumbnail: (serial: string, remotePath: string, meta?: FileMeta) => Promise<ApiResult<ThumbnailData>>;
  startDragOut: (serial: string, remotePath: string) => void;
  enableWirelessFromUsb: (serial: string, port?: number) => Promise<ApiResult<{ ok: boolean; address: string; output: string }>>;
  connectWireless: (hostPort: string) => Promise<ApiResult<{ ok: boolean; output: string }>>;
  pairWireless: (hostPort: string, code: string) => Promise<ApiResult<{ ok: boolean; output: string }>>;
  disconnectWireless: (hostPort: string) => Promise<ApiResult<{ ok: boolean; output: string }>>;
  getPathForFile: (file: File) => string;
}

declare global {
  interface Window {
    adbApi: AdbApi;
  }
}
