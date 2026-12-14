import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Archive,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ArrowUpDown,
  Camera,
  Check,
  CheckCircle2,
  CheckSquare,
  ChevronLeft,
  ChevronRight,
  ClipboardPaste,
  Copy,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  File,
  FileCode,
  FileImage,
  FileText,
  Film,
  Folder,
  FolderInput,
  FolderPlus,
  HardDrive,
  LayoutGrid,
  LayoutList,
  Loader2,
  Pencil,
  RefreshCw,
  Scissors,
  Search,
  Smartphone,
  Star,
  StarOff,
  Trash2,
  Upload,
  Wifi,
  WifiOff,
  X,
  AlertCircle,
} from 'lucide-react';
import type { AdbDevice, FileEntry, QuickPreviewData } from './types';
import { isImageEntry, isMediaEntry, isVideoEntry, setCachedThumbnail } from './media';
import { CardMediaCover, ListMediaThumb } from './components/MediaCover';

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '-';
  if (bytes === 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const val = bytes / Math.pow(1024, i);
  return `${val >= 100 || i === 0 ? val.toFixed(0) : val.toFixed(1)} ${units[i]}`;
}

function getParentDir(p: string): string {
  if (!p || p === '/') return '/';
  const clean = p.replace(/\/+$/, '');
  const idx = clean.lastIndexOf('/');
  return idx <= 0 ? '/' : clean.slice(0, idx);
}

function stripArchiveExt(name: string): string {
  return name.replace(/\.(tar\.gz|tar\.bz2|tar\.xz|tgz|zip|tar)$/i, '');
}

function normalizeDirPath(p: string): string {
  const trimmed = p.trim();
  if (!trimmed || trimmed === '/') return '/';
  return trimmed.replace(/\/+$/, '') || '/';
}

function getDefaultDirLabel(dirPath: string): string {
  const norm = normalizeDirPath(dirPath);
  if (norm === '/') return '根目录 (/)';
  const parts = norm.split('/').filter(Boolean);
  return parts[parts.length - 1] || norm;
}

const FAVORITE_DIRS_STORAGE_KEY = 'adb-finder:favoriteDirs';

interface FavoriteDir {
  path: string;
  label: string;
}

const SHORTCUTS = [
  { label: '内部存储', path: '/sdcard', icon: HardDrive },
  { label: '下载 (Download)', path: '/sdcard/Download', icon: Download },
  { label: '相册 (DCIM)', path: '/sdcard/DCIM', icon: Camera },
  { label: '文档 (Documents)', path: '/sdcard/Documents', icon: FileText },
  { label: '图片 (Pictures)', path: '/sdcard/Pictures', icon: FileImage },
  { label: '根目录 (/)', path: '/', icon: Folder },
];

const BUILTIN_SHORTCUT_PATHS = new Set(SHORTCUTS.map((s) => normalizeDirPath(s.path)));

type SortKey = 'name' | 'size' | 'modified';
type ViewMode = 'list' | 'card';

type ContextMenuState =
  | { kind: 'entry'; x: number; y: number; entry: FileEntry }
  | { kind: 'blank'; x: number; y: number }
  | { kind: 'favorite'; x: number; y: number; favorite: FavoriteDir };

interface ToastItem {
  id: number;
  type: 'info' | 'success' | 'error';
  message: string;
}

