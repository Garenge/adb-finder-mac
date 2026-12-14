import React, { useRef, useState } from 'react';
import {
  Archive,
  File,
  FileCode,
  FileImage,
  FileText,
  Film,
  Folder,
  Play,
} from 'lucide-react';
import type { FileEntry } from '../types';
import { isImageEntry, isVideoEntry, useMediaThumbnail } from '../media';

interface MediaCoverProps {
  serial: string;
  entry: FileEntry;
}

export function ListMediaThumb({ serial, entry }: MediaCoverProps) {
  const ref = useRef<HTMLDivElement>(null);
  const isImg = isImageEntry(entry);
  const isVid = isVideoEntry(entry);
  const [imgBroken, setImgBroken] = useState(false);
  const thumb = useMediaThumbnail(serial, entry, ref, isImg || isVid);

  if (!isImg && !isVid) return null;

  return (
    <div ref={ref} className={`list-thumb ${isVid ? 'is-video' : ''}`}>
      {thumb.url && !imgBroken ? (
        <>
          <img
            src={thumb.url}
            alt=""
            loading="lazy"
            draggable={false}
            onError={() => setImgBroken(true)}
          />
          {isVid && (
            <span className="list-thumb-play">
              <Play size={9} fill="#fff" color="#fff" />
            </span>
          )}
        </>
      ) : thumb.status === 'loading' ? (
        <div className="thumb-shimmer" />
      ) : isVid ? (
        <Film size={15} color="#f472b6" />
      ) : (
        <FileImage size={15} color="#34d399" />
      )}
    </div>
  );
}

export function CardMediaCover({ serial, entry }: MediaCoverProps) {
  const ref = useRef<HTMLDivElement>(null);
  const isImg = isImageEntry(entry);
  const isVid = isVideoEntry(entry);
  const [imgBroken, setImgBroken] = useState(false);
  const thumb = useMediaThumbnail(serial, entry, ref, isImg || isVid);

  const renderFallbackIcon = () => {
    if (entry.isDir) {
      return <Folder size={40} color="#60a5fa" fill="rgba(96,165,250,0.22)" strokeWidth={1.6} />;
    }
    if (entry.isArchive) {
      return <Archive size={36} color="#c084fc" strokeWidth={1.6} />;
    }
    if (isVid) {
      return <Film size={36} color="#f472b6" strokeWidth={1.6} />;
    }
    if (isImg) {
      return <FileImage size={36} color="#34d399" strokeWidth={1.6} />;
    }
    if (['json', 'xml', 'js', 'ts', 'py', 'sh', 'java', 'kt', 'html', 'css', 'yaml', 'yml'].includes(entry.ext)) {
      return <FileCode size={36} color="#fbbf24" strokeWidth={1.6} />;
    }
    if (['txt', 'md', 'log', 'csv', 'pdf'].includes(entry.ext)) {
      return <FileText size={36} color="#93c5fd" strokeWidth={1.6} />;
    }
    return <File size={36} color="#9aa0a6" strokeWidth={1.6} />;
  };

  return (
    <div
      ref={ref}
      className={`card-cover ${entry.isDir ? 'is-dir' : ''} ${isImg ? 'is-image' : ''} ${isVid ? 'is-video' : ''}`}
    >
      {(isImg || isVid) && thumb.url && !imgBroken ? (
        <img
          className="card-cover-img"
          src={thumb.url}
          alt={entry.name}
          loading="lazy"
          draggable={false}
          onError={() => setImgBroken(true)}
        />
      ) : (isImg || isVid) && thumb.status === 'loading' ? (
        <div className="thumb-shimmer card-cover-shimmer">
          {renderFallbackIcon()}
        </div>
      ) : (
        <div className="card-cover-icon">{renderFallbackIcon()}</div>
      )}

      {isVid && (
        <>
          <div className="card-video-play">
            <Play size={18} fill="#fff" color="#fff" style={{ marginLeft: 2 }} />
          </div>
          {entry.ext && <span className="card-media-badge">{entry.ext.toUpperCase()}</span>}
        </>
      )}

      {isImg && entry.ext && (
        <span className="card-media-badge">{entry.ext.toUpperCase()}</span>
      )}

      {entry.isArchive && (
        <span className="card-archive-badge">可解压</span>
      )}
    </div>
  );
}
