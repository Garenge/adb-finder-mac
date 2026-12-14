import { useEffect, useState } from 'react';
import type { RefObject } from 'react';
import type { FileEntry } from './types';

export const IMAGE_EXTS = new Set([
  'png',
  'jpg',
  'jpeg',
  'gif',
  'webp',
  'bmp',
  'svg',
  'avif',
  'ico',
  'heic',
  'heif',
  'tif',
  'tiff',
]);

export const VIDEO_EXTS = new Set([
  'mp4',
  'mov',
  'm4v',
  'webm',
  'mkv',
  'avi',
  '3gp',
  'flv',
  'ts',
  'wmv',
]);

export function isImageEntry(entry: FileEntry): boolean {
  return !entry.isDir && IMAGE_EXTS.has(entry.ext);
}

export function isVideoEntry(entry: FileEntry): boolean {
  return !entry.isDir && VIDEO_EXTS.has(entry.ext);
}

export function isMediaEntry(entry: FileEntry): boolean {
  return isImageEntry(entry) || isVideoEntry(entry);
}

export interface ThumbState {
  status: 'idle' | 'loading' | 'loaded' | 'skipped' | 'error';
  url: string | null;
}

const thumbCache = new Map<string, ThumbState>();
const listeners = new Map<string, Set<(state: ThumbState) => void>>();

function thumbKey(serial: string, entry: Pick<FileEntry, 'path' | 'size' | 'modified'>): string {
  return `${serial}|${entry.path}|${entry.size}|${entry.modified}`;
}

function notifyListeners(key: string, state: ThumbState) {
  const subs = listeners.get(key);
  if (!subs) return;
  for (const fn of subs) fn(state);
}

export function setCachedThumbnail(
  serial: string,
  entry: Pick<FileEntry, 'path' | 'size' | 'modified'>,
  url: string
) {
  const key = thumbKey(serial, entry);
  const state: ThumbState = { status: 'loaded', url };
  thumbCache.set(key, state);
  notifyListeners(key, state);
}

// Concurrency-limited queue so ADB isn't saturated when scrolling large galleries
const MAX_CONCURRENT = 3;
let activeCount = 0;

interface QueueTask {
  key: string;
  serial: string;
  entry: FileEntry;
  aborted: boolean;
}

const queue: QueueTask[] = [];
const queuedKeys = new Set<string>();

function drainQueue() {
  while (activeCount < MAX_CONCURRENT && queue.length > 0) {
    const task = queue.shift()!;
    queuedKeys.delete(task.key);
    if (task.aborted) continue;

    activeCount += 1;
    window.adbApi
      .getThumbnail(task.serial, task.entry.path, {
        size: task.entry.size,
        modified: task.entry.modified,
      })
      .then((res) => {
        if (res.ok && res.data?.mediaUrl) {
          const state: ThumbState = { status: 'loaded', url: res.data.mediaUrl };
          thumbCache.set(task.key, state);
          notifyListeners(task.key, state);
        } else if (res.ok && res.data?.skipped) {
          const state: ThumbState = { status: 'skipped', url: null };
          thumbCache.set(task.key, state);
          notifyListeners(task.key, state);
        } else {
          const state: ThumbState = { status: 'error', url: null };
          thumbCache.set(task.key, state);
          notifyListeners(task.key, state);
        }
      })
      .catch(() => {
        const state: ThumbState = { status: 'error', url: null };
        thumbCache.set(task.key, state);
        notifyListeners(task.key, state);
      })
      .finally(() => {
        activeCount -= 1;
        drainQueue();
      });
  }
}

export function useMediaThumbnail(
  serial: string,
  entry: FileEntry,
  elRef: RefObject<HTMLElement | null>,
  enabled = true
): ThumbState {
  const media = enabled && Boolean(serial) && isMediaEntry(entry);
  const key = media ? thumbKey(serial, entry) : '';

  const [state, setState] = useState<ThumbState>(() => {
    if (!media) return { status: 'idle', url: null };
    return thumbCache.get(key) || { status: 'idle', url: null };
  });

  useEffect(() => {
    if (!media) {
      setState({ status: 'idle', url: null });
      return;
    }

    const cached = thumbCache.get(key);
    if (cached) {
      setState(cached);
      if (cached.status === 'loaded' || cached.status === 'skipped' || cached.status === 'error') {
        // Still subscribe in case a skipped >100MB video gets previewed later and gains a cover
        const subs = listeners.get(key) || new Set();
        subs.add(setState);
        listeners.set(key, subs);
        return () => {
          subs.delete(setState);
          if (subs.size === 0) listeners.delete(key);
        };
      }
    }

    const subs = listeners.get(key) || new Set();
    subs.add(setState);
    listeners.set(key, subs);

    let task: QueueTask | null = null;

    const triggerLoad = () => {
      if (thumbCache.has(key) || queuedKeys.has(key)) return;
      const loadingState: ThumbState = { status: 'loading', url: null };
      setState(loadingState);
      task = { key, serial, entry, aborted: false };
      queuedKeys.add(key);
      queue.push(task);
      drainQueue();
    };

    const el = elRef.current;
    let observer: IntersectionObserver | null = null;
    if (el && typeof IntersectionObserver !== 'undefined') {
      observer = new IntersectionObserver(
        (entries) => {
          if (entries.some((e) => e.isIntersecting)) {
            triggerLoad();
            observer?.disconnect();
          }
        },
        { rootMargin: '240px' }
      );
      observer.observe(el);
    } else {
      triggerLoad();
    }

    return () => {
      observer?.disconnect();
      if (task) task.aborted = true;
      subs.delete(setState);
      if (subs.size === 0) listeners.delete(key);
    };
  }, [media, key, serial, entry, elRef]);

  return state;
}