export default function App() {
  const [devices, setDevices] = useState<AdbDevice[]>([]);
  const [selectedSerial, setSelectedSerial] = useState<string>('');
  const [currentPath, setCurrentPath] = useState<string>('/sdcard');
  const [history, setHistory] = useState<string[]>(['/sdcard']);
  const [historyIdx, setHistoryIdx] = useState<number>(0);

  const [entries, setEntries] = useState<FileEntry[]>([]);
  const [loading, setLoading] = useState<boolean>(false);
  const [refreshingDevices, setRefreshingDevices] = useState<boolean>(false);
  const [busyMessage, setBusyMessage] = useState<string>('');
  const [showHidden, setShowHidden] = useState<boolean>(false);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [sortKey, setSortKey] = useState<SortKey>('name');
  const [sortAsc, setSortAsc] = useState<boolean>(true);
  const [viewMode, setViewMode] = useState<ViewMode>(() => {
    try {
      return localStorage.getItem('adb-finder:viewMode') === 'card' ? 'card' : 'list';
    } catch {
      return 'list';
    }
  });
  const [favoriteDirs, setFavoriteDirs] = useState<FavoriteDir[]>(() => {
    try {
      const raw = localStorage.getItem(FAVORITE_DIRS_STORAGE_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      const seen = new Set<string>();
      const valid: FavoriteDir[] = [];
      for (const item of parsed) {
        if (!item || typeof item.path !== 'string') continue;
        const norm = normalizeDirPath(item.path);
        if (BUILTIN_SHORTCUT_PATHS.has(norm) || seen.has(norm)) continue;
        seen.add(norm);
        const label =
          typeof item.label === 'string' && item.label.trim()
            ? item.label.trim()
            : getDefaultDirLabel(norm);
        valid.push({ path: norm, label });
      }
      return valid;
    } catch {
      return [];
    }
  });
  const [renameFavTarget, setRenameFavTarget] = useState<FavoriteDir | null>(null);
  const [renameFavLabel, setRenameFavLabel] = useState<string>('');
  const [selectedPaths, setSelectedPaths] = useState<Set<string>>(new Set());
  const [multiSelectMode, setMultiSelectMode] = useState<boolean>(false);
  const [anchorPath, setAnchorPath] = useState<string | null>(null);
  const [clipboard, setClipboard] = useState<{ mode: 'copy' | 'move'; paths: string[] } | null>(null);

  // Move / Copy To destination modal (interactive folder picker)
  const [transferModal, setTransferModal] = useState<{ mode: 'copy' | 'move'; paths: string[] } | null>(null);
  const [pickerPath, setPickerPath] = useState<string>('/sdcard');
  const [pickerDirs, setPickerDirs] = useState<FileEntry[]>([]);
  const [pickerLoading, setPickerLoading] = useState<boolean>(false);
  const [pickerSelectedDir, setPickerSelectedDir] = useState<string | null>(null);
  const [pickerFilter, setPickerFilter] = useState<string>('');
  const [pickerMkdirOpen, setPickerMkdirOpen] = useState<boolean>(false);
  const [pickerMkdirName, setPickerMkdirName] = useState<string>('');

  // Path bar editing
  const [editingPath, setEditingPath] = useState<boolean>(false);
  const [pathDraft, setPathDraft] = useState<string>('/sdcard');
  const pathInputRef = useRef<HTMLInputElement>(null);

  // Drag & Drop (external upload from Finder + internal move between folders)
  const INTERNAL_DRAG_MIME = 'application/x-adb-finder-paths';
  const [isDragOver, setIsDragOver] = useState<boolean>(false);
  const dragCounter = useRef<number>(0);
  const [internalDragPaths, setInternalDragPaths] = useState<string[] | null>(null);
  const internalDragPathsRef = useRef<string[] | null>(null);
  const draggingOutRef = useRef<boolean>(false);
  const [dropTargetDir, setDropTargetDir] = useState<string | null>(null);

  // Mouse marquee (rubber-band) selection in Card view
  const fileListWrapRef = useRef<HTMLDivElement>(null);
  const [marqueeBox, setMarqueeBox] = useState<{
    left: number;
    top: number;
    width: number;
    height: number;
  } | null>(null);
  const suppressNextBlankClickRef = useRef<boolean>(false);

  // Context Menu
  const [ctxMenu, setCtxMenu] = useState<ContextMenuState | null>(null);
  const ctxMenuRef = useRef<HTMLDivElement>(null);
  const [ctxMenuPos, setCtxMenuPos] = useState<{ top: number; left: number; flipSubmenu: boolean }>({
    top: 0,
    left: 0,
    flipSubmenu: false,
  });

  // Modals
  const [mkdirOpen, setMkdirOpen] = useState<boolean>(false);
  const [mkdirName, setMkdirName] = useState<string>('');

  const [renameTarget, setRenameTarget] = useState<FileEntry | null>(null);
  const [renameName, setRenameName] = useState<string>('');

  const [extractTarget, setExtractTarget] = useState<FileEntry | null>(null);
  const [extractDest, setExtractDest] = useState<string>('');
  const [extractInspect, setExtractInspect] = useState<string>('');
  const [extractInspectLoading, setExtractInspectLoading] = useState<boolean>(false);

  const [previewTarget, setPreviewTarget] = useState<FileEntry | null>(null);
  const [previewData, setPreviewData] = useState<QuickPreviewData | null>(null);
  const [previewLoading, setPreviewLoading] = useState<boolean>(false);
  const [previewVideoError, setPreviewVideoError] = useState<boolean>(false);
  const previewReqIdRef = useRef<number>(0);

  const [wirelessOpen, setWirelessOpen] = useState<boolean>(false);
  const [wirelessTab, setWirelessTab] = useState<'connect' | 'pair'>('connect');
  const [wirelessAddr, setWirelessAddr] = useState<string>('');
  const [pairAddr, setPairAddr] = useState<string>('');
  const [pairCode, setPairCode] = useState<string>('');

  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const pushToast = useCallback((type: ToastItem['type'], message: string) => {
    const id = Date.now() + Math.random();
    setToasts((prev) => [...prev, { id, type, message }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 3600);
  }, []);

  const currentDevice = useMemo(
    () => devices.find((d) => d.serial === selectedSerial) || null,
    [devices, selectedSerial]
  );

  const refreshDevices = useCallback(async (manual = false) => {
    const startAt = Date.now();
    if (manual) setRefreshingDevices(true);
    try {
      const res = await window.adbApi.listDevices();
      if (!res.ok) {
        pushToast('error', `获取设备失败：${res.error}`);
        return;
      }
      const list = res.data || [];
      setDevices(list);
      setSelectedSerial((prev) => {
        if (prev && list.some((d) => d.serial === prev && d.state === 'device')) return prev;
        const firstReady = list.find((d) => d.state === 'device');
        return firstReady ? firstReady.serial : list[0]?.serial || '';
      });
    } finally {
      if (manual) {
        const elapsed = Date.now() - startAt;
        const remain = Math.max(0, 550 - elapsed);
        window.setTimeout(() => setRefreshingDevices(false), remain);
      }
    }
  }, [pushToast]);

  const loadDir = useCallback(
    async (serial: string, dirPath: string, hidden: boolean) => {
      if (!serial) {
        setEntries([]);
        return;
      }
      setLoading(true);
      setSelectedPaths(new Set());
      setMultiSelectMode(false);
      setAnchorPath(null);
      const res = await window.adbApi.listDir(serial, dirPath, hidden);
      setLoading(false);
      if (!res.ok || !res.data) {
        pushToast('error', `无法读取目录 ${dirPath}：${res.error || '未知错误'}`);
        return;
      }
      setCurrentPath(res.data.path);
      setPathDraft(res.data.path);
      setEntries(res.data.entries);
    },
    [pushToast]
  );

  const navigateTo = useCallback(
    (targetPath: string, recordHistory = true) => {
      if (!selectedSerial) return;
      const clean = targetPath.trim() || '/sdcard';
      if (recordHistory) {
        setHistory((prev) => {
          const sliced = prev.slice(0, historyIdx + 1);
          if (sliced[sliced.length - 1] === clean) return sliced;
          return [...sliced, clean];
        });
        setHistoryIdx((prev) => prev + 1);
      }
      setSearchQuery('');
      setEditingPath(false);
      loadDir(selectedSerial, clean, showHidden);
    },
    [selectedSerial, historyIdx, showHidden, loadDir]
  );

  // Initial load + device auto-refresh every 5s
  useEffect(() => {
    refreshDevices();
    const timer = setInterval(refreshDevices, 5000);
    return () => clearInterval(timer);
  }, [refreshDevices]);

  // Reload dir when device or showHidden changes
  useEffect(() => {
    if (selectedSerial && currentDevice?.state === 'device') {
      loadDir(selectedSerial, currentPath, showHidden);
    } else {
      setEntries([]);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedSerial, showHidden]);

  // Persist view mode
  useEffect(() => {
    try {
      localStorage.setItem('adb-finder:viewMode', viewMode);
    } catch {
      // ignore storage errors
    }
  }, [viewMode]);

  // Persist favorite directories
  useEffect(() => {
    try {
      localStorage.setItem(FAVORITE_DIRS_STORAGE_KEY, JSON.stringify(favoriteDirs));
    } catch {
      // ignore storage errors
    }
  }, [favoriteDirs]);

  const isBuiltinShortcut = useCallback(
    (dirPath: string) => BUILTIN_SHORTCUT_PATHS.has(normalizeDirPath(dirPath)),
    []
  );

  const isFavoriteDir = useCallback(
    (dirPath: string) => {
      const norm = normalizeDirPath(dirPath);
      return favoriteDirs.some((f) => f.path === norm);
    },
    [favoriteDirs]
  );

  const addFavoriteDir = useCallback(
    (dirPath: string, customLabel?: string) => {
      const norm = normalizeDirPath(dirPath);
      if (BUILTIN_SHORTCUT_PATHS.has(norm)) {
        pushToast('info', '该目录已是默认常用目录');
        return;
      }
      const label = (customLabel || getDefaultDirLabel(norm)).trim() || norm;
      setFavoriteDirs((prev) => {
        if (prev.some((f) => f.path === norm)) return prev;
        return [...prev, { path: norm, label }];
      });
      pushToast('success', `已收藏到常用目录：「${label}」`);
    },
    [pushToast]
  );

  const removeFavoriteDir = useCallback(
    (dirPath: string) => {
      const norm = normalizeDirPath(dirPath);
      const existing = favoriteDirs.find((f) => f.path === norm);
      if (!existing) return;
      setFavoriteDirs((prev) => prev.filter((f) => f.path !== norm));
      pushToast('info', `已从常用目录移除：「${existing.label}」`);
    },
    [favoriteDirs, pushToast]
  );

  const toggleFavoriteDir = useCallback(
    (dirPath: string, customLabel?: string) => {
      const norm = normalizeDirPath(dirPath);
      if (BUILTIN_SHORTCUT_PATHS.has(norm)) {
        pushToast('info', '该目录已是默认常用目录');
        return;
      }
      if (favoriteDirs.some((f) => f.path === norm)) {
        removeFavoriteDir(norm);
      } else {
        addFavoriteDir(norm, customLabel);
      }
    },
    [favoriteDirs, addFavoriteDir, removeFavoriteDir, pushToast]
  );

  const handleRenameFavorite = () => {
    if (!renameFavTarget) return;
    const label = renameFavLabel.trim();
    if (!label) return;
    setFavoriteDirs((prev) =>
      prev.map((f) => (f.path === renameFavTarget.path ? { ...f, label } : f))
    );
    setRenameFavTarget(null);
    pushToast('success', `已将常用目录标签修改为「${label}」`);
  };

  const filteredEntries = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = q ? entries.filter((e) => e.name.toLowerCase().includes(q)) : [...entries];
    list.sort((a, b) => {
      if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
      let cmp = 0;
      if (sortKey === 'name') {
        cmp = a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
      } else if (sortKey === 'size') {
        cmp = a.size - b.size;
      } else {
        cmp = a.modified.localeCompare(b.modified);
      }
      return sortAsc ? cmp : -cmp;
    });
    return list;
  }, [entries, searchQuery, sortKey, sortAsc]);

  const previewableEntries = useMemo(
    () => filteredEntries.filter((e) => !e.isDir && !e.isArchive),
    [filteredEntries]
  );

  const previewIndex = useMemo(() => {
    if (!previewTarget) return -1;
    return previewableEntries.findIndex((e) => e.path === previewTarget.path);
  }, [previewTarget, previewableEntries]);

  // Global keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isInput =
        target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable);

      if (previewTarget && !isInput) {
        if (e.key === 'ArrowLeft' && previewIndex > 0) {
          e.preventDefault();
          handleQuickPreview(previewableEntries[previewIndex - 1]);
          return;
        }
        if (e.key === 'ArrowRight' && previewIndex >= 0 && previewIndex < previewableEntries.length - 1) {
          e.preventDefault();
          handleQuickPreview(previewableEntries[previewIndex + 1]);
          return;
        }
      }

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'l') {
        e.preventDefault();
        setEditingPath(true);
        setPathDraft(currentPath);
        setTimeout(() => {
          pathInputRef.current?.focus();
          pathInputRef.current?.select();
        }, 10);
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'r') {
        e.preventDefault();
        if (selectedSerial) loadDir(selectedSerial, currentPath, showHidden);
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'a' && !isInput) {
        e.preventDefault();
        setMultiSelectMode(true);
        setSelectedPaths(new Set(filteredEntries.map((item) => item.path)));
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'c' && !isInput && selectedPaths.size > 0) {
        e.preventDefault();
        handleCopyToClipboard(Array.from(selectedPaths));
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'x' && !isInput && selectedPaths.size > 0) {
        e.preventDefault();
        handleCutToClipboard(Array.from(selectedPaths));
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'v' && !isInput && clipboard) {
        e.preventDefault();
        // Finder style: Cmd+Option+V moves copied items here
        handlePaste(e.altKey ? 'move' : undefined);
      } else if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'n' && !isInput) {
        e.preventDefault();
        if (selectedSerial && currentDevice?.state === 'device') {
          setMkdirName('');
          setMkdirOpen(true);
        }
      } else if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key === '.' && !isInput) {
        e.preventDefault();
        setShowHidden((v) => !v);
      } else if ((e.metaKey || e.ctrlKey) && e.key === 'Backspace' && !isInput && selectedPaths.size > 0) {
        e.preventDefault();
        handleDelete(Array.from(selectedPaths));
      } else if (e.key === 'Escape') {
        setCtxMenu(null);
        setEditingPath(false);
        setPreviewTarget(null);
        setTransferModal(null);
        setRenameFavTarget(null);
        if (multiSelectMode) {
          setMultiSelectMode(false);
          setSelectedPaths(new Set());
          setAnchorPath(null);
        }
      } else if (e.key === ' ' && !isInput && selectedPaths.size === 1) {
        e.preventDefault();
        const onlyPath = Array.from(selectedPaths)[0];
        const entry = entries.find((item) => item.path === onlyPath);
        if (entry && !entry.isDir) {
          handleQuickPreview(entry);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentPath, selectedSerial, currentDevice, showHidden, selectedPaths, entries, filteredEntries, clipboard, multiSelectMode, previewTarget, previewIndex, previewableEntries]);

  // Close context menu on click or window blur
  useEffect(() => {
    const close = () => setCtxMenu(null);
    window.addEventListener('click', close);
    window.addEventListener('blur', close);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('blur', close);
    };
  }, []);

  // Clamp context menu within viewport bounds
  useLayoutEffect(() => {
    if (!ctxMenu) return;
    const el = ctxMenuRef.current;
    const width = el?.offsetWidth ?? 220;
    const height = el?.offsetHeight ?? 320;
    const margin = 8;
    const left = Math.max(margin, Math.min(ctxMenu.x, window.innerWidth - width - margin));
    const top = Math.max(margin, Math.min(ctxMenu.y, window.innerHeight - height - margin));
    const flipSubmenu = left + width + 168 > window.innerWidth - margin;
    setCtxMenuPos({ top, left, flipSubmenu });
  }, [ctxMenu]);

  const toggleSort = (key: SortKey) => {
    if (sortKey === key) {
      setSortAsc((v) => !v);
    } else {
      setSortKey(key);
      setSortAsc(true);
    }
  };

  const canGoBack = historyIdx > 0;
  const canGoForward = historyIdx < history.length - 1;

  const handleBack = () => {
    if (!canGoBack || !selectedSerial) return;
    const nextIdx = historyIdx - 1;
    setHistoryIdx(nextIdx);
    loadDir(selectedSerial, history[nextIdx], showHidden);
  };

  const handleForward = () => {
    if (!canGoForward || !selectedSerial) return;
    const nextIdx = historyIdx + 1;
    setHistoryIdx(nextIdx);
    loadDir(selectedSerial, history[nextIdx], showHidden);
  };

  const handleGoUp = () => {
    const parent = getParentDir(currentPath);
    if (parent !== currentPath) navigateTo(parent);
  };

  const handleUploadDialog = async () => {
    if (!selectedSerial) return;
    setBusyMessage('正在上传到设备...');
    const res = await window.adbApi.chooseAndPushFiles(selectedSerial, currentPath);
    setBusyMessage('');
    if (!res.ok) {
      pushToast('error', `上传失败：${res.error}`);
      return;
    }
    if (!res.data?.canceled) {
      pushToast('success', '上传完成');
      loadDir(selectedSerial, currentPath, showHidden);
    }
  };

  const handleDownload = async (pathsToPull: string[]) => {
    if (!selectedSerial || pathsToPull.length === 0) return;
    setBusyMessage(`正在下载 ${pathsToPull.length} 项到 Mac...`);
    const res = await window.adbApi.pullFilesDialog(selectedSerial, pathsToPull);
    setBusyMessage('');
    if (!res.ok) {
      pushToast('error', `下载失败：${res.error}`);
      return;
    }
    if (!res.data?.canceled) {
      pushToast('success', `已保存到 ${res.data?.localDir}`);
    }
  };

  const handleMkdir = async () => {
    const name = mkdirName.trim();
    if (!selectedSerial || !name) return;
    const target = currentPath === '/' ? `/${name}` : `${currentPath}/${name}`;
    const res = await window.adbApi.mkdir(selectedSerial, target);
    if (!res.ok) {
      pushToast('error', `新建文件夹失败：${res.error}`);
      return;
    }
    setMkdirOpen(false);
    setMkdirName('');
    pushToast('success', `已创建文件夹 ${name}`);
    loadDir(selectedSerial, currentPath, showHidden);
  };

  const handleRename = async () => {
    if (!selectedSerial || !renameTarget) return;
    const name = renameName.trim();
    if (!name || name === renameTarget.name) {
      setRenameTarget(null);
      return;
    }
    const parent = getParentDir(renameTarget.path);
    const newPath = parent === '/' ? `/${name}` : `${parent}/${name}`;
    const res = await window.adbApi.rename(selectedSerial, renameTarget.path, newPath);
    if (!res.ok) {
      pushToast('error', `重命名失败：${res.error}`);
      return;
    }
    setRenameTarget(null);
    if (renameTarget.isDir) {
      const oldNorm = normalizeDirPath(renameTarget.path);
      const newNorm = normalizeDirPath(newPath);
      setFavoriteDirs((prev) =>
        prev.map((f) => {
          if (f.path === oldNorm) {
            return {
              path: newNorm,
              label: f.label === renameTarget.name ? name : f.label,
            };
          }
          if (f.path.startsWith(`${oldNorm}/`)) {
            return {
              ...f,
              path: `${newNorm}${f.path.slice(oldNorm.length)}`,
            };
          }
          return f;
        })
      );
    }
    pushToast('success', `已重命名为 ${name}`);
    loadDir(selectedSerial, currentPath, showHidden);
  };

  const handleDelete = async (pathsToDelete: string[]) => {
    if (!selectedSerial || pathsToDelete.length === 0) return;
    const label =
      pathsToDelete.length === 1
        ? pathsToDelete[0].split('/').pop()
        : `${pathsToDelete.length} 个项目`;
    if (!window.confirm(`确定要从安卓设备永久删除「${label}」吗？此操作不可撤销。`)) return;
    setBusyMessage('正在删除...');
    const res = await window.adbApi.remove(selectedSerial, pathsToDelete);
    setBusyMessage('');
    if (!res.ok) {
      pushToast('error', `删除失败：${res.error}`);
      return;
    }
    pushToast('success', `已删除 ${label}`);
    loadDir(selectedSerial, currentPath, showHidden);
  };

  const handleCopyToClipboard = (pathsToCopy: string[]) => {
    if (pathsToCopy.length === 0) return;
    setClipboard({ mode: 'copy', paths: pathsToCopy });
    pushToast('info', `已复制 ${pathsToCopy.length} 项，前往目标目录按 ⌘V 粘贴`);
  };

  const handleCutToClipboard = (pathsToCut: string[]) => {
    if (pathsToCut.length === 0) return;
    setClipboard({ mode: 'move', paths: pathsToCut });
    pushToast('info', `已剪切 ${pathsToCut.length} 项，前往目标目录按 ⌘V 移动`);
  };

  const handlePaste = async (overrideMode?: 'copy' | 'move', destOverride?: string) => {
    if (!selectedSerial || !clipboard || clipboard.paths.length === 0) return;
    const mode = overrideMode || clipboard.mode;
    const destDir = destOverride || currentPath;
    setBusyMessage(
      mode === 'move'
        ? `正在移动 ${clipboard.paths.length} 项到 ${destDir}...`
        : `正在复制 ${clipboard.paths.length} 项到 ${destDir}...`
    );
    const res =
      mode === 'move'
        ? await window.adbApi.moveEntries(selectedSerial, clipboard.paths, destDir)
        : await window.adbApi.copyEntries(selectedSerial, clipboard.paths, destDir);
    setBusyMessage('');
    if (!res.ok) {
      pushToast('error', `${mode === 'move' ? '移动' : '复制'}失败：${res.error}`);
      return;
    }
    if (mode === 'move') {
      setClipboard(null);
    }
    pushToast(
      'success',
      `已${mode === 'move' ? '移动' : '复制'} ${clipboard.paths.length} 项到 ${destDir}`
    );
    loadDir(selectedSerial, currentPath, showHidden);
  };

  const loadPickerDir = useCallback(
    async (dirPath: string) => {
      if (!selectedSerial) return;
      setPickerLoading(true);
      setPickerSelectedDir(null);
      setPickerFilter('');
      setPickerMkdirOpen(false);
      setPickerMkdirName('');
      const res = await window.adbApi.listDir(selectedSerial, dirPath, showHidden);
      setPickerLoading(false);
      if (!res.ok || !res.data) {
        pushToast('error', `无法读取目录 ${dirPath}：${res.error || '未知错误'}`);
        return;
      }
      const dirs = res.data.entries
        .filter((e) => e.isDir)
        .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
      setPickerPath(res.data.path);
      setPickerDirs(dirs);
    },
    [selectedSerial, showHidden, pushToast]
  );

  const openTransferModal = (mode: 'copy' | 'move', pathsToTransfer: string[]) => {
    if (pathsToTransfer.length === 0) return;
    setTransferModal({ mode, paths: pathsToTransfer });
    setPickerPath(currentPath);
    setPickerDirs([]);
    setPickerSelectedDir(null);
    setPickerFilter('');
    setPickerMkdirOpen(false);
    setPickerMkdirName('');
    loadPickerDir(currentPath);
  };

  const handlePickerMkdir = async () => {
    const name = pickerMkdirName.trim();
    if (!selectedSerial || !name) return;
    const target = pickerPath === '/' ? `/${name}` : `${pickerPath}/${name}`;
    const res = await window.adbApi.mkdir(selectedSerial, target);
    if (!res.ok) {
      pushToast('error', `新建文件夹失败：${res.error}`);
      return;
    }
    setPickerMkdirOpen(false);
    setPickerMkdirName('');
    pushToast('success', `已创建文件夹 ${name}`);
    await loadPickerDir(target);
  };

  const isTargetInsideSources = (sourcePaths: string[], targetDir: string) =>
    sourcePaths.some((p) => targetDir === p || targetDir.startsWith(p === '/' ? '/' : `${p}/`));

  const isValidMoveTarget = (sourcePaths: string[], targetDir: string) => {
    if (sourcePaths.length === 0) return false;
    if (isTargetInsideSources(sourcePaths, targetDir)) return false;
    return sourcePaths.some((p) => getParentDir(p) !== targetDir);
  };

  const transferEffectiveDest = pickerSelectedDir || pickerPath;

  const transferDestInvalidReason = useMemo(() => {
    if (!transferModal) return '';
    if (isTargetInsideSources(transferModal.paths, transferEffectiveDest)) {
      return '不能移入自身或其子目录';
    }
    if (
      transferModal.mode === 'move' &&
      !transferModal.paths.some((p) => getParentDir(p) !== transferEffectiveDest)
    ) {
      return '项目已在当前目标目录中';
    }
    return '';
  }, [transferModal, transferEffectiveDest]);

  const pickerBreadcrumbs = useMemo(() => {
    const parts = pickerPath.split('/').filter(Boolean);
    const items: { label: string; path: string }[] = [{ label: '/', path: '/' }];
    let acc = '';
    for (const part of parts) {
      acc += '/' + part;
      items.push({ label: part, path: acc });
    }
    return items;
  }, [pickerPath]);

  const filteredPickerDirs = useMemo(() => {
    const q = pickerFilter.trim().toLowerCase();
    return q ? pickerDirs.filter((d) => d.name.toLowerCase().includes(q)) : pickerDirs;
  }, [pickerDirs, pickerFilter]);

  const handleTransferConfirm = async () => {
    if (!selectedSerial || !transferModal || transferDestInvalidReason) return;
    const { mode, paths } = transferModal;
    const dest = transferEffectiveDest;
    setBusyMessage(
      mode === 'move'
        ? `正在移动 ${paths.length} 项到 ${dest}...`
        : `正在复制 ${paths.length} 项到 ${dest}...`
    );
    const res =
      mode === 'move'
        ? await window.adbApi.moveEntries(selectedSerial, paths, dest)
        : await window.adbApi.copyEntries(selectedSerial, paths, dest);
    setBusyMessage('');
    if (!res.ok) {
      pushToast('error', `${mode === 'move' ? '移动' : '复制'}失败：${res.error}`);
      return;
    }
    setTransferModal(null);
    pushToast('success', `已${mode === 'move' ? '移动' : '复制'} ${paths.length} 项 → ${dest}`);
    loadDir(selectedSerial, currentPath, showHidden);
  };

  const handleMarqueeMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.button !== 0 || filteredEntries.length === 0) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest('.file-card, .file-drag-handle, thead, button, input, .drop-overlay')) return;

    const wrap = fileListWrapRef.current;
    if (!wrap) return;
    const initialRect = wrap.getBoundingClientRect();
    // Ignore clicks on native scrollbar track
    if (e.clientX >= initialRect.left + wrap.clientWidth || e.clientY >= initialRect.top + wrap.clientHeight) {
      return;
    }

    const startX = e.clientX - initialRect.left + wrap.scrollLeft;
    const startY = e.clientY - initialRect.top + wrap.scrollTop;
    const additive = e.metaKey || e.ctrlKey || e.shiftKey;
    const baseSelection = additive ? new Set(selectedPaths) : new Set<string>();

    let lastClientX = e.clientX;
    let lastClientY = e.clientY;
    let active = false;
    let rafId = 0;

    const updateSelectionFromPointer = () => {
      const rect = wrap.getBoundingClientRect();
      const clampedX = Math.max(rect.left, Math.min(lastClientX, rect.left + wrap.clientWidth));
      const clampedY = Math.max(rect.top, Math.min(lastClientY, rect.top + wrap.clientHeight));
      const curX = clampedX - rect.left + wrap.scrollLeft;
      const curY = clampedY - rect.top + wrap.scrollTop;

      if (!active) {
        if (Math.hypot(curX - startX, curY - startY) < 4) return;
        active = true;
      }

      const left = Math.min(startX, curX);
      const top = Math.min(startY, curY);
      const width = Math.abs(curX - startX);
      const height = Math.abs(curY - startY);
      const right = left + width;
      const bottom = top + height;

      setMarqueeBox({ left, top, width, height });

      const next = new Set(baseSelection);
      const items = wrap.querySelectorAll<HTMLElement>(
        '.file-card[data-entry-path], .file-row[data-entry-path]'
      );
      let lastHit: string | null = null;
      items.forEach((el) => {
        const cRect = el.getBoundingClientRect();
        const cLeft = cRect.left - rect.left + wrap.scrollLeft;
        const cTop = cRect.top - rect.top + wrap.scrollTop;
        const cRight = cLeft + cRect.width;
        const cBottom = cTop + cRect.height;
        const intersects = !(cRight < left || cLeft > right || cBottom < top || cTop > bottom);
        if (intersects) {
          const p = el.dataset.entryPath;
          if (p) {
            next.add(p);
            lastHit = p;
          }
        }
      });

      setSelectedPaths((prev) => {
        if (prev.size === next.size) {
          let same = true;
          for (const p of prev) {
            if (!next.has(p)) {
              same = false;
              break;
            }
          }
          if (same) return prev;
        }
        return next;
      });
      if (lastHit) setAnchorPath(lastHit);
    };

    const autoScrollStep = () => {
      const rect = wrap.getBoundingClientRect();
      const edge = 36;
      let dy = 0;
      if (lastClientY < rect.top + edge) {
        dy = -Math.ceil(((rect.top + edge - lastClientY) / edge) * 14);
      } else if (lastClientY > rect.bottom - edge) {
        dy = Math.ceil(((lastClientY - (rect.bottom - edge)) / edge) * 14);
      }
      if (dy !== 0) {
        const prevScroll = wrap.scrollTop;
        wrap.scrollTop += dy;
        if (wrap.scrollTop !== prevScroll && active) {
          updateSelectionFromPointer();
        }
      }
      rafId = window.requestAnimationFrame(autoScrollStep);
    };

    const onMouseMove = (ev: MouseEvent) => {
      lastClientX = ev.clientX;
      lastClientY = ev.clientY;
      updateSelectionFromPointer();
      if (active && !rafId) {
        rafId = window.requestAnimationFrame(autoScrollStep);
      }
    };

    const onMouseUp = () => {
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
      if (rafId) {
        window.cancelAnimationFrame(rafId);
        rafId = 0;
      }
      setMarqueeBox(null);
      if (active) {
        suppressNextBlankClickRef.current = true;
        window.setTimeout(() => {
          suppressNextBlankClickRef.current = false;
        }, 0);
      }
    };

    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
  };

  const handleRowClick = (e: React.MouseEvent, entry: FileEntry, idx: number) => {
    if (suppressNextBlankClickRef.current) return;
    if (e.shiftKey && anchorPath) {
      const anchorIdx = filteredEntries.findIndex((item) => item.path === anchorPath);
      if (anchorIdx !== -1) {
        const start = Math.min(anchorIdx, idx);
        const end = Math.max(anchorIdx, idx);
        const rangePaths = filteredEntries.slice(start, end + 1).map((item) => item.path);
        setMultiSelectMode(true);
        setSelectedPaths((prev) => {
          const next = e.metaKey || e.ctrlKey ? new Set(prev) : new Set<string>();
          rangePaths.forEach((p) => next.add(p));
          return next;
        });
        return;
      }
    }

    if (e.metaKey || e.ctrlKey) {
      setMultiSelectMode(true);
      setSelectedPaths((prev) => {
        const next = new Set(prev);
        if (next.has(entry.path)) next.delete(entry.path);
        else next.add(entry.path);
        return next;
      });
      setAnchorPath(entry.path);
      return;
    }

    if (multiSelectMode) {
      toggleRowCheckbox(entry.path);
      return;
    }

    setSelectedPaths(new Set([entry.path]));
    setAnchorPath(entry.path);
  };

  const toggleMultiSelectMode = () => {
    if (multiSelectMode) {
      setMultiSelectMode(false);
      setSelectedPaths(new Set());
      setAnchorPath(null);
    } else {
      setMultiSelectMode(true);
    }
  };

  const toggleRowCheckbox = (entryPath: string) => {
    setSelectedPaths((prev) => {
      const next = new Set(prev);
      if (next.has(entryPath)) next.delete(entryPath);
      else next.add(entryPath);
      return next;
    });
    setAnchorPath(entryPath);
  };

  const allSelected =
    filteredEntries.length > 0 && filteredEntries.every((item) => selectedPaths.has(item.path));

  const toggleSelectAll = () => {
    if (allSelected) {
      setSelectedPaths(new Set());
    } else {
      setSelectedPaths(new Set(filteredEntries.map((item) => item.path)));
    }
  };

  const openExtractModal = async (entry: FileEntry) => {
    if (!selectedSerial) return;
    setExtractTarget(entry);
    setExtractDest(getParentDir(entry.path));
    setExtractInspect('');
    setExtractInspectLoading(true);
    const res = await window.adbApi.inspectArchive(selectedSerial, entry.path);
    setExtractInspectLoading(false);
    if (res.ok && res.data) {
      setExtractInspect(res.data.output || '(空压缩包)');
    } else {
      setExtractInspect(`无法预览压缩包列表：${res.error || '未知错误'}`);
    }
  };

  const handleExtractConfirm = async () => {
    if (!selectedSerial || !extractTarget || !extractDest.trim()) return;
    setBusyMessage(`正在设备端解压 ${extractTarget.name}...`);
    const res = await window.adbApi.extractArchive(
      selectedSerial,
      extractTarget.path,
      extractDest.trim()
    );
    setBusyMessage('');
    if (!res.ok) {
      pushToast('error', `解压失败：${res.error}`);
      return;
    }
    const targetDir = res.data?.destDir || extractDest.trim();
    setExtractTarget(null);
    pushToast('success', `解压完成 → ${targetDir}`);
    if (targetDir === currentPath) {
      loadDir(selectedSerial, currentPath, showHidden);
    } else {
      navigateTo(targetDir);
    }
  };

  const handleOpenOnMac = async (entry: FileEntry) => {
    if (!selectedSerial) return;
    setBusyMessage(`正在拉取并用 Mac 打开 ${entry.name}...`);
    const res = await window.adbApi.openOnMac(selectedSerial, entry.path);
    setBusyMessage('');
    if (!res.ok) {
      pushToast('error', `打开失败：${res.error}`);
    }
  };

  const handleQuickPreview = async (entry: FileEntry) => {
    if (!selectedSerial) return;
    const reqId = ++previewReqIdRef.current;
    setPreviewTarget(entry);
    setPreviewData(null);
    setPreviewVideoError(false);
    setPreviewLoading(true);
    const res = await window.adbApi.quickPreview(selectedSerial, entry.path, {
      size: entry.size,
      modified: entry.modified,
    });
    if (previewReqIdRef.current !== reqId) return;
    setPreviewLoading(false);
    if (!res.ok || !res.data) {
      pushToast('error', `预览失败：${res.error}`);
      setPreviewTarget(null);
      return;
    }
    if (res.data.kind === 'video' && res.data.posterUrl) {
      setCachedThumbnail(selectedSerial, entry, res.data.posterUrl);
    }
    setPreviewData(res.data);
  };

  const handleEntryDoubleClick = (entry: FileEntry) => {
    if (entry.isDir || entry.isSymlink) {
      navigateTo(entry.path);
    } else if (entry.isArchive) {
      openExtractModal(entry);
    } else if (isMediaEntry(entry)) {
      handleQuickPreview(entry);
    } else {
      handleOpenOnMac(entry);
    }
  };

  // Internal drag & drop move between folders inside app
  const clearInternalDrag = () => {
    internalDragPathsRef.current = null;
    setInternalDragPaths(null);
    setDropTargetDir(null);
  };

  const handleInternalMoveDrop = async (targetDir: string) => {
    const paths = internalDragPathsRef.current;
    clearInternalDrag();
    if (!selectedSerial || !paths || !isValidMoveTarget(paths, targetDir)) return;
    setBusyMessage(`正在移动 ${paths.length} 项到 ${targetDir}...`);
    const res = await window.adbApi.moveEntries(selectedSerial, paths, targetDir);
    setBusyMessage('');
    if (!res.ok) {
      pushToast('error', `移动失败：${res.error}`);
      return;
    }
    pushToast('success', `已移动 ${paths.length} 项 → ${targetDir}`);
    loadDir(selectedSerial, currentPath, showHidden);
  };

  const isExternalFileDrag = (e: React.DragEvent) =>
    !internalDragPathsRef.current &&
    !draggingOutRef.current &&
    !e.dataTransfer.types.includes(INTERNAL_DRAG_MIME) &&
    e.dataTransfer.types.includes('Files');

  // Drag & drop from Mac Finder into file list
  const handleDragEnter = (e: React.DragEvent) => {
    if (!isExternalFileDrag(e)) return;
    e.preventDefault();
    dragCounter.current += 1;
    setIsDragOver(true);
  };

  const handleDragOver = (e: React.DragEvent) => {
    if (!isExternalFileDrag(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  };

  const handleDragLeave = (e: React.DragEvent) => {
    if (!isExternalFileDrag(e)) return;
    e.preventDefault();
    dragCounter.current = Math.max(0, dragCounter.current - 1);
    if (dragCounter.current === 0) setIsDragOver(false);
  };

  const handleDrop = async (e: React.DragEvent) => {
    if (!isExternalFileDrag(e)) {
      clearInternalDrag();
      return;
    }
    e.preventDefault();
    dragCounter.current = 0;
    setIsDragOver(false);
    if (!selectedSerial) {
      pushToast('error', '请先连接安卓设备');
      return;
    }
    const files = Array.from(e.dataTransfer.files || []);
    const localPaths = files
      .map((f) => window.adbApi.getPathForFile(f))
      .filter((p): p is string => Boolean(p));
    if (localPaths.length === 0) return;

    setBusyMessage(`正在上传 ${localPaths.length} 个项目到 ${currentPath}...`);
    const res = await window.adbApi.pushFiles(selectedSerial, localPaths, currentPath);
    setBusyMessage('');
    if (!res.ok) {
      pushToast('error', `拖拽上传失败：${res.error}`);
      return;
    }
    pushToast('success', `已上传 ${localPaths.length} 个项目`);
    loadDir(selectedSerial, currentPath, showHidden);
  };

  // Wireless ADB handlers
  const handleSwitchToWireless = async (dev: AdbDevice, e: React.MouseEvent) => {
    e.stopPropagation();
    setBusyMessage(`正在为 ${dev.displayName} 开启无线 ADB...`);
    const res = await window.adbApi.enableWirelessFromUsb(dev.serial, 5555);
    setBusyMessage('');
    if (!res.ok) {
      pushToast('error', `切换无线失败：${res.error}`);
      return;
    }
    pushToast('success', `无线 ADB 已连接：${res.data?.address}（现在可拔掉数据线）`);
    refreshDevices();
  };

  const handleDisconnectWireless = async (dev: AdbDevice, e: React.MouseEvent) => {
    e.stopPropagation();
    const res = await window.adbApi.disconnectWireless(dev.serial);
    if (!res.ok) {
      pushToast('error', `断开失败：${res.error}`);
      return;
    }
    pushToast('info', `已断开 ${dev.serial}`);
    refreshDevices();
  };

  const handleConnectWirelessSubmit = async () => {
    if (!wirelessAddr.trim()) return;
    setBusyMessage(`正在连接 ${wirelessAddr.trim()}...`);
    const res = await window.adbApi.connectWireless(wirelessAddr.trim());
    setBusyMessage('');
    if (!res.ok) {
      pushToast('error', `连接失败：${res.error}`);
      return;
    }
    pushToast('success', res.data?.output || '无线连接成功');
    setWirelessOpen(false);
    setWirelessAddr('');
    refreshDevices();
  };

  const handlePairWirelessSubmit = async () => {
    if (!pairAddr.trim() || !pairCode.trim()) return;
    setBusyMessage(`正在配对 ${pairAddr.trim()}...`);
    const res = await window.adbApi.pairWireless(pairAddr.trim(), pairCode.trim());
    setBusyMessage('');
    if (!res.ok) {
      pushToast('error', `配对失败：${res.error}`);
      return;
    }
    pushToast('success', `${res.data?.output || '配对成功'}，请切到「直接连接」输入调试端口`);
    setWirelessTab('connect');
    const ipOnly = pairAddr.trim().split(':')[0];
    if (ipOnly) setWirelessAddr(`${ipOnly}:`);
    setPairCode('');
  };

  const breadcrumbs = useMemo(() => {
    const parts = currentPath.split('/').filter(Boolean);
    const items: { label: string; path: string }[] = [{ label: '/', path: '/' }];
    let acc = '';
    for (const part of parts) {
      acc += '/' + part;
      items.push({ label: part, path: acc });
    }
    return items;
  }, [currentPath]);

  const renderFileIcon = (entry: FileEntry) => {
    if (entry.isDir) return <Folder size={16} color="#60a5fa" fill="rgba(96,165,250,0.22)" />;
    if (entry.isArchive) return <Archive size={16} color="#c084fc" />;
    if (isImageEntry(entry) || isVideoEntry(entry)) {
      return selectedSerial ? (
        <ListMediaThumb serial={selectedSerial} entry={entry} />
      ) : isVideoEntry(entry) ? (
        <Film size={16} color="#f472b6" />
      ) : (
        <FileImage size={16} color="#34d399" />
      );
    }
    if (['json', 'xml', 'js', 'ts', 'py', 'sh', 'java', 'kt', 'html', 'css', 'yaml', 'yml'].includes(entry.ext)) {
      return <FileCode size={16} color="#fbbf24" />;
    }
    if (['txt', 'md', 'log', 'csv', 'pdf'].includes(entry.ext)) {
      return <FileText size={16} color="#93c5fd" />;
    }
    return <File size={16} color="#9aa0a6" />;
  };

  return (
    <div className="app-shell">
      {/* Sidebar */}
      <aside className="sidebar">
        <div className="sidebar-drag-bar">ADB Finder</div>

        <div className="sidebar-scroll">
        <div className="sidebar-section">
          <div className="sidebar-section-header">
            <span>设备 ({devices.length})</span>
            <div style={{ display: 'flex', gap: 2 }}>
              <button
                className="icon-btn"
                title="无线 ADB 连接 / 配对"
                onClick={() => setWirelessOpen(true)}
              >
                <Wifi size={13} />
              </button>
              <button
                className={`icon-btn ${refreshingDevices ? 'active' : ''}`}
                title="刷新设备"
                onClick={() => refreshDevices(true)}
              >
                <RefreshCw size={13} className={refreshingDevices ? 'spin' : ''} />
              </button>
            </div>
          </div>

          {devices.length === 0 ? (
            <div
              style={{
                padding: '10px 8px',
                color: 'var(--text-muted)',
                fontSize: 12,
                lineHeight: 1.5,
              }}
            >
              未检测到设备。请连接 USB 并开启「USB 调试」，或点击右上角图标进行无线连接。
            </div>
          ) : (
            devices.map((dev) => {
              const isSelected = dev.serial === selectedSerial;
              return (
                <div
                  key={dev.serial}
                  className={`device-card ${isSelected ? 'selected' : ''}`}
                  onClick={() => setSelectedSerial(dev.serial)}
                >
                  <div className="device-card-top">
                    <Smartphone size={15} color={isSelected ? '#93c5fd' : '#9aa0a6'} />
                    <span className="device-name" title={`${dev.displayName} (${dev.serial})`}>
                      {dev.displayName}
                    </span>
                    {dev.state !== 'device' ? (
                      <span className="badge warn">{dev.state}</span>
                    ) : dev.isWireless ? (
                      <span className="badge wifi">Wi-Fi</span>
                    ) : (
                      <span className="badge usb">USB</span>
                    )}
                  </div>

                  {dev.state === 'device' && (
                    <>
                      <div className="device-meta">
                        <span>{dev.androidVersion ? `Android ${dev.androidVersion}` : dev.serial}</span>
                        {dev.storage && (
                          <span>
                            剩 {formatBytes(dev.storage.availBytes)}
                          </span>
                        )}
                      </div>
                      {dev.storage && (
                        <div className="storage-bar" title={`已用 ${dev.storage.percent}%`}>
                          <div
                            className="storage-bar-fill"
                            style={{ width: `${Math.min(100, dev.storage.percent)}%` }}
                          />
                        </div>
                      )}
                      <div className="device-actions">
                        {!dev.isWireless && dev.wifiIp && (
                          <button
                            className="mini-btn"
                            title={`一键开启无线 ADB (${dev.wifiIp}:5555)`}
                            onClick={(e) => handleSwitchToWireless(dev, e)}
                          >
                            <Wifi size={11} /> 切无线
                          </button>
                        )}
                        {dev.isWireless && (
                          <button
                            className="mini-btn"
                            onClick={(e) => handleDisconnectWireless(dev, e)}
                          >
                            <WifiOff size={11} /> 断开
                          </button>
                        )}
                      </div>
                    </>
                  )}
                </div>
              );
            })
          )}
        </div>

        <div className="sidebar-section">
          <div className="sidebar-section-header">
            <span>常用目录</span>
            {favoriteDirs.length > 0 && (
              <span className="sidebar-section-count">{favoriteDirs.length} 收藏</span>
            )}
          </div>
          {SHORTCUTS.map((item) => {
            const Icon = item.icon;
            const active = normalizeDirPath(currentPath) === normalizeDirPath(item.path);
            const isDropTarget = dropTargetDir === item.path;
            return (
              <div
                key={item.path}
                className={`shortcut-item ${active ? 'active' : ''} ${isDropTarget ? 'drop-target' : ''}`}
                title={item.path}
                onClick={() => navigateTo(item.path)}
                onDragOver={(e) => {
                  const paths = internalDragPathsRef.current;
                  if (!paths || !isValidMoveTarget(paths, item.path)) return;
                  e.preventDefault();
                  e.dataTransfer.dropEffect = 'move';
                  setDropTargetDir(item.path);
                }}
                onDragLeave={(e) => {
                  if (!e.currentTarget.contains(e.relatedTarget as Node)) {
                    setDropTargetDir((prev) => (prev === item.path ? null : prev));
                  }
                }}
                onDrop={(e) => {
                  const paths = internalDragPathsRef.current;
                  if (!paths || !isValidMoveTarget(paths, item.path)) return;
                  e.preventDefault();
                  e.stopPropagation();
                  handleInternalMoveDrop(item.path);
                }}
              >
                <Icon size={15} />
                <span className="shortcut-label">{item.label}</span>
              </div>
            );
          })}

          {favoriteDirs.length > 0 && <div className="sidebar-divider" />}

          {favoriteDirs.map((fav) => {
            const active = normalizeDirPath(currentPath) === fav.path;
            const isDropTarget = dropTargetDir === fav.path;
            return (
              <div
                key={fav.path}
                className={`shortcut-item favorite ${active ? 'active' : ''} ${isDropTarget ? 'drop-target' : ''}`}
                title={fav.path}
                onClick={() => navigateTo(fav.path)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setCtxMenu({ kind: 'favorite', x: e.clientX, y: e.clientY, favorite: fav });
                }}
                onDragOver={(e) => {
                  const paths = internalDragPathsRef.current;
                  if (!paths || !isValidMoveTarget(paths, fav.path)) return;
                  e.preventDefault();
                  e.dataTransfer.dropEffect = 'move';
                  setDropTargetDir(fav.path);
                }}
                onDragLeave={(e) => {
                  if (!e.currentTarget.contains(e.relatedTarget as Node)) {
                    setDropTargetDir((prev) => (prev === fav.path ? null : prev));
                  }
                }}
                onDrop={(e) => {
                  const paths = internalDragPathsRef.current;
                  if (!paths || !isValidMoveTarget(paths, fav.path)) return;
                  e.preventDefault();
                  e.stopPropagation();
                  handleInternalMoveDrop(fav.path);
                }}
              >
                <Star size={14} color="#fbbf24" fill="rgba(251, 191, 36, 0.28)" style={{ flexShrink: 0 }} />
                <span className="shortcut-label">{fav.label}</span>
                <button
                  className="shortcut-remove-btn"
                  title="从常用目录移除"
                  onClick={(e) => {
                    e.stopPropagation();
                    removeFavoriteDir(fav.path);
                  }}
                >
                  <X size={12} />
                </button>
              </div>
            );
          })}
        </div>
        </div>

        <div className="sidebar-footer">
          <button
            className="btn"
            style={{ width: '100%', justifyContent: 'center' }}
            onClick={() => setWirelessOpen(true)}
          >
            <Wifi size={14} /> 无线 ADB 连接
          </button>
        </div>
      </aside>

      {/* Main Content */}
      <main className="main-pane">
        {/* Top Toolbar */}
        <header className="toolbar">
          <div className="nav-group">
            <button className="icon-btn" disabled={!canGoBack} onClick={handleBack} title="后退">
              <ArrowLeft size={15} />
            </button>
            <button className="icon-btn" disabled={!canGoForward} onClick={handleForward} title="前进">
              <ArrowRight size={15} />
            </button>
            <button
              className="icon-btn"
              disabled={currentPath === '/'}
              onClick={handleGoUp}
              title="上一级目录"
            >
              <ArrowUp size={15} />
            </button>
            <button
              className="icon-btn"
              disabled={!selectedSerial}
              onClick={() => selectedSerial && loadDir(selectedSerial, currentPath, showHidden)}
              title="刷新 (⌘R)"
            >
              <RefreshCw size={14} className={loading ? 'spin' : ''} />
            </button>
          </div>

          {/* Path Bar */}
          <div
            className="path-bar"
            title="点击空白处或按 ⌘L 直接输入路径回车跳转"
            onClick={() => {
              if (!editingPath) {
                setEditingPath(true);
                setPathDraft(currentPath);
                setTimeout(() => {
                  pathInputRef.current?.focus();
                  pathInputRef.current?.select();
                }, 10);
              }
            }}
          >
            {editingPath ? (
              <input
                ref={pathInputRef}
                className="path-input"
                value={pathDraft}
                onChange={(e) => setPathDraft(e.target.value)}
                onBlur={() => setEditingPath(false)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    navigateTo(pathDraft);
                  } else if (e.key === 'Escape') {
                    setEditingPath(false);
                  }
                }}
                placeholder="/sdcard/Download/..."
              />
            ) : (
              <div className="breadcrumbs">
                {breadcrumbs.map((b, i) => {
                  const isDropTarget = dropTargetDir === b.path;
                  return (
                    <React.Fragment key={b.path}>
                      {i > 1 && <span className="crumb-sep">/</span>}
                      <button
                        className={`crumb ${i === breadcrumbs.length - 1 ? 'current' : ''} ${isDropTarget ? 'drop-target' : ''}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          navigateTo(b.path);
                        }}
                        onDragOver={(e) => {
                          const paths = internalDragPathsRef.current;
                          if (!paths || !isValidMoveTarget(paths, b.path)) return;
                          e.preventDefault();
                          e.stopPropagation();
                          e.dataTransfer.dropEffect = 'move';
                          setDropTargetDir(b.path);
                        }}
                        onDragLeave={(e) => {
                          if (!e.currentTarget.contains(e.relatedTarget as Node)) {
                            setDropTargetDir((prev) => (prev === b.path ? null : prev));
                          }
                        }}
                        onDrop={(e) => {
                          const paths = internalDragPathsRef.current;
                          if (!paths || !isValidMoveTarget(paths, b.path)) return;
                          e.preventDefault();
                          e.stopPropagation();
                          handleInternalMoveDrop(b.path);
                        }}
                      >
                        {b.label}
                      </button>
                    </React.Fragment>
                  );
                })}
              </div>
            )}
            {!editingPath && selectedSerial && currentDevice?.state === 'device' && !isBuiltinShortcut(currentPath) && (() => {
              const favorited = isFavoriteDir(currentPath);
              return (
                <button
                  className={`path-star-btn ${favorited ? 'favorited' : ''}`}
                  title={favorited ? '取消收藏当前目录' : '收藏当前目录到左侧常用目录'}
                  onClick={(e) => {
                    e.stopPropagation();
                    toggleFavoriteDir(currentPath);
                  }}
                >
                  <Star
                    size={13}
                    fill={favorited ? '#fbbf24' : 'none'}
                  />
                </button>
              );
            })()}
          </div>

          {/* Search */}
          <div className="search-box">
            <Search size={13} />
            <input
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="筛选当前目录..."
            />
            {searchQuery && (
              <X
                size={13}
                style={{ cursor: 'pointer' }}
                onClick={() => setSearchQuery('')}
              />
            )}
          </div>
        </header>

        {/* Action Bar */}
        <div className="action-bar">
          <button
            className="icon-btn primary"
            disabled={!selectedSerial}
            onClick={handleUploadDialog}
          >
            <Upload size={13} /> 上传文件
          </button>
          <button
            className="icon-btn"
            disabled={!selectedSerial}
            onClick={() => {
              setMkdirName('');
              setMkdirOpen(true);
            }}
          >
            <FolderPlus size={14} /> 新建文件夹
          </button>
          <button
            className={`icon-btn ${multiSelectMode ? 'active' : ''}`}
            disabled={!selectedSerial}
            onClick={toggleMultiSelectMode}
            title={multiSelectMode ? '退出多选模式 (Esc)' : '开启多选模式（也可直接 ⌘+左键触发）'}
          >
            <CheckSquare size={14} /> {multiSelectMode ? '完成选择' : '选择'}
          </button>

          {selectedPaths.size > 0 && (
            <>
              <div className="action-sep" />
              <button
                className="icon-btn"
                title="复制选中项 (⌘C)"
                onClick={() => handleCopyToClipboard(Array.from(selectedPaths))}
              >
                <Copy size={13} /> 复制 ({selectedPaths.size})
              </button>
              <button
                className="icon-btn"
                title="剪切/移动选中项 (⌘X)"
                onClick={() => handleCutToClipboard(Array.from(selectedPaths))}
              >
                <Scissors size={13} /> 剪切
              </button>
              <button
                className="icon-btn"
                title="直接输入目标路径移动选中项"
                onClick={() => openTransferModal('move', Array.from(selectedPaths))}
              >
                <FolderInput size={14} /> 移动到...
              </button>
              <button
                className="icon-btn"
                title="下载选中项到 Mac"
                onClick={() => handleDownload(Array.from(selectedPaths))}
              >
                <Download size={14} /> 下载
              </button>
              <button
                className="icon-btn danger"
                title="删除选中项 (⌘⌫)"
                onClick={() => handleDelete(Array.from(selectedPaths))}
              >
                <Trash2 size={14} /> 删除
              </button>
            </>
          )}

          {clipboard && clipboard.paths.length > 0 && (
            <>
              <div className="action-sep" />
              <div className="clipboard-pill">
                <button
                  className="icon-btn"
                  style={{ padding: '2px 6px', color: '#dbeafe' }}
                  title="粘贴到当前目录 (⌘V)"
                  onClick={() => handlePaste()}
                >
                  <ClipboardPaste size={13} />
                  {clipboard.mode === 'move'
                    ? `移动 ${clipboard.paths.length} 项到此`
                    : `粘贴 ${clipboard.paths.length} 项到此`}
                </button>
                <button
                  className="icon-btn"
                  style={{ padding: '2px' }}
                  title="清空剪贴板"
                  onClick={() => setClipboard(null)}
                >
                  <X size={12} />
                </button>
              </div>
            </>
          )}

          <div className="action-bar-right">
            <div className="view-toggle" role="group" aria-label="切换视图">
              <button
                className={`view-toggle-btn ${viewMode === 'list' ? 'active' : ''}`}
                onClick={() => setViewMode('list')}
                title="列表视图"
              >
                <LayoutList size={14} />
              </button>
              <button
                className={`view-toggle-btn ${viewMode === 'card' ? 'active' : ''}`}
                onClick={() => setViewMode('card')}
                title="卡片视图"
              >
                <LayoutGrid size={14} />
              </button>
            </div>
            <button
              className={`icon-btn ${showHidden ? 'active' : ''}`}
              onClick={() => setShowHidden((v) => !v)}
              title="显示/隐藏以 . 开头的隐藏文件"
            >
              {showHidden ? <Eye size={14} /> : <EyeOff size={14} />}
              隐藏文件
            </button>
          </div>
        </div>

        {/* File List + Drop Zone */}
        <div
          ref={fileListWrapRef}
          className="file-list-wrap"
          onMouseDown={handleMarqueeMouseDown}
          onClick={(e) => {
            if (suppressNextBlankClickRef.current) return;
            if (e.target === e.currentTarget) {
              setSelectedPaths(new Set());
              setAnchorPath(null);
            }
          }}
          onScroll={() => {
            if (ctxMenu) setCtxMenu(null);
          }}
          onContextMenu={(e) => {
            if (!currentDevice || currentDevice.state !== 'device') return;
            if ((e.target as HTMLElement).closest('thead')) return;
            e.preventDefault();
            setSelectedPaths(new Set());
            setAnchorPath(null);
            setCtxMenu({ kind: 'blank', x: e.clientX, y: e.clientY });
          }}
          onDragEnter={handleDragEnter}
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
        >
          {marqueeBox && (
            <div
              className="marquee-box"
              style={{
                left: marqueeBox.left,
                top: marqueeBox.top,
                width: marqueeBox.width,
                height: marqueeBox.height,
              }}
            />
          )}

          {isDragOver && (
            <div className="drop-overlay">
              <Upload size={36} color="#93c5fd" />
              <div className="drop-overlay-title">松开鼠标上传到安卓</div>
              <div className="drop-overlay-sub">目标路径：{currentPath}</div>
            </div>
          )}

          {!currentDevice ? (
            <div className="empty-state">
              <Smartphone size={40} color="#6c727f" />
              <h3>等待连接安卓设备</h3>
              <p>
                请用数据线连接安卓手机/平板并开启「USB 调试」，或点击左侧「无线 ADB 连接」输入局域网 IP 进行连接。
              </p>
            </div>
          ) : currentDevice.state !== 'device' ? (
            <div className="empty-state">
              <AlertCircle size={40} color="#f59e0b" />
              <h3>设备状态：{currentDevice.state}</h3>
              <p>请在安卓设备屏幕上点击「允许 USB 调试」，然后点刷新。</p>
            </div>
          ) : filteredEntries.length === 0 && !loading ? (
            <div className="empty-state">
              <Folder size={38} color="#6c727f" />
              <h3>{searchQuery ? '没有匹配的文件' : '此文件夹为空'}</h3>
              <p>你可以直接把 Mac 上的文件或文件夹拖到这里上传。</p>
            </div>
          ) : viewMode === 'card' ? (
            <div
              className="file-grid"
              onClick={(e) => {
                if (suppressNextBlankClickRef.current) return;
                if (e.target === e.currentTarget) {
                  setSelectedPaths(new Set());
                  setAnchorPath(null);
                }
              }}
            >
              {filteredEntries.map((entry, idx) => {
                const isSelected = selectedPaths.has(entry.path);
                const isCut =
                  clipboard?.mode === 'move' && clipboard.paths.includes(entry.path);
                const isDragging = Boolean(internalDragPaths?.includes(entry.path));
                const isDropTarget = entry.isDir && dropTargetDir === entry.path;
                return (
                  <div
                    key={entry.path}
                    data-entry-path={entry.path}
                    className={`file-card ${isSelected ? 'selected' : ''} ${isCut ? 'cut' : ''} ${isDragging ? 'dragging' : ''} ${isDropTarget ? 'drop-target' : ''}`}
                    draggable={Boolean(selectedSerial)}
                    onDragStart={(e) => {
                      if (!selectedSerial) return;
                      if (e.altKey && !entry.isDir) {
                        draggingOutRef.current = true;
                        e.preventDefault();
                        window.adbApi.startDragOut(selectedSerial, entry.path);
                        setTimeout(() => {
                          draggingOutRef.current = false;
                        }, 1500);
                        return;
                      }
                      const dragPaths = selectedPaths.has(entry.path)
                        ? Array.from(selectedPaths)
                        : [entry.path];
                      internalDragPathsRef.current = dragPaths;
                      setInternalDragPaths(dragPaths);
                      e.dataTransfer.setData(INTERNAL_DRAG_MIME, JSON.stringify(dragPaths));
                      e.dataTransfer.effectAllowed = 'move';
                    }}
                    onDragEnd={() => {
                      clearInternalDrag();
                    }}
                    onDragOver={(e) => {
                      if (!entry.isDir) return;
                      const paths = internalDragPathsRef.current;
                      if (!paths || !isValidMoveTarget(paths, entry.path)) return;
                      e.preventDefault();
                      e.stopPropagation();
                      e.dataTransfer.dropEffect = 'move';
                      setDropTargetDir(entry.path);
                    }}
                    onDragLeave={(e) => {
                      if (!entry.isDir) return;
                      if (!e.currentTarget.contains(e.relatedTarget as Node)) {
                        setDropTargetDir((prev) => (prev === entry.path ? null : prev));
                      }
                    }}
                    onDrop={(e) => {
                      if (!entry.isDir) return;
                      const paths = internalDragPathsRef.current;
                      if (!paths || !isValidMoveTarget(paths, entry.path)) return;
                      e.preventDefault();
                      e.stopPropagation();
                      handleInternalMoveDrop(entry.path);
                    }}
                    onClick={(e) => handleRowClick(e, entry, idx)}
                    onDoubleClick={() => handleEntryDoubleClick(entry)}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      if (!selectedPaths.has(entry.path)) {
                        setSelectedPaths(new Set([entry.path]));
                        setAnchorPath(entry.path);
                      }
                      setCtxMenu({ kind: 'entry', x: e.clientX, y: e.clientY, entry });
                    }}
                  >
                    {multiSelectMode && (
                      <div
                        className="card-checkbox-wrap"
                        onClick={(e) => {
                          e.stopPropagation();
                          toggleRowCheckbox(entry.path);
                        }}
                      >
                        <input
                          type="checkbox"
                          className="row-checkbox"
                          checked={isSelected}
                          onChange={() => {}}
                        />
                      </div>
                    )}

                    {!multiSelectMode && (
                      <div className="card-hover-actions">
                        {!entry.isDir && (
                          <button
                            className="card-action-btn"
                            title="快速预览 (Space)"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleQuickPreview(entry);
                            }}
                          >
                            <Eye size={13} />
                          </button>
                        )}
                        <button
                          className="card-action-btn"
                          title="下载到 Mac"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleDownload([entry.path]);
                          }}
                        >
                          <Download size={13} />
                        </button>
                      </div>
                    )}

                    <CardMediaCover serial={selectedSerial} entry={entry} />

                    <div className="card-info">
                      <div
                        className={`card-name ${!multiSelectMode ? 'clickable' : ''}`}
                        title={entry.path}
                        onClick={(e) => {
                          if (multiSelectMode || e.metaKey || e.ctrlKey || e.shiftKey) return;
                          e.stopPropagation();
                          handleEntryDoubleClick(entry);
                        }}
                      >
                        {entry.name}
                      </div>
                      <div className="card-meta">
                        <span>{entry.isDir ? '文件夹' : formatBytes(entry.size)}</span>
                        {isDropTarget ? (
                          <span className="badge usb">松开移动</span>
                        ) : (
                          <span>{entry.modified.split(' ')[0]}</span>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <table className="file-table">
              <thead>
                <tr>
                  {multiSelectMode && (
                    <th className="checkbox-cell">
                      <input
                        type="checkbox"
                        className="row-checkbox"
                        checked={allSelected}
                        onChange={toggleSelectAll}
                        title="全选 / 取消全选 (⌘A)"
                      />
                    </th>
                  )}
                  <th style={{ width: multiSelectMode ? '48%' : '50%' }} onClick={() => toggleSort('name')}>
                    名称 {sortKey === 'name' ? (sortAsc ? '↑' : '↓') : ''}
                  </th>
                  <th style={{ width: '13%' }} onClick={() => toggleSort('size')}>
                    大小 {sortKey === 'size' ? (sortAsc ? '↑' : '↓') : ''}
                  </th>
                  <th style={{ width: '19%' }} onClick={() => toggleSort('modified')}>
                    修改时间 {sortKey === 'modified' ? (sortAsc ? '↑' : '↓') : ''}
                  </th>
                  <th style={{ width: '18%', textAlign: 'right' }}>操作</th>
                </tr>
              </thead>
              <tbody>
                {filteredEntries.map((entry, idx) => {
                  const isSelected = selectedPaths.has(entry.path);
                  const isCut =
                    clipboard?.mode === 'move' && clipboard.paths.includes(entry.path);
                  const isDragging = Boolean(internalDragPaths?.includes(entry.path));
                  const isDropTarget = entry.isDir && dropTargetDir === entry.path;
                  return (
                    <tr
                      key={entry.path}
                      data-entry-path={entry.path}
                      className={`file-row ${isSelected ? 'selected' : ''} ${isCut ? 'cut' : ''} ${isDragging ? 'dragging' : ''} ${isDropTarget ? 'drop-target' : ''}`}
                      onDragOver={(e) => {
                        if (!entry.isDir) return;
                        const paths = internalDragPathsRef.current;
                        if (!paths || !isValidMoveTarget(paths, entry.path)) return;
                        e.preventDefault();
                        e.stopPropagation();
                        e.dataTransfer.dropEffect = 'move';
                        setDropTargetDir(entry.path);
                      }}
                      onDragLeave={(e) => {
                        if (!entry.isDir) return;
                        if (!e.currentTarget.contains(e.relatedTarget as Node)) {
                          setDropTargetDir((prev) => (prev === entry.path ? null : prev));
                        }
                      }}
                      onDrop={(e) => {
                        if (!entry.isDir) return;
                        const paths = internalDragPathsRef.current;
                        if (!paths || !isValidMoveTarget(paths, entry.path)) return;
                        e.preventDefault();
                        e.stopPropagation();
                        handleInternalMoveDrop(entry.path);
                      }}
                      onClick={(e) => handleRowClick(e, entry, idx)}
                      onDoubleClick={() => handleEntryDoubleClick(entry)}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        if (!selectedPaths.has(entry.path)) {
                          setSelectedPaths(new Set([entry.path]));
                          setAnchorPath(entry.path);
                        }
                        setCtxMenu({ kind: 'entry', x: e.clientX, y: e.clientY, entry });
                      }}
                    >
                      {multiSelectMode && (
                        <td
                          className="checkbox-cell"
                          onClick={(e) => {
                            e.stopPropagation();
                            toggleRowCheckbox(entry.path);
                          }}
                        >
                          <input
                            type="checkbox"
                            className="row-checkbox"
                            checked={isSelected}
                            onChange={() => {}}
                          />
                        </td>
                      )}
                      <td>
                        <div className="file-name-cell">
                          <div
                            className="file-drag-handle"
                            draggable={Boolean(selectedSerial)}
                            onDragStart={(e) => {
                              if (!selectedSerial) return;
                              // Option + Drag on a file exports it to Mac Finder
                              if (e.altKey && !entry.isDir) {
                                draggingOutRef.current = true;
                                e.preventDefault();
                                window.adbApi.startDragOut(selectedSerial, entry.path);
                                setTimeout(() => {
                                  draggingOutRef.current = false;
                                }, 1500);
                                return;
                              }
                              const dragPaths = selectedPaths.has(entry.path)
                                ? Array.from(selectedPaths)
                                : [entry.path];
                              internalDragPathsRef.current = dragPaths;
                              setInternalDragPaths(dragPaths);
                              e.dataTransfer.setData(INTERNAL_DRAG_MIME, JSON.stringify(dragPaths));
                              e.dataTransfer.effectAllowed = 'move';
                            }}
                            onDragEnd={() => {
                              clearInternalDrag();
                            }}
                          >
                            {renderFileIcon(entry)}
                            <span
                              className={`file-name-text ${!multiSelectMode ? 'clickable' : ''}`}
                              title={multiSelectMode ? entry.path : `单击打开：${entry.path}`}
                              onClick={(e) => {
                                if (multiSelectMode || e.metaKey || e.ctrlKey || e.shiftKey) {
                                  return;
                                }
                                e.stopPropagation();
                                handleEntryDoubleClick(entry);
                              }}
                            >
                              {entry.name}
                            </span>
                          </div>
                          {entry.isArchive && <span className="badge archive">可解压</span>}
                          {isDropTarget && <span className="badge usb">松开移动到此</span>}
                        </div>
                      </td>
                      <td className="muted-cell">
                        {entry.isDir ? '--' : formatBytes(entry.size)}
                      </td>
                      <td className="muted-cell">{entry.modified}</td>
                      <td>
                        <div className="file-row-actions">
                          {entry.isArchive && (
                            <button
                              className="icon-btn"
                              title="在设备端原地解压"
                              onClick={(e) => {
                                e.stopPropagation();
                                openExtractModal(entry);
                              }}
                            >
                              <Archive size={14} color="#c084fc" />
                            </button>
                          )}
                          {!entry.isDir && (
                            <>
                              <button
                                className="icon-btn"
                                title="快速预览 (Space)"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleQuickPreview(entry);
                                }}
                              >
                                <Eye size={14} />
                              </button>
                              <button
                                className="icon-btn"
                                title="用 Mac 默认应用打开"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleOpenOnMac(entry);
                                }}
                              >
                                <ExternalLink size={14} />
                              </button>
                            </>
                          )}
                          <button
                            className="icon-btn"
                            title="下载到 Mac"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleDownload([entry.path]);
                            }}
                          >
                            <Download size={14} />
                          </button>
                          <button
                            className="icon-btn"
                            title="重命名"
                            onClick={(e) => {
                              e.stopPropagation();
                              setRenameTarget(entry);
                              setRenameName(entry.name);
                            }}
                          >
                            <Pencil size={13} />
                          </button>
                          <button
                            className="icon-btn danger"
                            title="删除"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleDelete([entry.path]);
                            }}
                          >
                            <Trash2 size={13} />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>

        {/* Status Bar */}
        <footer className="status-bar">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            {busyMessage ? (
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, color: '#93c5fd' }}>
                <Loader2 size={12} className="spin" /> {busyMessage}
              </span>
            ) : (
              <span>
                共 {filteredEntries.length} 项
                {selectedPaths.size > 0 ? ` · 已选 ${selectedPaths.size} 项` : ''}
              </span>
            )}
          </div>
          <div>
            拖拽到文件夹/面包屑/侧边栏移动 · ⌥+拖拽导出 · ⌘C/⌘X/⌘V · ⌘⌫ 删除 · 空格预览
          </div>
        </footer>
      </main>

      {/* Context Menu */}
      {ctxMenu && ctxMenu.kind === 'blank' && (() => {
        const hasClipboard = Boolean(clipboard && clipboard.paths.length > 0);
        const canSelectAll = filteredEntries.length > 0;
        const canGoUp = currentPath !== '/';
        return (
          <div
            ref={ctxMenuRef}
            className="context-menu"
            style={{ top: ctxMenuPos.top, left: ctxMenuPos.left }}
            onClick={(e) => e.stopPropagation()}
            onContextMenu={(e) => e.preventDefault()}
          >
            <button
              className="context-menu-item"
              onClick={() => {
                setMkdirName('');
                setMkdirOpen(true);
                setCtxMenu(null);
              }}
            >
              <FolderPlus size={14} /> 新建文件夹
              <span className="context-menu-shortcut">⇧⌘N</span>
            </button>
            <button
              className="context-menu-item"
              onClick={() => {
                setCtxMenu(null);
                handleUploadDialog();
              }}
            >
              <Upload size={14} /> 上传文件到此...
            </button>
            <button
              className="context-menu-item"
              disabled={!hasClipboard}
              onClick={() => {
                handlePaste();
                setCtxMenu(null);
              }}
            >
              <ClipboardPaste size={14} />
              {hasClipboard
                ? clipboard!.mode === 'move'
                  ? `移动 ${clipboard!.paths.length} 项到此`
                  : `粘贴 ${clipboard!.paths.length} 项到此`
                : '粘贴'}
              <span className="context-menu-shortcut">⌘V</span>
            </button>
            {hasClipboard && clipboard!.mode === 'copy' && (
              <button
                className="context-menu-item"
                onClick={() => {
                  handlePaste('move');
                  setCtxMenu(null);
                }}
              >
                <FolderInput size={14} /> 移动 {clipboard!.paths.length} 项到此
                <span className="context-menu-shortcut">⌥⌘V</span>
              </button>
            )}

            <div className="context-menu-sep" />

            <button
              className="context-menu-item"
              onClick={() => {
                if (selectedSerial) loadDir(selectedSerial, currentPath, showHidden);
                setCtxMenu(null);
              }}
            >
              <RefreshCw size={14} /> 刷新
              <span className="context-menu-shortcut">⌘R</span>
            </button>
            <button
              className="context-menu-item"
              disabled={!canSelectAll}
              onClick={() => {
                setSelectedPaths(new Set(filteredEntries.map((item) => item.path)));
                setCtxMenu(null);
              }}
            >
              <CheckSquare size={14} /> 全选
              <span className="context-menu-shortcut">⌘A</span>
            </button>

            <div className="context-menu-submenu-wrap">
              <button className="context-menu-item" type="button">
                {viewMode === 'card' ? <LayoutGrid size={14} /> : <LayoutList size={14} />} 查看方式
                <span className="context-menu-shortcut">
                  <ChevronRight size={13} />
                </span>
              </button>
              <div className={`context-menu-submenu ${ctxMenuPos.flipSubmenu ? 'flip-left' : ''}`}>
                <button
                  className="context-menu-item"
                  onClick={() => {
                    setViewMode('list');
                    setCtxMenu(null);
                  }}
                >
                  <span className="context-menu-check">{viewMode === 'list' && <Check size={13} />}</span>
                  列表视图
                </button>
                <button
                  className="context-menu-item"
                  onClick={() => {
                    setViewMode('card');
                    setCtxMenu(null);
                  }}
                >
                  <span className="context-menu-check">{viewMode === 'card' && <Check size={13} />}</span>
                  卡片视图
                </button>
              </div>
            </div>

            <div className="context-menu-submenu-wrap">
              <button className="context-menu-item" type="button">
                <ArrowUpDown size={14} /> 排序方式
                <span className="context-menu-shortcut">
                  <ChevronRight size={13} />
                </span>
              </button>
              <div className={`context-menu-submenu ${ctxMenuPos.flipSubmenu ? 'flip-left' : ''}`}>
                <button
                  className="context-menu-item"
                  onClick={() => {
                    setSortKey('name');
                    setCtxMenu(null);
                  }}
                >
                  <span className="context-menu-check">{sortKey === 'name' && <Check size={13} />}</span>
                  名称
                </button>
                <button
                  className="context-menu-item"
                  onClick={() => {
                    setSortKey('size');
                    setCtxMenu(null);
                  }}
                >
                  <span className="context-menu-check">{sortKey === 'size' && <Check size={13} />}</span>
                  大小
                </button>
                <button
                  className="context-menu-item"
                  onClick={() => {
                    setSortKey('modified');
                    setCtxMenu(null);
                  }}
                >
                  <span className="context-menu-check">{sortKey === 'modified' && <Check size={13} />}</span>
                  修改时间
                </button>
                <div className="context-menu-sep" />
                <button
                  className="context-menu-item"
                  onClick={() => {
                    setSortAsc(true);
                    setCtxMenu(null);
                  }}
                >
                  <span className="context-menu-check">{sortAsc && <Check size={13} />}</span>
                  升序
                </button>
                <button
                  className="context-menu-item"
                  onClick={() => {
                    setSortAsc(false);
                    setCtxMenu(null);
                  }}
                >
                  <span className="context-menu-check">{!sortAsc && <Check size={13} />}</span>
                  降序
                </button>
              </div>
            </div>

            <button
              className="context-menu-item"
              onClick={() => {
                setShowHidden((v) => !v);
                setCtxMenu(null);
              }}
            >
              {showHidden ? <Eye size={14} /> : <EyeOff size={14} />}
              {showHidden ? '隐藏隐藏文件' : '显示隐藏文件'}
              <span className="context-menu-shortcut">⇧⌘.</span>
            </button>

            <div className="context-menu-sep" />

            {isBuiltinShortcut(currentPath) ? (
              <button className="context-menu-item" disabled>
                <Star size={14} /> 当前目录已在常用目录
              </button>
            ) : isFavoriteDir(currentPath) ? (
              <button
                className="context-menu-item"
                onClick={() => {
                  removeFavoriteDir(currentPath);
                  setCtxMenu(null);
                }}
              >
                <StarOff size={14} /> 取消收藏当前目录
              </button>
            ) : (
              <button
                className="context-menu-item"
                onClick={() => {
                  addFavoriteDir(currentPath);
                  setCtxMenu(null);
                }}
              >
                <Star size={14} color="#fbbf24" /> 收藏当前目录到常用
              </button>
            )}
            <button
              className="context-menu-item"
              disabled={!canGoUp}
              onClick={() => {
                handleGoUp();
                setCtxMenu(null);
              }}
            >
              <ArrowUp size={14} /> 返回上一级目录
            </button>
            <button
              className="context-menu-item"
              onClick={() => {
                navigator.clipboard?.writeText(currentPath);
                pushToast('info', `已复制路径：${currentPath}`);
                setCtxMenu(null);
              }}
            >
              <Copy size={14} /> 复制当前路径
            </button>
          </div>
        );
      })()}

      {ctxMenu && ctxMenu.kind === 'entry' && (() => {
        const activePaths = selectedPaths.has(ctxMenu.entry.path)
          ? Array.from(selectedPaths)
          : [ctxMenu.entry.path];
        const isMulti = activePaths.length > 1;
        return (
          <div
            ref={ctxMenuRef}
            className="context-menu"
            style={{ top: ctxMenuPos.top, left: ctxMenuPos.left }}
            onClick={(e) => e.stopPropagation()}
            onContextMenu={(e) => e.preventDefault()}
          >
            {!isMulti && (
              <>
                {ctxMenu.entry.isDir ? (
                  <>
                    <button
                      className="context-menu-item"
                      onClick={() => {
                        navigateTo(ctxMenu.entry.path);
                        setCtxMenu(null);
                      }}
                    >
                      <Folder size={14} /> 打开文件夹
                    </button>
                    {isBuiltinShortcut(ctxMenu.entry.path) ? (
                      <button className="context-menu-item" disabled>
                        <Star size={14} /> 已在常用目录
                      </button>
                    ) : isFavoriteDir(ctxMenu.entry.path) ? (
                      <button
                        className="context-menu-item"
                        onClick={() => {
                          removeFavoriteDir(ctxMenu.entry.path);
                          setCtxMenu(null);
                        }}
                      >
                        <StarOff size={14} /> 从常用目录移除
                      </button>
                    ) : (
                      <button
                        className="context-menu-item"
                        onClick={() => {
                          addFavoriteDir(ctxMenu.entry.path, ctxMenu.entry.name);
                          setCtxMenu(null);
                        }}
                      >
                        <Star size={14} color="#fbbf24" /> 收藏到常用目录
                      </button>
                    )}
                  </>
                ) : (
                  <>
                    {ctxMenu.entry.isArchive && (
                      <button
                        className="context-menu-item"
                        onClick={() => {
                          openExtractModal(ctxMenu.entry);
                          setCtxMenu(null);
                        }}
                      >
                        <Archive size={14} /> 设备端原地解压...
                      </button>
                    )}
                    <button
                      className="context-menu-item"
                      onClick={() => {
                        handleQuickPreview(ctxMenu.entry);
                        setCtxMenu(null);
                      }}
                    >
                      <Eye size={14} /> 快速预览
                    </button>
                    <button
                      className="context-menu-item"
                      onClick={() => {
                        handleOpenOnMac(ctxMenu.entry);
                        setCtxMenu(null);
                      }}
                    >
                      <ExternalLink size={14} /> 用 Mac 默认应用打开
                    </button>
                  </>
                )}
                <div className="context-menu-sep" />
              </>
            )}

            <button
              className="context-menu-item"
              onClick={() => {
                handleCopyToClipboard(activePaths);
                setCtxMenu(null);
              }}
            >
              <Copy size={14} /> 复制{isMulti ? ` (${activePaths.length} 项)` : ''}
            </button>
            <button
              className="context-menu-item"
              onClick={() => {
                handleCutToClipboard(activePaths);
                setCtxMenu(null);
              }}
            >
              <Scissors size={14} /> 剪切 / 移动{isMulti ? ` (${activePaths.length} 项)` : ''}
            </button>
            <button
              className="context-menu-item"
              onClick={() => {
                openTransferModal('move', activePaths);
                setCtxMenu(null);
              }}
            >
              <FolderInput size={14} /> 移动到...
            </button>
            <button
              className="context-menu-item"
              onClick={() => {
                openTransferModal('copy', activePaths);
                setCtxMenu(null);
              }}
            >
              <Copy size={14} /> 复制到...
            </button>
            {clipboard && clipboard.paths.length > 0 && (
              <button
                className="context-menu-item"
                onClick={() => {
                  const targetDir = ctxMenu.entry.isDir ? ctxMenu.entry.path : currentPath;
                  handlePaste(undefined, targetDir);
                  setCtxMenu(null);
                }}
              >
                <ClipboardPaste size={14} /> 粘贴到{ctxMenu.entry.isDir ? `「${ctxMenu.entry.name}」` : '当前目录'}
              </button>
            )}
            <div className="context-menu-sep" />
            <button
              className="context-menu-item"
              onClick={() => {
                handleDownload(activePaths);
                setCtxMenu(null);
              }}
            >
              <Download size={14} /> 下载到 Mac{isMulti ? ` (${activePaths.length} 项)` : '...'}
            </button>
            {!isMulti && (
              <>
                <button
                  className="context-menu-item"
                  onClick={() => {
                    navigator.clipboard?.writeText(ctxMenu.entry.path);
                    pushToast('info', `已复制路径：${ctxMenu.entry.path}`);
                    setCtxMenu(null);
                  }}
                >
                  <Copy size={14} /> 复制完整路径
                </button>
                <button
                  className="context-menu-item"
                  onClick={() => {
                    setRenameTarget(ctxMenu.entry);
                    setRenameName(ctxMenu.entry.name);
                    setCtxMenu(null);
                  }}
                >
                  <Pencil size={14} /> 重命名
                </button>
              </>
            )}
            <div className="context-menu-sep" />
            <button
              className="context-menu-item danger"
              onClick={() => {
                handleDelete(activePaths);
                setCtxMenu(null);
              }}
            >
              <Trash2 size={14} /> 删除{isMulti ? ` (${activePaths.length} 项)` : ''}
            </button>
          </div>
        );
      })()}

      {ctxMenu && ctxMenu.kind === 'favorite' && (
        <div
          ref={ctxMenuRef}
          className="context-menu"
          style={{ top: ctxMenuPos.top, left: ctxMenuPos.left }}
          onClick={(e) => e.stopPropagation()}
          onContextMenu={(e) => e.preventDefault()}
        >
          <button
            className="context-menu-item"
            onClick={() => {
              navigateTo(ctxMenu.favorite.path);
              setCtxMenu(null);
            }}
          >
            <Folder size={14} /> 打开目录
          </button>
          <button
            className="context-menu-item"
            onClick={() => {
              setRenameFavTarget(ctxMenu.favorite);
              setRenameFavLabel(ctxMenu.favorite.label);
              setCtxMenu(null);
            }}
          >
            <Pencil size={14} /> 重命名标签...
          </button>
          <button
            className="context-menu-item"
            onClick={() => {
              navigator.clipboard?.writeText(ctxMenu.favorite.path);
              pushToast('info', `已复制路径：${ctxMenu.favorite.path}`);
              setCtxMenu(null);
            }}
          >
            <Copy size={14} /> 复制路径
          </button>
          <div className="context-menu-sep" />
          <button
            className="context-menu-item danger"
            onClick={() => {
              removeFavoriteDir(ctxMenu.favorite.path);
              setCtxMenu(null);
            }}
          >
            <StarOff size={14} /> 从常用目录移除
          </button>
        </div>
      )}

      {/* Transfer (Move / Copy To) Modal - Interactive Folder Picker */}
      {transferModal && (
        <div className="modal-backdrop" onClick={() => setTransferModal(null)}>
          <div className="modal picker-modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <span className="modal-title">
                {transferModal.mode === 'move' ? '移动' : '复制'} {transferModal.paths.length} 个项目到...
              </span>
              <button className="icon-btn" onClick={() => setTransferModal(null)}>
                <X size={15} />
              </button>
            </div>
            <div className="modal-body" style={{ gap: 10 }}>
              {/* Quick shortcuts */}
              <div className="picker-shortcuts">
                {SHORTCUTS.map((item) => {
                  const Icon = item.icon;
                  const active = pickerPath === item.path && !pickerSelectedDir;
                  return (
                    <button
                      key={item.path}
                      className={`picker-chip ${active ? 'active' : ''}`}
                      onClick={() => loadPickerDir(item.path)}
                    >
                      <Icon size={12} />
                      <span>{item.label.replace(/\s*\(.*\)/, '')}</span>
                    </button>
                  );
                })}
                {favoriteDirs.map((fav) => {
                  const active = normalizeDirPath(pickerPath) === fav.path && !pickerSelectedDir;
                  return (
                    <button
                      key={fav.path}
                      className={`picker-chip ${active ? 'active' : ''}`}
                      title={fav.path}
                      onClick={() => loadPickerDir(fav.path)}
                    >
                      <Star size={12} color="#fbbf24" fill="rgba(251, 191, 36, 0.28)" />
                      <span>{fav.label}</span>
                    </button>
                  );
                })}
              </div>

              {/* Breadcrumbs + Up + Mkdir */}
              <div className="picker-nav">
                <button
                  className="icon-btn"
                  disabled={pickerPath === '/' || pickerLoading}
                  title="返回上一级"
                  onClick={() => loadPickerDir(getParentDir(pickerPath))}
                >
                  <ArrowUp size={14} />
                </button>
                <div className="picker-breadcrumbs">
                  {pickerBreadcrumbs.map((b, i) => (
                    <React.Fragment key={b.path}>
                      {i > 1 && <span className="crumb-sep">/</span>}
                      <button
                        className={`crumb ${i === pickerBreadcrumbs.length - 1 ? 'current' : ''}`}
                        onClick={() => loadPickerDir(b.path)}
                      >
                        {b.label}
                      </button>
                    </React.Fragment>
                  ))}
                </div>
                <button
                  className="icon-btn"
                  title="在当前浏览目录新建文件夹"
                  onClick={() => {
                    setPickerMkdirOpen((v) => !v);
                    setPickerMkdirName('');
                  }}
                >
                  <FolderPlus size={14} />
                </button>
              </div>

              {/* Inline Mkdir inside picker */}
              {pickerMkdirOpen && (
                <div className="picker-mkdir-row">
                  <input
                    autoFocus
                    className="text-input"
                    style={{ height: 30, fontSize: 12.5 }}
                    value={pickerMkdirName}
                    onChange={(e) => setPickerMkdirName(e.target.value)}
                    placeholder="输入新建文件夹名称，回车创建并进入"
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') handlePickerMkdir();
                      else if (e.key === 'Escape') setPickerMkdirOpen(false);
                    }}
                  />
                  <button
                    className="btn primary"
                    style={{ padding: '4px 10px', height: 30 }}
                    disabled={!pickerMkdirName.trim()}
                    onClick={handlePickerMkdir}
                  >
                    创建
                  </button>
                </div>
              )}

              {/* Filter box when there are folders */}
              {pickerDirs.length > 6 && (
                <div className="picker-filter">
                  <Search size={12} />
                  <input
                    value={pickerFilter}
                    onChange={(e) => setPickerFilter(e.target.value)}
                    placeholder="筛选当前目录下的文件夹..."
                  />
                  {pickerFilter && (
                    <X
                      size={12}
                      style={{ cursor: 'pointer' }}
                      onClick={() => setPickerFilter('')}
                    />
                  )}
                </div>
              )}

              {/* Folder list */}
              <div className="picker-list">
                {pickerLoading ? (
                  <div className="picker-empty">
                    <Loader2 size={18} className="spin" />
                    <span>正在加载文件夹...</span>
                  </div>
                ) : filteredPickerDirs.length === 0 ? (
                  <div className="picker-empty">
                    <Folder size={22} color="#6c727f" />
                    <span>
                      {pickerFilter
                        ? '没有匹配的文件夹'
                        : '此目录下没有子文件夹，可直接点击确认放入当前目录'}
                    </span>
                  </div>
                ) : (
                  filteredPickerDirs.map((dir) => {
                    const disabled = isTargetInsideSources(transferModal.paths, dir.path);
                    const selected = pickerSelectedDir === dir.path;
                    return (
                      <div
                        key={dir.path}
                        className={`picker-row ${selected ? 'selected' : ''} ${disabled ? 'disabled' : ''}`}
                        onClick={() => {
                          if (disabled) return;
                          setPickerSelectedDir((prev) => (prev === dir.path ? null : dir.path));
                        }}
                        onDoubleClick={() => {
                          if (disabled) return;
                          loadPickerDir(dir.path);
                        }}
                      >
                        <Folder size={15} color={disabled ? '#6c727f' : '#60a5fa'} fill={disabled ? 'none' : 'rgba(96,165,250,0.22)'} />
                        <span className="picker-row-name" title={dir.path}>
                          {dir.name}
                        </span>
                        {disabled ? (
                          <span className="picker-row-hint">不可移入自身</span>
                        ) : (
                          <button
                            className="icon-btn picker-enter-btn"
                            title="进入文件夹"
                            onClick={(e) => {
                              e.stopPropagation();
                              loadPickerDir(dir.path);
                            }}
                          >
                            <ChevronRight size={14} />
                          </button>
                        )}
                      </div>
                    );
                  })
                )}
              </div>

              {/* Selected destination summary */}
              <div className="picker-dest-summary">
                <div className="picker-dest-path" title={transferEffectiveDest}>
                  <span style={{ color: 'var(--text-muted)' }}>目标位置：</span>
                  <code>{transferEffectiveDest}</code>
                </div>
                <div className="picker-dest-tip">
                  {transferDestInvalidReason ? (
                    <span style={{ color: '#fbbf24' }}>{transferDestInvalidReason}</span>
                  ) : (
                    <span>单击选中文件夹，双击进入下一级</span>
                  )}
                </div>
              </div>
            </div>
            <div className="modal-footer">
              <button className="btn" onClick={() => setTransferModal(null)}>
                取消
              </button>
              <button
                className="btn primary"
                disabled={Boolean(transferDestInvalidReason) || pickerLoading}
                onClick={handleTransferConfirm}
              >
                {transferModal.mode === 'move' ? '移动到此' : '复制到此'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Mkdir Modal */}
      {mkdirOpen && (
        <div className="modal-backdrop" onClick={() => setMkdirOpen(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <span className="modal-title">新建文件夹</span>
              <button className="icon-btn" onClick={() => setMkdirOpen(false)}>
                <X size={15} />
              </button>
            </div>
            <div className="modal-body">
              <div>
                <label className="field-label">在 {currentPath} 下创建</label>
                <input
                  autoFocus
                  className="text-input"
                  value={mkdirName}
                  onChange={(e) => setMkdirName(e.target.value)}
                  placeholder="输入文件夹名称"
                  onKeyDown={(e) => e.key === 'Enter' && handleMkdir()}
                />
              </div>
            </div>
            <div className="modal-footer">
              <button className="btn" onClick={() => setMkdirOpen(false)}>
                取消
              </button>
              <button className="btn primary" onClick={handleMkdir}>
                创建
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Rename Favorite Label Modal */}
      {renameFavTarget && (
        <div className="modal-backdrop" onClick={() => setRenameFavTarget(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <span className="modal-title">重命名常用目录标签</span>
              <button className="icon-btn" onClick={() => setRenameFavTarget(null)}>
                <X size={15} />
              </button>
            </div>
            <div className="modal-body">
              <div>
                <label className="field-label">目标路径：{renameFavTarget.path}</label>
                <input
                  autoFocus
                  className="text-input"
                  value={renameFavLabel}
                  onChange={(e) => setRenameFavLabel(e.target.value)}
                  placeholder="输入显示名称"
                  onKeyDown={(e) => e.key === 'Enter' && handleRenameFavorite()}
                />
              </div>
            </div>
            <div className="modal-footer">
              <button className="btn" onClick={() => setRenameFavTarget(null)}>
                取消
              </button>
              <button
                className="btn primary"
                disabled={!renameFavLabel.trim()}
                onClick={handleRenameFavorite}
              >
                确定
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Rename Modal */}
      {renameTarget && (
        <div className="modal-backdrop" onClick={() => setRenameTarget(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <span className="modal-title">重命名</span>
              <button className="icon-btn" onClick={() => setRenameTarget(null)}>
                <X size={15} />
              </button>
            </div>
            <div className="modal-body">
              <div>
                <label className="field-label">新名称</label>
                <input
                  autoFocus
                  className="text-input"
                  value={renameName}
                  onChange={(e) => setRenameName(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && handleRename()}
                />
              </div>
            </div>
            <div className="modal-footer">
              <button className="btn" onClick={() => setRenameTarget(null)}>
                取消
              </button>
              <button className="btn primary" onClick={handleRename}>
                确定
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Extract Archive Modal */}
      {extractTarget && (
        <div className="modal-backdrop" onClick={() => setExtractTarget(null)}>
          <div className="modal wide" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <span className="modal-title">设备端原地解压：{extractTarget.name}</span>
              <button className="icon-btn" onClick={() => setExtractTarget(null)}>
                <X size={15} />
              </button>
            </div>
            <div className="modal-body">
              <div>
                <label className="field-label">解压目标目录（设备路径）</label>
                <input
                  className="text-input"
                  value={extractDest}
                  onChange={(e) => setExtractDest(e.target.value)}
                />
                <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
                  <button
                    className="btn"
                    onClick={() => setExtractDest(getParentDir(extractTarget.path))}
                  >
                    解压到当前目录
                  </button>
                  <button
                    className="btn"
                    onClick={() => {
                      const parent = getParentDir(extractTarget.path);
                      const sub = stripArchiveExt(extractTarget.name);
                      setExtractDest(parent === '/' ? `/${sub}` : `${parent}/${sub}`);
                    }}
                  >
                    解压到同名子文件夹
                  </button>
                </div>
              </div>

              <div>
                <label className="field-label">压缩包内容预览</label>
                <div className="code-box">
                  {extractInspectLoading ? '正在读取压缩包列表...' : extractInspect}
                </div>
              </div>
            </div>
            <div className="modal-footer">
              <button className="btn" onClick={() => setExtractTarget(null)}>
                取消
              </button>
              <button className="btn primary" onClick={handleExtractConfirm}>
                <Archive size={14} /> 立即解压
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Quick Preview Modal */}
      {previewTarget && (
        <div className="modal-backdrop" onClick={() => setPreviewTarget(null)}>
          <div className="modal preview-modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <div className="preview-header-left">
                <span className="modal-title preview-title" title={previewTarget.path}>
                  {previewTarget.name}
                </span>
                <span className="preview-meta">
                  {formatBytes(previewTarget.size)} · {previewTarget.modified}
                  {previewIndex >= 0 && previewableEntries.length > 1
                    ? ` · ${previewIndex + 1} / ${previewableEntries.length}`
                    : ''}
                </span>
              </div>
              <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexShrink: 0 }}>
                {previewIndex >= 0 && previewableEntries.length > 1 && (
                  <div className="preview-nav-group">
                    <button
                      className="icon-btn"
                      disabled={previewIndex <= 0}
                      title="上一个 (←)"
                      onClick={() => handleQuickPreview(previewableEntries[previewIndex - 1])}
                    >
                      <ChevronLeft size={15} />
                    </button>
                    <button
                      className="icon-btn"
                      disabled={previewIndex >= previewableEntries.length - 1}
                      title="下一个 (→)"
                      onClick={() => handleQuickPreview(previewableEntries[previewIndex + 1])}
                    >
                      <ChevronRight size={15} />
                    </button>
                  </div>
                )}
                <button
                  className="btn"
                  onClick={() => handleOpenOnMac(previewTarget)}
                >
                  <ExternalLink size={13} /> 用 Mac 默认应用打开
                </button>
                <button className="icon-btn" onClick={() => setPreviewTarget(null)}>
                  <X size={15} />
                </button>
              </div>
            </div>
            <div className="modal-body preview-body">
              {previewLoading ? (
                <div style={{ padding: 48, textAlign: 'center', color: 'var(--text-secondary)' }}>
                  <Loader2 size={24} className="spin" />
                  <div style={{ marginTop: 10 }}>
                    {isVideoEntry(previewTarget)
                      ? '正在从设备拉取视频并准备播放...'
                      : '正在从设备拉取预览...'}
                  </div>
                </div>
              ) : previewData?.kind === 'image' && (previewData.mediaUrl || previewData.dataUrl) ? (
                <img
                  className="preview-image"
                  src={previewData.mediaUrl || previewData.dataUrl}
                  alt={previewTarget.name}
                />
              ) : previewData?.kind === 'video' && previewData.mediaUrl ? (
                previewVideoError ? (
                  <div style={{ padding: 32, textAlign: 'center', color: 'var(--text-secondary)' }}>
                    <Film size={36} color="#f472b6" style={{ marginBottom: 10 }} />
                    <p>当前视频编码（.{previewTarget.ext}）暂不支持内嵌播放器直接解码。</p>
                    <button
                      className="btn primary"
                      style={{ marginTop: 14 }}
                      onClick={() => handleOpenOnMac(previewTarget)}
                    >
                      <ExternalLink size={14} /> 用 Mac 默认播放器打开
                    </button>
                  </div>
                ) : (
                  <video
                    key={previewData.mediaUrl}
                    className="preview-video"
                    src={previewData.mediaUrl}
                    poster={previewData.posterUrl}
                    controls
                    autoPlay
                    playsInline
                    onError={() => setPreviewVideoError(true)}
                  />
                )
              ) : previewData?.kind === 'text' ? (
                <>
                  <div className="code-box" style={{ maxHeight: '62vh' }}>
                    {previewData.content}
                  </div>
                  {previewData.truncated && (
                    <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                      文件较大，仅展示前 200 KB；可点击右上角「用 Mac 默认应用打开」查看完整内容。
                    </div>
                  )}
                </>
              ) : (
                <div style={{ padding: 24, textAlign: 'center', color: 'var(--text-secondary)' }}>
                  <p>二进制文件（{formatBytes(previewTarget.size)}），不支持内嵌预览。</p>
                  <button
                    className="btn primary"
                    style={{ marginTop: 12 }}
                    onClick={() => handleOpenOnMac(previewTarget)}
                  >
                    <ExternalLink size={14} /> 用 Mac 默认应用打开
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Wireless ADB Modal */}
      {wirelessOpen && (
        <div className="modal-backdrop" onClick={() => setWirelessOpen(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <span className="modal-title">无线 ADB 连接</span>
              <button className="icon-btn" onClick={() => setWirelessOpen(false)}>
                <X size={15} />
              </button>
            </div>
            <div className="modal-body">
              <div className="tabs">
                <button
                  className={`tab ${wirelessTab === 'connect' ? 'active' : ''}`}
                  onClick={() => setWirelessTab('connect')}
                >
                  直接连接 (IP:端口)
                </button>
                <button
                  className={`tab ${wirelessTab === 'pair' ? 'active' : ''}`}
                  onClick={() => setWirelessTab('pair')}
                >
                  Android 11+ 配对码配对
                </button>
              </div>

              {wirelessTab === 'connect' ? (
                <>
                  <div>
                    <label className="field-label">设备 IP 和端口（如 192.168.1.100:5555）</label>
                    <input
                      autoFocus
                      className="text-input"
                      value={wirelessAddr}
                      onChange={(e) => setWirelessAddr(e.target.value)}
                      placeholder="192.168.1.x:5555"
                      onKeyDown={(e) => e.key === 'Enter' && handleConnectWirelessSubmit()}
                    />
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.5 }}>
                    提示：如果设备正通过 USB 连接，也可以直接点击左侧设备卡片上的「切无线」按钮自动开启 5555 端口并连接。
                  </div>
                </>
              ) : (
                <>
                  <div>
                    <label className="field-label">配对地址（手机「无线调试 → 使用配对码配对设备」中显示）</label>
                    <input
                      autoFocus
                      className="text-input"
                      value={pairAddr}
                      onChange={(e) => setPairAddr(e.target.value)}
                      placeholder="192.168.1.x:37123"
                    />
                  </div>
                  <div>
                    <label className="field-label">6 位配对码</label>
                    <input
                      className="text-input"
                      value={pairCode}
                      onChange={(e) => setPairCode(e.target.value)}
                      placeholder="123456"
                      onKeyDown={(e) => e.key === 'Enter' && handlePairWirelessSubmit()}
                    />
                  </div>
                </>
              )}
            </div>
            <div className="modal-footer">
              <button className="btn" onClick={() => setWirelessOpen(false)}>
                取消
              </button>
              {wirelessTab === 'connect' ? (
                <button className="btn primary" onClick={handleConnectWirelessSubmit}>
                  <Wifi size={14} /> 连接
                </button>
              ) : (
                <button className="btn primary" onClick={handlePairWirelessSubmit}>
                  开始配对
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Toasts */}
      <div className="toast-container">
        {toasts.map((t) => (
          <div key={t.id} className={`toast ${t.type}`}>
            {t.type === 'success' && <CheckCircle2 size={15} color="#22c55e" />}
            {t.type === 'error' && <AlertCircle size={15} color="#ef4444" />}
            <span>{t.message}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
